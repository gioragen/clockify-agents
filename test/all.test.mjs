import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cka-')));
process.env.CLOCKIFY_AGENTS_HOME = path.join(tmp, 'home');
process.env.CLOCKIFY_AGENTS_TEST = '1';
process.env.CLOCKIFY_API_KEY = 'test-key-test-key-test-key';
const store = await import('../core/store.mjs');
const { segments, sweep } = await import('../core/track.mjs');
const claude = await import('../platforms/claude-code/adapter.mjs');
const handle = claude.hook; // tests drive the tracker with real Claude Code hook payloads
const { score, resolve, findProject } = await import('../core/match.mjs');
const { normalizeRemote, repoInfo } = await import('../core/repo.mjs');
const { sync } = await import('../core/sync.mjs');
const { union, csv, html, monthlyReportIfDue } = await import('../core/report.mjs');
const { tools, usePlatforms } = await import('../mcp/server.mjs');
const { client } = await import('../core/api.mjs');
usePlatforms([claude]);

const M = 60_000;
const db = { entries: [], projects: [], tags: [], calls: [], fail: null };
let server; let repo;
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.email=g@x.y', '-c', 'user.name=g', ...a], { stdio: 'pipe' });

before(async () => {
  server = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const u = new URL(req.url, 'http://x'); const body = raw && JSON.parse(raw); const m = `${req.method} ${u.pathname}`;
    db.calls.push(m);
    const send = (s, d) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(d === undefined ? '' : JSON.stringify(d)); };
    const view = (e) => ({ ...e, timeInterval: { start: e.start, end: e.end }, project: db.projects.find((p) => p.id === e.projectId), tags: e.tagIds.map((id) => ({ id })) });
    if (req.headers['x-api-key'] !== process.env.CLOCKIFY_API_KEY) return send(401, {});
    if (db.fail && m.startsWith(db.fail.on)) { const f = db.fail; if (!f.sticky) db.fail = null; if (f.store) db.entries.push({ id: `e${db.entries.length + 1}`, ...body }); return f.drop ? req.socket.destroy() : send(f.status, { message: 'nope' }); }
    if (m === 'GET /workspaces/w/projects') return send(200, db.projects);
    if (m === 'POST /workspaces/w/projects') { const p = { id: `p${db.projects.length + 1}`, name: body.name }; db.projects.push(p); return send(201, p); }
    if (m === 'GET /workspaces/w/tags') return send(200, db.tags);
    if (m === 'POST /workspaces/w/tags') { const t = { id: 't1', name: body.name }; db.tags.push(t); return send(201, t); }
    if (m === 'POST /workspaces/w/time-entries') { const e = { id: `e${db.entries.length + 1}`, ...body }; db.entries.push(e); return send(201, view(e)); }
    if (m === 'GET /workspaces/w/user/u/time-entries') {
      const [a, b] = ['start', 'end'].map((k) => Date.parse(u.searchParams.get(k)));
      return send(200, db.entries.filter((e) => Date.parse(e.start) >= a && Date.parse(e.start) <= b && (!u.searchParams.get('tags') || e.tagIds.includes(u.searchParams.get('tags')))).map(view));
    }
    const id = u.pathname.match(/^\/workspaces\/w\/time-entries\/(\w+)$/)?.[1]; const i = db.entries.findIndex((e) => e.id === id);
    if (i >= 0 && req.method === 'GET') { const { project, tags, ...flat } = view(db.entries[i]); return send(200, flat); }
    if (i >= 0 && req.method === 'PUT') { db.entries[i] = { id, ...body }; return send(200, view(db.entries[i])); }
    if (i >= 0 && req.method === 'DELETE') { db.entries.splice(i, 1); return send(204); }
    send(404, { message: 'not found' });
  });
  // Never close idle keep-alive sockets: a close racing the client's reuse of one was a flaky ECONNRESET.
  server.keepAliveTimeout = 0;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  db.projects.push({ id: 'p1', name: 'koala-inspector' });
  store.updateConfig((c) => Object.assign(c, {
    apiBase: `http://127.0.0.1:${server.address().port}`, workspaceId: 'w', userId: 'u', notify: false, reportDir: path.join(tmp, 'reports'), autoRequestsPerHour: 1000,
    links: { 'github.com/gyoza/koala-inspector': { projectId: 'p1', projectName: 'koala-inspector' } }, // linked by hand, as a first pick does
  }));
  store.updateCache((c) => { c.lastReport = '2000-01'; });
  repo = path.join(tmp, 'koala-inspector'); fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 'g@x.y'); git(repo, 'config', 'user.name', 'g');
  git(repo, 'remote', 'add', 'origin', 'git@github.com:Gyoza/koala-inspector.git'); git(repo, 'commit', '-q', '--allow-empty', '-m', 'old', '--date', '2020-01-01T00:00:00Z');
});
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const ev = (id, cwd = repo, x = {}) => ({ session_id: id, cwd, ...x });
const of = (id) => store.allBlocks().filter((b) => b.sessionId === id);
const line = (t, type = 'assistant') => `${JSON.stringify({ type, message: { timestamp: '2001-01-01T00:00:00Z' }, timestamp: new Date(t).toISOString() })}\n`;
const transcript = (name, ...ts) => { const f = path.join(tmp, `${name}.jsonl`); fs.writeFileSync(f, ts.map((t) => line(t)).join('')); return f; };

