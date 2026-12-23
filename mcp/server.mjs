// MCP server over stdio. Works with any MCP client; no dependencies, the protocol subset needed is small.
// Platform adapters (platforms/) only tell it which folder and session a call comes from.
import readline from 'node:readline';
import { client, iso, link } from '../core/api.mjs';
import { allBlocks, DEFAULTS, loadBlocks, loadCache, loadConfig, loadSessions, locked, monthOf, patchBlock, prevMonth, readJson, sessionFile, updateConfig, writeJson } from '../core/store.mjs';
import { findProject, resolve } from '../core/match.mjs';
import { repoInfo } from '../core/repo.mjs';
import { describe, sync } from '../core/sync.mjs';
import { cancelRecording, refreshOff, retitle, setTracking, titleOf, tracking } from '../core/track.mjs';
import { sessionSummary } from '../core/summary.mjs';
import { buildReport, hm, markdown, saveReport } from '../core/report.mjs';

let platforms = [];
/** The adapters whose context (folder, session id) calls are resolved with. */
export const usePlatforms = (list) => { platforms = list; };
const ctx = () => Object.assign({}, ...platforms.map((p) => p.context?.() || {}).reverse());
const here = () => process.env.CLOCKIFY_PROJECT_DIR || ctx().projectDir || process.cwd();
const when = (s, name) => { const t = Date.parse(s); if (Number.isNaN(t)) throw new Error(`${name} is not a valid date/time: ${s}`); return t; };
const dayStart = (s) => (/^\d{4}-\d\d-\d\d$/.test(s) ? `${s}T00:00:00` : s);
const dayEnd = (s) => (/^\d{4}-\d\d-\d\d$/.test(s) ? `${s}T23:59:59` : s);
const local = (t) => new Date(t).toLocaleString('sv-SE').slice(0, 16);

function currentSession(id) {
  if (id) { const x = readJson(sessionFile(id), null); if (!x) throw new Error(`Unknown session ${id}.`); return x; }
  const key = repoInfo(here()).key;
  const open = loadSessions().filter((s) => s.turn && (s.turn.cwd === here() || s.cwd === here() || s.turn.repo.key === key));
  const exact = open.filter((s) => s.cwd === here() || s.turn.cwd === here());
  const pick = exact.length ? exact : open;
  const s = pick.length === 1 ? pick[0] : pick.find((x) => x.id === ctx().sessionId);
  if (!s) throw new Error('Cannot tell which running session this is. Use scope "repo".');
  return s;
}

const logsTo = (r) => (r.action === 'use' ? `${r.project.name} (via ${r.via})` : 'no project: pick one to link this repo');
const BECAUSE = {
  'no project': 'no project yet: pick one (the first pick for a repo links it)', started: 'started by hand', stopped: 'stopped by hand',
  autoStart: 'autoStart: the repo was linked when the session was created', 'autoStart off': 'autoStart is off: press Start',
  'not linked at start': 'the repo had no project when the session was created: press Start',
};

/** What happens to the current session's time, and why. */
function sessionView(s) {
  const cfg = loadConfig(); const v = sessionSummary(s, s.cwd || here());
  const last = allBlocks().filter((b) => b.sessionId === s.id && !['ignored', 'skipped'].includes(b.status)).at(-1);
  return {
    id: s.id, name: v.name,
    reporting: v.on ? 'on' : 'off',
    because: BECAUSE[v.why] || v.why,
    project: v.project ? `${v.project} (via ${v.via})` : 'none',
    entryName: last ? describe(last, cfg) : v.name || `${v.repo}: …`,
    time: hm(v.ms),
  };
}

