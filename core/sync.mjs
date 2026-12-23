// Sends finished blocks to Clockify. Anything that fails stays in the local queue.
import { ApiError, client, iso } from './api.mjs';
import { acquire, allBlocks, loadConfig, log, patchBlock, readJson, sessionFile, updateCache } from './store.mjs';
import { resolve } from './match.mjs';
import { sweep, tracking } from './track.mjs';

/** Entry descriptions stay short: the first line, at most this many characters, cut at a word with an ellipsis. */
export const DESCRIPTION_MAX = 40;
export function short(text, max = DESCRIPTION_MAX) {
  const line = String(text).split('\n')[0].trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  const word = cut.lastIndexOf(' ');
  return `${(word > max / 2 ? cut.slice(0, word) : cut).trimEnd()}…`;
}

/** Entry description, short: the session name, else "repo: commits" or "repo: branch". */
export function describe(b, cfg) {
  const commits = b.commits.slice(0, 5).join('; ') + (b.commits.length > 5 ? ` (+${b.commits.length - 5} more)` : '');
  const parts = { commits, title: b.title, branch: b.branch };
  const k = cfg.describe.find((x) => parts[x]);
  return short(k === 'title' ? b.title : `${b.repoName}: ${k ? parts[k] : 'Agent work'}`);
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
    // An entry sent before descriptions were shortened is not a rename: only a new name changes it.
    const renamed = (b) => {
      if (b.status !== 'synced' || !b.entryId || !b.sentDescription) return false;
      const d = describe(b, loadConfig());
      return b.sentDescription !== d && short(b.sentDescription) !== d;
    };
    const renames = allBlocks().filter(renamed);
    if (!queue.length && !renames.length) return out;
    const api = client({ auto });
    const fresh = queue.some((b) => b.status !== 'held');
    for (let b of queue) {
      const cfg = loadConfig();
      if (b.status !== 'sending' && b.end - b.start < cfg.minMinutes * 60_000) { patchBlock(b, { status: 'skipped' }); continue; }
      // Not a single agent response in this entry: nothing was done, so nothing goes to Clockify.
      if (b.status !== 'sending' && b.responses === 0) { patchBlock(b, { status: 'skipped', reason: 'empty' }); continue; }
      const repo = { key: b.repoKey, name: b.repoName, git: b.git };
      const direct = b.override || cfg.links[b.repoKey];
      const projects = direct ? [] : await api.projects(fresh ? undefined : 7 * 86_400_000);
      const r = resolve(repo, b.override, cfg, projects);
      if (r.action === 'ignore') { patchBlock(b, { status: 'ignored' }); continue; }
      if (r.action === 'hold' && b.status !== 'held') {
        // The project went away after this was recorded (link removed): not reported until one is chosen again.
        const s = readJson(sessionFile(b.sessionId), null) || {};
        if (!tracking({ ...s, override: b.override || s.override }, repo, cfg, projects).on) { patchBlock(b, { off: 'project' }); continue; }
      }
      if (r.action === 'hold') { patchBlock(b, { status: 'held', hold: 'project', suggestions: r.suggestions }); out.held++; continue; }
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