test('remote URLs normalise to one key', () => {
  for (const u of ['git@github.com:Acme/App.git', 'https://github.com/acme/app', 'https://tok@github.com/acme/app.git', 'ssh://git@github.com:22/acme/app.git']) assert.equal(normalizeRemote(u), 'github.com/acme/app');
  assert.equal(normalizeRemote('/srv/x.git'), '');
});

test('worktrees share their repo key', () => {
  const wt = path.join(tmp, 'ws', 'lisbon'); git(repo, 'worktree', 'add', '-q', '-b', 'feat/x', wt);
  assert.equal(repoInfo(wt).key, 'github.com/gyoza/koala-inspector'); assert.equal(repoInfo(wt).branch, 'feat/x'); assert.equal(repoInfo(wt).name, 'koala-inspector');
});

test('matching: only links, rules and session choices decide; similar names are suggestions', () => {
  const P = (...n) => n.map((name, i) => ({ id: `x${i}`, name, clientName: '' })); const R = (name, owner = 'me') => ({ name, key: `github.com/${owner}/${name}`, git: true });
  const cfg = { ...store.DEFAULTS, links: {}, rules: [] };
  assert.equal(score(R('aitoday'), { name: 'AI Today' }), 1);
  assert.deepEqual(resolve(R('koala-inspector-dev'), null, cfg, P('Koala Inspector', 'Other')), { action: 'hold', suggestions: ['Koala Inspector'] }, 'never linked by name');
  assert.deepEqual(resolve(R('brand-new'), null, cfg, P('Finance')), { action: 'hold', suggestions: [] }, 'never created');
  const linked = { ...cfg, links: { 'github.com/me/app': { projectId: 'l', projectName: 'L' } } };
  assert.deepEqual([resolve(R('app'), null, linked, []).project.id, resolve(R('app'), null, linked, []).via], ['l', 'link']);
  assert.equal(resolve(R('app'), { projectId: 's', projectName: 'S' }, linked, []).via, 'session', "the session's choice wins");
  const ruled = { ...cfg, rules: [{ match: 'github.com/acme/*', projectId: 'r', projectName: 'R' }] };
  assert.equal(resolve(R('zzz', 'acme'), null, ruled, []).project.id, 'r'); assert.equal(resolve(R('zzz', 'acmeX'), null, ruled, []).action, 'hold');
  assert.equal(store.loadConfig().autoStart, true); assert.ok(!('autoLink' in store.loadConfig()) && !('onNoMatch' in store.loadConfig()));
  assert.throws(() => findProject(P('App one', 'App two'), 'app'), /several/);
});

test('segments cut silences and waits', () => {
  assert.deepEqual(segments(0, 100, [10, 20], [], 1000), [[0, 100]]);
  assert.deepEqual(segments(0, 300, [10, 250], [], 100), [[0, 10], [250, 300]]);
  assert.deepEqual(segments(0, 100, [], [[20, 60]], 1000), [[0, 20], [60, 100]]);
  assert.deepEqual(segments(0, 100, [], [[20, 60]], 1000, 50), [[0, 100]], 'a wait shorter than keepWait counts');
});

test('close turns merge, a long break starts a new entry', () => {
  const t = Date.now() - 300 * M; const go = (k, m, x) => handle(k, ev('merge', repo, x), t + m * M);
  go('SessionStart', 0); go('UserPromptSubmit', 0); go('Stop', 4); go('UserPromptSubmit', 7); go('Stop', 10); go('UserPromptSubmit', 41); go('Stop', 46); go('SessionEnd', 47);
  assert.deepEqual(of('merge').map((b) => [(b.end - b.start) / M, b.turns, b.activeMs / M, b.status]), [[10, 2, 7, 'pending'], [5, 1, 5, 'pending']]);
});