const str = (description) => ({ type: 'string', description });
const bool = (description) => ({ type: 'boolean', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const SETTINGS = {
  billable: (v) => typeof v === 'boolean', autoStart: (v) => typeof v === 'boolean', countWaits: (v) => typeof v === 'boolean',
  endOnSessionClose: (v) => typeof v === 'boolean', idleMinutes: (v) => v >= 1 && v <= 240, minMinutes: (v) => v >= 0 && v <= 60, maxSilentMinutes: (v) => v >= 10 && v <= 600,
  describe: (v) => Array.isArray(v) && v.length && v.every((x) => ['commits', 'title', 'branch'].includes(x)), autoRequestsPerHour: (v) => v >= 5 && v <= 5000,
  reportDir: (v) => typeof v === 'string' && /^[~/]/.test(v), reportHour: (v) => Number.isInteger(v) && v >= 0 && v <= 23, notify: (v) => typeof v === 'boolean', statusLine: (v) => typeof v === 'boolean',
};

export const tools = {
  status: {
    description: 'Show what Clockify agent tracking is doing: the project this folder logs to, time tracked today, anything not synced, last error.',
    ro: true, schema: obj({}),
    async run() {
      const cfg = loadConfig(); const cache = loadCache(); const repo = repoInfo(here());
      const r = resolve(repo, null, cfg, cache.projects || []);
      const midnight = new Date().setHours(0, 0, 0, 0);
      const blocks = allBlocks().filter((b) => !b.off); const today = blocks.filter((b) => b.end >= midnight && !['ignored', 'skipped'].includes(b.status));
      const held = blocks.filter((b) => b.status === 'held');
      let session; try { session = sessionView(currentSession()); } catch {}
      return {
        folder: repo.key, session,
        repoLogsTo: logsTo(r),
        suggestions: r.suggestions, trackedToday: hm(today.reduce((n, b) => n + b.end - Math.max(b.start, midnight), 0)),
        waitingToSync: blocks.filter((b) => ['open', 'pending', 'sending'].includes(b.status)).length,
        held: held.map((b) => ({ repo: b.repoName, start: local(b.start), duration: hm(b.end - b.start), reason: b.hold === 'project' ? 'needs a project' : b.error })),
        lastSync: cache.lastSync && local(cache.lastSync), lastError: cache.lastError || null, lastMonthlyReport: cache.lastReport,
      };
    },
  },
  track: {
    description: 'Start or stop Clockify reporting for the current session, from now on, or set its entry name (default: the session name). '
      + 'Starting needs a project (the repo\'s link or one chosen for this session). Call with no arguments to see the session\'s state.',
    schema: obj({
      enabled: bool('true starts reporting now, false stops it now; time already recorded is kept as it is'),
      reset: bool('Forget the manual start/stop and follow autoStart again'),
      cancel: bool('Cancel the recording in progress: its entry is dropped, never sent to Clockify, and the session stops. Only when the user asked'),
      name: str('Entry name for this session. Empty string goes back to the session name'),
      session: str('Session id. Default: the running session in this folder'),
    }),
    async run({ enabled, reset, cancel, name, session }) {
      const cur = currentSession(session);
      if (cancel) cancelRecording(cur.id);
      if (enabled === true && tracking(cur, cur.turn?.repo || repoInfo(cur.cwd || here())).r.action !== 'use') {
        throw new Error('This session has no project, so it cannot start. Choose one first (choose_project); the first pick for a repo links it.');
      }
      if (enabled !== undefined || reset) setTracking(cur.id, reset ? null : enabled);
      const s = name === undefined ? readJson(sessionFile(cur.id)) : locked(() => {
        const x = readJson(sessionFile(cur.id)); x.name = name.trim() || null; writeJson(sessionFile(cur.id), x); return x;
      });
      if (name !== undefined) retitle(s.id, s.name || titleOf(s));
      return sessionView(s);
    },
  },
  list_projects: {
    description: 'List active Clockify projects.', ro: true, schema: obj({ refresh: bool('Fetch again instead of using the daily cache') }),
    run: async ({ refresh }) => (await client().projects(refresh ? 0 : undefined)).map(({ id, name, clientName }) => ({ id, name, client: clientName || undefined })),
  },
  choose_project: {
    description: 'Choose which Clockify project the current repo (all its worktrees) or only this session logs to. This is the only way a repo gets linked. '
      + 'The session the choice is made in starts reporting from its start, unless it was stopped by hand.',
    schema: obj({
      project: str('Project name or id'), scope: { type: 'string', enum: ['repo', 'session'], description: 'Default repo' },
      repo: str('Another repo key, as shown by status. Default: the current folder'), create: bool('Create the project if it does not exist. Only when the user asked for a new project'),
      billable: bool('Mark this time billable. Only when the user said so'),
      moveThisMonth: bool("Also move this month's already logged entries for the repo"),
      session: str('Session id. Default: the running session in this folder'),
    }),
    async run(a) {
      if (!a.project) throw new Error('Give a project.');
      if (a.scope === 'session' && (a.repo || a.moveThisMonth)) throw new Error('repo and moveThisMonth only work with scope "repo".');
      const api = client();
      let p;
      try { p = findProject(await api.projects(), a.project); } catch {
        const list = await api.projects(0);
        try { p = findProject(list, a.project); } catch (e) { if (!a.create || !e.message.startsWith('No active')) throw e; p = await api.createProject(a.project); }
      }
      const target = { projectId: p.id, projectName: p.name, ...(a.billable !== undefined && { billable: a.billable }) };
      let given = null;
      try { given = currentSession(a.session); } catch (e) { if (a.session || a.scope === 'session') throw e; }
      const key = a.repo || repoInfo(given?.cwd || here()).key;
      let mine;
      if (a.scope === 'session') {
        const s = given;
        locked(() => { const x = readJson(sessionFile(s.id)); x.override = target; writeJson(sessionFile(s.id), x); });
        mine = (b) => b.sessionId === s.id;
        for (const b of allBlocks()) if (mine(b) && ['open', 'pending', 'held'].includes(b.status)) patchBlock(b, { override: target });
      } else { link(key, target); mine = (b) => b.repoKey === key; }
      if (given) {
        // Picking a project is the choice to report this session, from its start; a session stopped by hand stays stopped.
        locked(() => { const x = readJson(sessionFile(given.id)); if (x.track === undefined && !tracking(x, repoInfo(x.cwd || here())).on) x.track = true; writeJson(sessionFile(given.id), x); });
        refreshOff((b) => b.sessionId === given.id);
      }
      for (const b of allBlocks()) if (mine(b) && b.status === 'held') patchBlock(b, { status: 'pending', hold: null });
      const out = { scope: a.scope || 'repo', logsTo: target.projectName };
      if (a.moveThisMonth) {
        const blocks = loadBlocks(monthOf(Date.now())).filter((b) => b.repoKey === key && b.status === 'synced' && b.projectId !== target.projectId);
        const from = new Date(); from.setDate(1); from.setHours(0, 0, 0, 0);
        const entries = blocks.length ? new Map((await api.entries(from.getTime(), Date.now(), { tagId: await api.tagId() })).map((e) => [e.id, e])) : new Map();
        out.moved = 0;
        for (const b of blocks) {
          const e = entries.get(b.entryId); if (!e) continue;
          try { await api.update(e, target); } catch (err) { out.moveStopped = `${err.message} Run this again later to move the rest.`; break; }
          patchBlock(b, { projectId: target.projectId, projectName: target.projectName }); out.moved++;
        }
      }
      out.sync = await sync({ auto: false });
      return out;
    },
  },
  list_entries: {
    description: 'List Clockify time entries in a date range, with the ids needed to edit them.', ro: true,
    schema: obj({ from: str('YYYY-MM-DD or ISO time, local. Default: start of today'), to: str('YYYY-MM-DD (inclusive) or ISO time. Default: now'), project: str('Project name or id'), agentOnly: bool('Only entries logged by agents. Default true') }),
    async run({ from, to, project, agentOnly = true }) {
      const api = client();
      const rows = await api.entries(from ? when(dayStart(from), 'from') : new Date().setHours(0, 0, 0, 0), to ? when(dayEnd(to), 'to') : Date.now(), {
        tagId: agentOnly ? await api.tagId() : undefined, projectId: project ? findProject(await api.projects(), project).id : undefined,
      });
      return rows.map((e) => ({
        id: e.id, start: local(e.timeInterval.start), end: e.timeInterval.end ? local(e.timeInterval.end) : 'running',
        duration: e.timeInterval.end && hm(Date.parse(e.timeInterval.end) - Date.parse(e.timeInterval.start)), project: e.project?.name, description: e.description, billable: e.billable,
      }));
    },
  },
  edit_entry: {
    description: 'Edit one Clockify time entry. Fields left out stay as they are.',
    schema: obj({ id: str('Entry id from list_entries'), description: str('New description'), project: str('Project name or id'), start: str('ISO time, local unless it has an offset'), end: str('ISO time'), billable: bool('Billable') }, ['id']),
    async run({ id, project, start, end, ...rest }) {
      const api = client(); const old = await api.entry(id); const patch = { ...rest };
      if (project) patch.projectId = findProject(await api.projects(), project).id;
      if (start) patch.start = iso(when(start, 'start'));
      if (end) patch.end = iso(when(end, 'end'));
      const e = Date.parse(patch.end ?? old.timeInterval.end);
      if (e <= Date.parse(patch.start ?? old.timeInterval.start)) throw new Error('The end must be after the start.');
      await api.update(old, patch);
      return { updated: id };
    },
  },
  add_entry: {
    description: 'Add a Clockify time entry by hand. Agent sessions are logged automatically, so do not use this for the current session.',
    schema: obj({ start: str('ISO time, local unless it has an offset'), end: str('ISO time'), description: str('What was done'), project: str('Project name or id'), billable: bool('Default false'), agent: bool('Count it as agent work in the monthly report. Default false') }, ['start', 'end', 'description', 'project']),
    async run({ start, end, description, project, billable = false, agent = false }) {
      const s = when(start, 'start'); const e = when(end, 'end');
      if (e <= s) throw new Error('The end must be after the start.');
      const api = client();
      const r = await api.create({ start: iso(s), end: iso(e), description, billable, type: 'REGULAR', projectId: findProject(await api.projects(), project).id, tagIds: agent ? [await api.tagId()] : [] });
      return { created: r.id };
    },
  },
  delete_entry: {
    description: 'Permanently delete one Clockify time entry. Only when the user asked for that entry to be deleted.', destructive: true,
    schema: obj({ id: str('Entry id from list_entries') }, ['id']),
    async run({ id }) { await client().remove(id); return { deleted: id }; },
  },
  monthly_report: {
    description: 'Build the agent work report for a month and save it as HTML and CSV. Runs by itself on the 1st; use this for other months or a fresh copy.',
    schema: obj({ month: str('YYYY-MM. Default: last month') }),
    async run({ month = prevMonth() }) {
      const s = await sync({ auto: false });
      const r = await buildReport(month); const files = saveReport(r);
      return `${markdown(r)}\n\n${s.error ? `Sync problem: ${s.error}\n` : ''}Saved: ${files.join(', ')}`;
    },
  },
  sync: {
    description: 'Send finished agent time to Clockify now and retry entries Clockify rejected.', schema: obj({}),
    run: () => sync({ auto: false, retryRejected: true }),
  },
  configure: {
    description: 'Read or change Clockify tracking settings (autoStart, auto-stop) and project rules. Call with no arguments to read them.',
    schema: obj({
      set: {
        type: 'object', additionalProperties: false, description: 'Settings to change',
        properties: {
          autoStart: bool('Auto-start: a session created in a repo linked to a project starts reporting at once, named after the session. Default true'),
          idleMinutes: { type: 'number', description: 'Auto-stop: an entry ends after this many minutes with no agent work; shorter pauses stay inside it' },
          endOnSessionClose: bool('Auto-stop: closing, archiving or deleting a session ends its entry at once'),
          countWaits: bool('Count time waiting for the person, unless longer than idleMinutes'),
          billable: bool('Default billable flag'),
          minMinutes: { type: 'number', description: 'Shorter blocks are not logged' }, maxSilentMinutes: { type: 'number', description: 'Longer silences are cut out' },
          describe: { type: 'array', items: { type: 'string', enum: ['commits', 'title', 'branch'] }, description: 'First available one becomes the description' },
          autoRequestsPerHour: { type: 'number', description: 'Keep at 20 on the Free plan' }, reportDir: str('Folder for reports'), reportHour: { type: 'number', description: 'Hour on the 1st' }, notify: bool('macOS notification'),
          statusLine: bool('Show the Clockify badge in the agent status line'),
        },
      },
      addRule: obj({ match: str('Repo key or name, * is a wildcard, e.g. github.com/acme/*'), project: str('Project name or id'), billable: bool('Billable') }, ['match', 'project']),
      removeRule: str('The match text of the rule to remove'),
    }),
    async run({ set, addRule, removeRule }) {
      const next = {};
      for (const [k, v] of Object.entries(set || {})) {
        if (!Object.hasOwn(SETTINGS, k) || !SETTINGS[k](v)) throw new Error(`Invalid value for ${k}`);
        next[k] = v;
      }
      let rule;
      if (addRule) {
        const p = findProject(await client().projects(), addRule.project);
        rule = { match: addRule.match, projectId: p.id, projectName: p.name, ...(addRule.billable !== undefined && { billable: addRule.billable }) };
      }
      if (set || addRule || removeRule) updateConfig((c) => {
        Object.assign(c, next);
        if (removeRule || rule) c.rules = c.rules.filter((r) => r.match !== removeRule && r.match !== rule?.match);
        if (rule) c.rules.push(rule);
      });
      const cfg = loadConfig(); const notes = [];
      if ('statusLine' in next) for (const p of platforms) if (p.applyStatusLine) notes.push(`${p.name}: ${p.applyStatusLine(next.statusLine)}`);
      return { ...Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, cfg[k]])), ...(notes.length && { notes }) };
    },
  },
};

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

