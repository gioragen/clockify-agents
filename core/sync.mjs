// Sends finished blocks to Clockify. Anything that fails stays in the local queue.
import { ApiError, client, iso, link } from './api.mjs';
import { acquire, allBlocks, loadConfig, log, patchBlock, readJson, sessionFile, updateCache } from './store.mjs';
import { resolve } from './match.mjs';
import { sweep, tracking } from './track.mjs';

/** Entry description: the session name as is, else "repo: commits" or "repo: branch". */
export function describe(b, cfg) {
  const commits = b.commits.slice(0, 5).join('; ') + (b.commits.length > 5 ? ` (+${b.commits.length - 5} more)` : '');
  const parts = { commits, title: b.title, branch: b.branch };
  const k = cfg.describe.find((x) => parts[x]);
  return (k === 'title' ? b.title : `${b.repoName}: ${k ? parts[k] : 'Agent work'}`).slice(0, 1000);
}

export const waiting = (b) => !b.off && (b.status === 'pending' || b.status === 'sending' || (b.status === 'held' && b.hold === 'project'));

export async function sync({ auto = true, retryRejected = false } = {}) {
  const release = acquire('sync', auto ? 0 : 25_000);
  if (!release) return { busy: true, sent: 0 };
  const out = { sent: 0, held: 0, error: null };
  try {
    sweep();
    if (retryRejected) for (const b of allBlocks()) if (b.status === 'held' && b.hold === 'rejected') patchBlock(b, { status: 'pending', hold: null });
    const queue = allBlocks().filter(waiting).sort((a, b) => a.start - b.start);
    const renamed = (b) => b.status === 'synced' && b.entryId && b.sentDescription && b.sentDescription !== describe(b, loadConfig());
    const renames = allBlocks().filter(renamed);
    if (!queue.length && !renames.length) return out;
    const api = client({ auto });
    const fresh = queue.some((b) => b.status !== 'held');
    for (let b of queue) {
      const cfg = loadConfig();
      if (b.status !== 'sending' && b.end - b.start < cfg.minMinutes * 60_000) { patchBlock(b, { status: 'skipped' }); continue; }
      const repo = { key: b.repoKey, name: b.repoName, git: b.git };
      const direct = b.override || cfg.links[b.repoKey];
      const projects = direct ? [] : await api.projects(fresh ? undefined : 7 * 86_400_000);
      let r = resolve(repo, b.override, cfg, projects);
      if (r.action === 'create') r = { action: 'use', via: 'created', project: await api.createProject(b.repoName) };
      if (r.action === 'ignore') { patchBlock(b, { status: 'ignored' }); continue; }
      if (r.action === 'hold' && b.status !== 'held') {
        // Fresh project list shows the repo has no project: under autoStart "linked" the session is not reported.
        const s = readJson(sessionFile(b.sessionId), null) || {};
        if (!tracking({ ...s, override: b.override || s.override }, repo, cfg, projects).on) { patchBlock(b, { off: true }); continue; }
      }
      if (r.action === 'hold') { patchBlock(b, { status: 'held', hold: 'project', suggestions: r.suggestions }); out.held++; continue; }
      if (['auto', 'created'].includes(r.via)) {
        link(b.repoKey, { projectId: r.project.id, projectName: r.project.name, auto: true });
        updateCache((c) => { (c.notices ||= {})[b.repoKey] = `${b.repoName} is now logged to "${r.project.name}" (${r.via === 'created' ? 'new project' : 'matched by name'}). Say "log this repo to another project" to change it.`; });
      }
      const body = {
        start: iso(b.start), end: iso(b.end), description: describe(b, cfg), projectId: r.project.id,
        billable: r.billable ?? cfg.billable, tagIds: [await api.tagId()], type: 'REGULAR',
      };
      try {
        // A previous run died mid-request: check whether the entry made it before sending it again.
        let entry = null;
        if (b.status === 'sending') {
          entry = (await api.entries(b.start - 60_000, b.end + 60_000, { tagId: body.tagIds[0] }))
            .find((e) => Date.parse(e.timeInterval.start) === Date.parse(body.start));
        } else patchBlock(b, { status: 'sending' });
        entry ||= await api.create(body);
        patchBlock(b, { status: 'synced', hold: null, entryId: entry.id, projectId: r.project.id, projectName: r.project.name, sentDescription: body.description });
        out.sent++;
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        if ([400, 403, 404, 422].includes(e.status)) { patchBlock(b, { status: 'held', hold: 'rejected', error: e.message }); out.held++; continue; }
        // 0 and 5xx may have gone through, so stay in "sending". The others were definitely refused.
        if (e.status === 401 || e.status === 429) patchBlock(b, (cur) => (b.status === 'sending' ? cur : { status: 'pending' }));
        throw e;
      }
    }
    // The session was renamed after its entry was sent. An entry someone edited in Clockify is left alone.
    for (const b of renames) {
      const description = describe(b, loadConfig());
      try {
        const entry = await api.entry(b.entryId);
        if (entry.description === b.sentDescription) { await api.update(entry, { description }); out.renamed = (out.renamed || 0) + 1; }
      } catch (e) { if (!(e instanceof ApiError) || e.status !== 404) throw e; }
      patchBlock(b, { sentDescription: description });
    }
  } catch (e) {
    out.error = e.message; log(`sync: ${e.message}`);
  } finally {
    updateCache((c) => { c.lastSync = Date.now(); c.lastError = out.error; });
    release();
  }
  return out;
}