test('a long wait for permission is not logged, a short one is', () => {
  const t = Date.now() - 290 * M; const go = (k, m, x) => handle(k, ev('wait', repo, x), t + m * M);
  go('UserPromptSubmit', 0); go('Wait', 2); assert.ok(fs.existsSync(store.waitFile('wait')));
  go('Resume', 40, { tool_name: 'Bash', duration_ms: 3 * M }); assert.ok(!fs.existsSync(store.waitFile('wait'))); go('Stop', 42); go('SessionEnd', 42);
  assert.deepEqual(of('wait').map((b) => (b.end - b.start) / M), [2, 5]);
  const u = Date.now() - 240 * M; const go2 = (k, m, x) => handle(k, ev('wait2', repo, x), u + m * M);
  go2('UserPromptSubmit', 0); go2('Wait', 2); go2('Resume', 12, { tool_name: 'AskUserQuestion' }); go2('Stop', 15); go2('SessionEnd', 15);
  assert.deepEqual(of('wait2').map((b) => (b.end - b.start) / M), [15]);
});

test('after a denied permission, later work still counts', () => {
  const t = Date.now() - 285 * M; handle('UserPromptSubmit', ev('deny', repo, { transcript_path: transcript('deny', t + M, t + 40 * M, t + 42 * M) }), t);
  handle('Wait', ev('deny'), t + 2 * M); handle('Stop', ev('deny'), t + 45 * M); handle('SessionEnd', ev('deny'), t + 45 * M);
  assert.deepEqual(of('deny').map((b) => (b.end - b.start) / M), [2, 5]);
});

test('Esc ends the turn at the last activity; a crash is swept', () => {
  const t = Date.now() - 280 * M; const f = transcript('esc', t + M, t + 3 * M);
  handle('UserPromptSubmit', ev('esc', repo, { transcript_path: f }), t); handle('UserPromptSubmit', ev('esc'), t + 40 * M); handle('Stop', ev('esc'), t + 42 * M); handle('SessionEnd', ev('esc'), t + 42 * M);
  assert.deepEqual(of('esc').map((b) => (b.end - b.start) / M), [3, 2]);
  const c = Date.now() - 270 * M; handle('UserPromptSubmit', ev('crash', repo, { transcript_path: transcript('crash', c + 6 * M) }), c); sweep();
  assert.deepEqual(of('crash').map((b) => [(b.end - b.start) / M, b.status]), [[6, 'pending']]);
});

test('background agents keep the turn running', () => {
  const t = Date.now() - 260 * M; const f = transcript('bg', t + M); const sub = path.join(tmp, 'bg', 'subagents'); fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-1.jsonl'), line(t + 10 * M) + line(t + 19 * M));
  handle('UserPromptSubmit', ev('bg', repo, { transcript_path: f }), t);
  handle('Stop', ev('bg', repo, { background_tasks: [{ type: 'subagent', status: 'running' }] }), t + 2 * M);
  handle('SubagentStop', ev('bg', repo, { agent_id: 'a', agent_type: 'Explore' }), t + 19 * M); handle('SubagentStop', ev('bg', repo, { agent_id: 'b', agent_type: '' }), t + 19 * M);
  handle('UserPromptSubmit', ev('bg'), t + 20 * M); handle('Stop', ev('bg', repo, { background_tasks: [{ type: 'shell', status: 'running' }] }), t + 21 * M); handle('SessionEnd', ev('bg'), t + 21 * M);
  assert.deepEqual(of('bg').map((b) => [(b.end - b.start) / M, b.subagents]), [[21, 1]]);
});

test('sync tags entries, never bills, creates no project, survives a repeat', async () => {
  const r = await sync(); assert.equal(r.error, null);
  const n = store.allBlocks().filter((b) => b.status === 'synced').length; assert.equal(db.entries.length, n); assert.ok(n >= 7);
  assert.deepEqual(db.projects.map((p) => p.name), ['koala-inspector']); assert.ok(db.entries.every((e) => e.tagIds[0] === 't1' && e.billable === false));
  const calls = db.calls.length; await sync(); assert.equal(db.calls.length, calls, 'idle sync makes no requests');
});

const quick = (id, cwd = repo, agoMin = 100, len = 3) => { const t = Date.now() - agoMin * M; handle('UserPromptSubmit', ev(id, cwd), t); handle('Stop', ev(id, cwd), t + len * M); handle('SessionEnd', ev(id, cwd), t + len * M); };

test('a lost response does not create a duplicate', async () => {
  quick('lost'); const n = db.entries.length; db.fail = { on: 'POST /workspaces/w/time-entries', store: true, drop: true };
  assert.match((await sync()).error, /unreachable/); assert.equal(of('lost')[0].status, 'sending');
  assert.equal((await sync()).error, null); assert.equal(db.entries.length, n + 1); assert.equal(of('lost')[0].status, 'synced');
});