async function reply({ method, params = {} }) {
  if (method === 'initialize') {
    return {
      protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0], capabilities: { tools: {} },
      serverInfo: { name: 'clockify', version: '2.1.2' }, instructions: 'Clockify time tracking for agent sessions. Sessions are logged automatically; use these tools to turn reporting on or off for a session, choose projects, rename entries, change settings and build reports.',
    };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') {
    return { tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: t.schema, annotations: { readOnlyHint: !!t.ro, destructiveHint: !!t.destructive } })) };
  }
  if (method === 'tools/call') {
    const t = Object.hasOwn(tools, params.name) && tools[params.name];
    if (!t) throw Object.assign(new Error(`Unknown tool ${params.name}`), { code: -32602 });
    try {
      if (!loadConfig().workspaceId) throw new Error('Clockify is not set up yet. In a terminal, run: sh scripts/run.sh setup (from the clockify-agents folder).');
      const args = params.arguments || {};
      const bad = Object.keys(args).find((k) => !Object.hasOwn(t.schema.properties, k)) ; if (bad) throw new Error(`Unknown argument ${bad}`);
      const miss = t.schema.required.find((k) => args[k] === undefined); if (miss) throw new Error(`Missing argument ${miss}`);
      const r = await t.run(args);
      return { content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r, null, 1) }] };
    } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
  }
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
}

export function serve() {
  const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  readline.createInterface({ input: process.stdin }).on('line', async (line) => {
    let m; try { m = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (m.id === undefined || !m.method) return;
    try { send({ id: m.id, result: await reply(m) }); } catch (e) { send({ id: m.id, error: { code: e.code || -32603, message: e.message } }); }
  });
}