test('429 backs off; 400 is held and can be retried', async () => {
  quick('limit', repo, 90); db.fail = { on: 'POST /workspaces/w/time-entries', status: 429 };
  assert.match((await sync()).error, /rate limit/); assert.equal(of('limit')[0].status, 'pending');
  const calls = db.calls.length; await sync(); assert.equal(db.calls.length, calls, 'no calls while backing off'); store.updateCache((c) => { c.backoffUntil = 0; });
  db.fail = { on: 'POST /workspaces/w/time-entries', status: 400 }; await sync(); assert.equal(of('limit')[0].hold, 'rejected');
  await sync({ auto: false, retryRejected: true }); assert.equal(of('limit')[0].status, 'synced');
});

test('background sync respects the hourly budget', async () => {
  quick('budget', repo, 80); store.updateConfig((c) => { c.autoRequestsPerHour = 1; }); const calls = db.calls.length;
  assert.match((await sync()).error, /budget/); assert.equal(db.calls.length, calls); store.updateConfig((c) => { c.autoRequestsPerHour = 1000; }); await sync();
});

test('short blocks are skipped; commits become the description', async () => {
  quick('short', repo, 70, 0.5); await sync(); assert.equal(of('short')[0].status, 'skipped');
  const t = Date.now() - 2 * M; handle('UserPromptSubmit', ev('commit'), t); git(repo, 'commit', '-q', '--allow-empty', '-m', 'feat: add login'); handle('Stop', ev('commit')); handle('SessionEnd', ev('commit')); await sync();
  assert.equal(db.entries.at(-1).description, 'koala-inspector: feat: add login');
});

test('entry descriptions are short: first line, 40 characters, cut at a word', async () => {
  const { short, describe } = await import('../core/sync.mjs');
  assert.equal(short('Fix login'), 'Fix login');
  assert.equal(short('// The button follows the timer, not the setting: an auto-start shows Stop'), '// The button follows the timer, not…');
  assert.equal(short('first line\nsecond line'), 'first line');
  const d = describe({ title: '', branch: 'main', repoName: 'koala-inspector', commits: ['feat: add a much longer login flow with oauth', 'fix: tests'] }, { describe: ['commits'] });
  assert.ok(d.length <= 40 && d.endsWith('…'), d);
});

test('tools: choose links, edit keeps other fields, move, delete', async () => {
  process.env.CLAUDE_PROJECT_DIR = repo; db.projects.push({ id: 'pf', name: 'Finance', clientName: 'Acme' });
  const fin = path.join(tmp, 'finance-agent'); fs.mkdirSync(fin); git(fin, 'init', '-q'); store.updateCache((c) => { c.projectsAt = 0; });
  quick('fin', fin, 60); await sync(); assert.equal(of('fin')[0].off, 'project', 'unlinked repo: nothing starts');
  process.env.CLAUDE_PROJECT_DIR = fin; await tools.choose_project.run({ project: 'finance', billable: true });
  await sync(); assert.equal(of('fin')[0].off, 'project', 'linking later does not report a session that never chose');
  quick('fin2', fin, 58); await sync(); const e = db.entries.at(-1); assert.deepEqual([e.projectId, e.billable], ['pf', true], 'a new session in the linked repo starts');
  await assert.rejects(tools.choose_project.run({ project: 'Nope' }), /No active/);
  await tools.edit_entry.run({ id: e.id, description: 'שלום' }); const f = db.entries.find((x) => x.id === e.id);
  assert.deepEqual([f.description, f.projectId, f.billable, f.start, f.end, f.tagIds], ['שלום', 'pf', true, e.start, e.end, ['t1']]);
  await assert.rejects(tools.edit_entry.run({ id: e.id, end: '2001-01-01T00:00:00' }), /after the start/);
  const mv = await tools.choose_project.run({ project: 'Brand New', create: true, moveThisMonth: true });
  if (new Date(Date.now() - 60 * M).getMonth() === new Date().getMonth()) assert.equal(mv.moved, 1);
  await tools.delete_entry.run({ id: e.id }); assert.ok(!db.entries.some((x) => x.id === e.id));
  handle('UserPromptSubmit', ev('once', fin)); await tools.choose_project.run({ project: 'Finance', scope: 'session' }); handle('Stop', ev('once', fin), Date.now() + 2 * M); handle('SessionEnd', ev('once', fin), Date.now() + 2 * M); await sync();
  assert.equal(db.entries.at(-1).projectId, 'pf');
  await assert.rejects(tools.configure.run({ set: { apiBase: 'https://evil.test' } }), /Invalid/);
  assert.throws(() => client({ base: 'https://evil.test' }), /Refusing/);
});

test('start and stop: need a project, apply from now on; entries take the session name and follow renames', async () => {
  const scratch = path.join(tmp, 'scratch'); fs.mkdirSync(scratch); process.env.CLAUDE_PROJECT_DIR = scratch;
  const t = Date.now() - 40 * M;
  handle('SessionStart', ev('tog', scratch, { session_title: 'Fix login', source: 'startup' }), t);
  handle('UserPromptSubmit', ev('tog', scratch), t); handle('Stop', ev('tog', scratch), t + 5 * M);
  assert.equal(of('tog')[0].off, 'project', 'no project: off');
  handle('UserPromptSubmit', ev('tog', scratch), Date.now() - 20 * M);
  await assert.rejects(tools.track.run({ enabled: true }), /no project/);
  await tools.choose_project.run({ project: 'Finance', scope: 'session' });
  assert.equal(of('tog')[0].off, false, 'picking a project reports the session from its start');
  assert.equal((await tools.track.run({})).reporting, 'on');
  handle('Stop', ev('tog', scratch), Date.now() - 18 * M);
  handle('UserPromptSubmit', ev('tog', scratch), Date.now() - 10 * M);
  const now = Date.now(); assert.equal((await tools.track.run({ enabled: false })).reporting, 'off');
  handle('Stop', ev('tog', scratch), now + 2 * M); handle('SessionEnd', ev('tog', scratch), now + 2 * M);
  const n = db.entries.length; await sync();
  assert.deepEqual(of('tog').map((b) => b.off), [false, 'stopped'], 'stop splits the turn: the part before it is kept');
  assert.equal(db.entries.length, n + 1); const id = of('tog')[0].entryId; const e = () => db.entries.find((x) => x.id === id);
  assert.deepEqual([e().description, e().projectId, Date.parse(e().start)], ['Fix login', 'pf', Math.floor(t / 1000) * 1000]);
  assert.ok(Date.parse(e().end) >= now - 1000 && Date.parse(e().end) <= Date.now());
  handle('SessionStart', ev('tog', scratch, { session_title: 'Fix login flow', source: 'resume' })); await sync(); assert.equal(e().description, 'Fix login flow');
  handle('UserPromptSubmit', ev('tog', scratch)); await tools.track.run({ name: 'Login work' }); await sync(); assert.equal(e().description, 'Login work');
  e().description = 'edited by hand'; await tools.track.run({ name: '' }); await sync(); assert.equal(e().description, 'edited by hand', 'hand edits win');
  handle('Stop', ev('tog', scratch)); handle('SessionEnd', ev('tog', scratch));
});

test('a session starts when created; one with no agent response leaves no trace', async () => {
  const t = Date.now() - 200 * M; const n = db.entries.length;
  handle('SessionStart', ev('born', repo, { source: 'startup' }), t); handle('UserPromptSubmit', ev('born'), t + 5 * M); handle('Stop', ev('born'), t + 8 * M); handle('SessionEnd', ev('born'), t + 8 * M);
  assert.deepEqual(of('born').map((b) => [b.start - t, (b.end - b.start) / M]), [[0, 8]]);
  handle('SessionStart', ev('slow', repo, { source: 'startup' }), t); handle('UserPromptSubmit', ev('slow'), t + 40 * M); handle('Stop', ev('slow'), t + 42 * M); handle('SessionEnd', ev('slow'), t + 42 * M);
  assert.deepEqual(of('slow').map((b) => (b.start - t) / M), [40], 'asked after idleMinutes: starts at the prompt');
  const f = path.join(tmp, 'empty.jsonl'); fs.writeFileSync(f, line(t + 3 * M + 200, 'user'));
  handle('SessionStart', ev('empty', repo, { source: 'startup', transcript_path: f }), t); handle('UserPromptSubmit', ev('empty'), t + 3 * M); handle('SessionEnd', ev('empty'), t + 6 * M);
  assert.equal(of('empty')[0].responses, 0);
  handle('SessionStart', ev('idle', repo, { source: 'startup' }), t); handle('SessionEnd', ev('idle'), t + 50 * M);
  await sync();
  assert.deepEqual([of('empty')[0].status, of('empty')[0].reason, of('idle').length], ['skipped', 'empty', 0]);
  assert.equal(db.entries.length, n + 2, 'born and slow only');
});

test('cancel drops the recording in progress and stops; earlier entries stay', async () => {
  const t = Date.now() - 300 * M; const n = db.entries.length;
  handle('SessionStart', ev('cx', repo, { source: 'startup' }), t); handle('UserPromptSubmit', ev('cx'), t + 1 * M); handle('Stop', ev('cx'), t + 5 * M);
  handle('UserPromptSubmit', ev('cx'), t + 60 * M); handle('Stop', ev('cx'), t + 70 * M); handle('UserPromptSubmit', ev('cx'), t + 72 * M);
  assert.equal((await tools.track.run({ session: 'cx' })).reporting, 'on');
  const v = await tools.track.run({ session: 'cx', cancel: true });
  assert.equal(v.reporting, 'off');
  handle('Stop', ev('cx'), t + 75 * M); handle('SessionEnd', ev('cx'), t + 75 * M);
  await sync();
  const sent = db.entries.slice(n); assert.equal(sent.length, 1, 'only the finished first entry');
  assert.equal((Date.parse(sent[0].end) - Date.parse(sent[0].start)) / M, 5);
  assert.ok(of('cx').some((b) => b.status === 'skipped' && b.reason === 'cancelled'));
});

test('session time is live while on: from creation, during turns and between them until idle', async () => {
  const { sessionSummary, loadSession } = await import('../core/summary.mjs');
  const t = Date.now() - 10 * M;
  handle('SessionStart', ev('lv', repo, { source: 'startup' }), t);
  let v = sessionSummary(loadSession('lv'), repo, t + 2 * M); assert.deepEqual([v.live, v.ms / M], [true, 2], 'waiting for the first message');
  handle('UserPromptSubmit', ev('lv'), t + 3 * M); handle('Stop', ev('lv'), t + 5 * M);
  v = sessionSummary(loadSession('lv'), repo, t + 9 * M); assert.deepEqual([v.live, v.ms / M], [true, 9], 'between turns');
  v = sessionSummary(loadSession('lv'), repo, t + 50 * M); assert.deepEqual([v.live, v.ms / M], [false, 5], 'after idleMinutes it stops at the last work');
  await tools.track.run({ session: 'lv', enabled: false });
  assert.equal(sessionSummary(loadSession('lv'), repo, t + 9 * M).live, false, 'never while stopped');
  handle('SessionEnd', ev('lv'), t + 10 * M);
});

test('Start by hand runs the timer at once, also after an idle stop; the next turn continues from the press', async () => {
  const { sessionSummary, loadSession } = await import('../core/summary.mjs');
  const now = Date.now(); const t = now - 120 * M;
  handle('SessionStart', ev('rs', repo, { source: 'startup' }), t); handle('UserPromptSubmit', ev('rs'), t + 1 * M); handle('Stop', ev('rs'), t + 5 * M);
  assert.equal(sessionSummary(loadSession('rs'), repo, now).live, false, 'idle: auto-stopped');
  await tools.track.run({ session: 'rs', enabled: true });
  const v = sessionSummary(loadSession('rs'), repo, Date.now() + 2 * M);
  assert.equal(v.live, true, 'running from the press');
  handle('UserPromptSubmit', ev('rs'), Date.now() + 3 * M);
  assert.ok(Date.now() + 3 * M - loadSession('rs').turn.start >= 3 * M - 1000, 'the turn starts at the press');
  assert.equal(loadSession('rs').startedAt, undefined);
  await tools.track.run({ session: 'rs', enabled: false });
  assert.equal(sessionSummary(loadSession('rs'), repo, Date.now() + 4 * M).live, false, 'Stop stops it');
  handle('SessionEnd', ev('rs'), Date.now() + 4 * M);
});

test('settings: autoStart is decided when a session is created; auto-stop; countWaits', async () => {
  const set = (x) => tools.configure.run({ set: x });
  await set({ autoStart: false }); quick('never', repo, 30); assert.equal(of('never')[0].off, 'stopped');
  await set({ autoStart: true }); quick('auto', repo, 29); assert.equal(of('auto')[0].off, false);
  const loose = path.join(tmp, 'loose'); fs.mkdirSync(loose); quick('nolink', loose, 26); assert.equal(of('nolink')[0].off, 'project');
  const late = path.join(tmp, 'late'); fs.mkdirSync(late); git(late, 'init', '-q');
  handle('SessionStart', ev('late', late, { source: 'startup' }), Date.now() - 25 * M); handle('UserPromptSubmit', ev('late', late), Date.now() - 25 * M);
  store.updateConfig((c) => { c.links[repoInfo(late).key] = { projectId: 'pf', projectName: 'Finance' }; }); // linked from another session
  handle('Stop', ev('late', late), Date.now() - 23 * M); handle('SessionEnd', ev('late', late), Date.now() - 23 * M);
  assert.equal(of('late')[0].off, 'stopped', 'created before the repo was linked: not auto-started');
  quick('late2', late, 22); assert.equal(of('late2')[0].off, false, 'the next session is');
  await set({ endOnSessionClose: false }); quick('keep', repo, 40); assert.equal(of('keep')[0].status, 'open'); sweep(); assert.equal(of('keep')[0].status, 'pending', 'idle ends it');
  await set({ endOnSessionClose: true, countWaits: false });
  const u = Date.now() - 20 * M; handle('UserPromptSubmit', ev('cw'), u); handle('Wait', ev('cw'), u + 2 * M);
  handle('Resume', ev('cw', repo, { tool_name: 'AskUserQuestion' }), u + 7 * M); handle('Stop', ev('cw'), u + 9 * M); handle('SessionEnd', ev('cw'), u + 9 * M);
  assert.deepEqual(of('cw').map((b) => (b.end - b.start) / M), [2, 2]);
  await set({ countWaits: true });
  await assert.rejects(set({ autoStart: 'always' }), /Invalid/); await assert.rejects(set({ autoLink: true }), /Invalid/);
  assert.equal((await sync()).error, null);
});

test('status line: badge per state, chained after the existing one, install and uninstall restore it', async () => {
  const sl = await import('../platforms/claude-code/statusline.mjs');
  const plain = (x) => x.replace(/\x1b\[\d+m/g, '');
  assert.equal(plain(sl.badge({ on: true, action: 'use', project: 'Finance', ms: 65 * M, running: true })), '⏱ Finance 1h05m');
  assert.equal(plain(sl.badge({ on: false, action: 'hold', ms: 0 })), '⏸ Clockify: no project · /clockify:link');
  assert.equal(plain(sl.badge({ on: false, action: 'use', project: 'Finance', ms: 0 })), '⏸ Finance · stopped');
  const t = Date.now() - 10 * M; handle('UserPromptSubmit', ev('sl', repo, { session_title: 'Badge' }), t);
  const input = JSON.stringify({ session_id: 'sl', workspace: { current_dir: repo } });
  assert.equal(plain(sl.render(input, { chain: 'echo GSD', now: t + 5 * M })), 'GSD │ ⏱ koala-inspector 0h05m');
  assert.equal(sl.render('not json', { chain: 'echo GSD' }), 'GSD', 'a broken input still shows the old line');
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude'); fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR);
  const f = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json');
  fs.writeFileSync(f, JSON.stringify({ model: 'x', statusLine: { type: 'command', command: 'node gsd.js', padding: 1 } }));
  assert.equal(sl.installStatusLine('/opt/clockify-agents/run.sh'), 'added after your existing status line');
  assert.equal(sl.installStatusLine('/opt/clockify-agents/run.sh'), 'already there');
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.deepEqual([d.model, d.statusLine.command, d.statusLine.padding, store.loadConfig().statusLineChain], ['x', '/bin/sh "/opt/clockify-agents/run.sh" statusline', 1, 'node gsd.js']);
  sl.uninstallStatusLine(); assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).statusLine.command, 'node gsd.js');
  delete process.env.CLAUDE_CONFIG_DIR; handle('Stop', ev('sl'), t + 6 * M); handle('SessionEnd', ev('sl'), t + 6 * M); await sync();
});

test('report runs once, on the 1st after the set hour, and waits for unsent time', async () => {
  const at = (...a) => new Date(...a).getTime();
  const add = (s, e, description) => db.entries.push({ id: `r${db.entries.length}`, start: new Date(s).toISOString(), end: new Date(e).toISOString(), description, projectId: 'pf', tagIds: ['t1'], billable: false });
  add(at(2031, 0, 31, 10), at(2031, 0, 31, 12), '=HYPERLINK("x")'); add(at(2031, 0, 31, 11), at(2031, 0, 31, 13), '<b>x'); add(at(2031, 1, 1, 0, 5), at(2031, 1, 1, 1), 'next month');
  assert.equal(await monthlyReportIfDue(at(2031, 1, 1, 8, 59)), null);
  const b = { id: 'z', start: at(2031, 0, 31, 23), end: at(2031, 0, 31, 23, 30), status: 'pending', repoName: 'q', repoKey: 'q', commits: [] }; store.saveBlock(b);
  assert.equal(await monthlyReportIfDue(at(2031, 1, 1, 9, 7)), null); store.patchBlock(b, { status: 'held', hold: 'project' });
  const files = await monthlyReportIfDue(at(2031, 1, 1, 10, 7)); assert.equal(files.length, 2); assert.equal(await monthlyReportIfDue(at(2031, 1, 1, 11)), null);
  const [h, c] = files.map((f) => fs.readFileSync(f, 'utf8'));
  assert.match(h, /January 2031/); assert.match(h, /<b>4h 00m<\/b><span>Agent/); assert.match(h, /<b>3h 00m<\/b><span>Elapsed/); assert.match(h, /&lt;b&gt;x/); assert.match(h, /0h 30m in q is not in Clockify yet/); assert.ok(!h.includes('next month'));
  assert.match(c, /"'=HYPERLINK/); assert.equal(union([{ start: 0, end: 5 }, { start: 1, end: 2 }, { start: 7, end: 8 }]), 6);
  store.patchBlock(b, { status: 'ignored' });
});

test('badge: the first pick links the repo and starts the session; start and stop by hand', async () => {
  const dir = path.join(tmp, 'picker'); fs.mkdirSync(dir); git(dir, 'init', '-q'); git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/picker.git');
  handle('SessionStart', ev('pick', dir, { source: 'startup' }), Date.now() - 3 * M); handle('UserPromptSubmit', ev('pick', dir), Date.now() - 2 * M);
  store.locked(() => { const x = store.readJson(store.sessionFile('pick')); x.override = { ignore: true }; store.writeJson(store.sessionFile('pick'), x); }); // 1.x "Do not log this session"
  const cli = new URL('../cli/main.mjs', import.meta.url).pathname;
  const session = (id, ...a) => JSON.parse(execFileSync(process.execPath, [cli, 'session', id, ...a], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }).toString());
  assert.deepEqual([session('pick').on, session('pick').project], [false, null]);
  assert.throws(() => session('pick', 'start'), /no project/);
  const v = session('pick', 'project', 'pf');
  assert.deepEqual([v.on, v.project, v.repoProject, v.override], [true, 'Finance', 'Finance', null]);
  assert.equal(store.loadConfig().links['github.com/acme/picker'].projectName, 'Finance', 'first pick links the repo');
  assert.deepEqual([session('pick', 'stop').on, session('pick', 'start').on], [false, true]);
  handle('SessionStart', ev('pick2', dir, { source: 'startup' })); handle('UserPromptSubmit', ev('pick2', dir));
  assert.deepEqual([session('pick2').on, session('pick2').project], [true, 'Finance'], 'the next session in the repo starts by itself');
  assert.throws(() => session('pick2', 'project', 'p1'), /already has a project/, 'the band cannot change a project once there is one');
  await tools.choose_project.run({ session: 'pick2', scope: 'session', project: 'p1' });
  assert.deepEqual([session('pick2').project, session('pick2').repoProject], ['koala-inspector', 'Finance'], 'asked in chat: this session only');
  for (const id of ['pick', 'pick2']) { handle('Stop', ev(id, dir)); handle('SessionEnd', ev(id, dir)); }
});

test('a first turn with no name in its events takes the name from the transcript', async () => {
  const t = Date.now() - 6 * M; const f = path.join(tmp, 'untitled.jsonl');
  const rec = (r) => fs.appendFileSync(f, `${JSON.stringify(r)}\n`);
  handle('SessionStart', ev('untitled', repo, { source: 'startup', transcript_path: f }), t); handle('UserPromptSubmit', ev('untitled', repo, { transcript_path: f }), t);
  const name = async () => (await tools.track.run({ session: 'untitled' })).entryName;
  assert.equal(await name(), 'koala-inspector: …', 'no transcript yet');
  rec({ type: 'ai-title', aiTitle: 'Generated name' }); assert.equal(await name(), 'Generated name');
  rec({ type: 'custom-title', customTitle: 'Chosen name' }); rec({ type: 'ai-title', aiTitle: 'Generated again' }); assert.equal(await name(), 'Chosen name');
  handle('Stop', ev('untitled'), t + 4 * M); assert.equal(of('untitled')[0].title, 'Chosen name');
  handle('UserPromptSubmit', ev('untitled', repo, { session_title: 'Later name' }), t + 5 * M); assert.equal(of('untitled')[0].title, 'Later name', 'a name from events wins');
  handle('Stop', ev('untitled'), t + 5.5 * M); handle('SessionEnd', ev('untitled'), t + 5.5 * M);
});

test('parallel hooks do not lose updates', async () => {
  const cli = new URL('../cli/main.mjs', import.meta.url).pathname;
  const run = (kind, e) => new Promise((r) => { const p = spawn(process.execPath, [cli, 'hook', kind], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env }); p.on('exit', r); p.stdin.end(JSON.stringify(e)); });
  handle('UserPromptSubmit', ev('par'), Date.now() - 5 * M);
  await Promise.all(Array.from({ length: 12 }, () => run('SubagentStop', ev('par', repo, { agent_id: 'a', agent_type: 'Explore' }))));
  handle('Stop', ev('par')); assert.equal(of('par')[0].subagents, 12);
});
