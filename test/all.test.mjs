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
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  store.updateConfig((c) => Object.assign(c, { apiBase: `http://127.0.0.1:${server.address().port}`, workspaceId: 'w', userId: 'u', onNoMatch: 'create', autoStart: 'always', autoLink: true, notify: false, reportDir: path.join(tmp, 'reports'), autoRequestsPerHour: 1000 }));
  store.updateCache((c) => { c.lastReport = '2000-01'; });
  repo = path.join(tmp, 'koala-inspector'); fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 'g@x.y'); git(repo, 'config', 'user.name', 'g');
  git(repo, 'remote', 'add', 'origin', 'git@github.com:Gyoza/koala-inspector.git'); git(repo, 'commit', '-q', '--allow-empty', '-m', 'old', '--date', '2020-01-01T00:00:00Z');
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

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

test('matching: confident names link, vague ones ask, unknown ones create', () => {
  const P = (...n) => n.map((name, i) => ({ id: `x${i}`, name, clientName: '' })); const R = (name, owner = 'me') => ({ name, key: `github.com/${owner}/${name}`, git: true });
  const cfg = { ...store.DEFAULTS, onNoMatch: 'create', autoLink: true };
  assert.equal(score(R('aitoday'), { name: 'AI Today' }), 1);
  assert.equal(resolve(R('koala-inspector-dev'), null, cfg, P('Koala Inspector', 'Other')).project.name, 'Koala Inspector');
  assert.equal(resolve(R('web', 'acme'), null, cfg, P('Acme')).project.name, 'Acme');
  assert.deepEqual(resolve(R('finance-agent'), null, cfg, P('Finance')), { action: 'hold', suggestions: ['Finance'] });
  assert.equal(resolve(R('koala'), null, cfg, P('Koala', 'koala')).action, 'hold');
  assert.equal(resolve(R('brand-new'), null, cfg, P('Finance')).action, 'create');
  assert.equal(resolve({ name: 'tmp', key: '/tmp', git: false }, null, cfg, []).action, 'hold');
  const ruled = { ...cfg, rules: [{ match: 'github.com/acme/*', projectId: 'r', projectName: 'R' }] };
  assert.equal(resolve(R('zzz', 'acme'), null, ruled, []).project.id, 'r'); assert.equal(resolve(R('zzz', 'acmeX'), null, ruled, []).action, 'create');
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

test('sync creates the project once, tags entries, never bills, survives a repeat', async () => {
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

test('tools: choose, hold and release, move, edit keeps other fields, delete', async () => {
  process.env.CLAUDE_PROJECT_DIR = repo; db.projects.push({ id: 'pf', name: 'Finance', clientName: 'Acme' });
  const fin = path.join(tmp, 'finance-agent'); fs.mkdirSync(fin); git(fin, 'init', '-q'); store.updateCache((c) => { c.projectsAt = 0; });
  quick('fin', fin, 60); await sync(); assert.equal(of('fin')[0].status, 'held', 'autoStart always: reported, waits for a project');
  process.env.CLAUDE_PROJECT_DIR = fin; const r = await tools.choose_project.run({ project: 'finance', billable: true });
  assert.equal(r.sync.sent, 1); const e = db.entries.at(-1); assert.deepEqual([e.projectId, e.billable], ['pf', true]);
  await assert.rejects(tools.choose_project.run({ project: 'Nope' }), /No active/);
  await tools.edit_entry.run({ id: e.id, description: 'שלום' }); const f = db.entries.find((x) => x.id === e.id);
  assert.deepEqual([f.description, f.projectId, f.billable, f.start, f.end, f.tagIds], ['שלום', 'pf', true, e.start, e.end, ['t1']]);
  await assert.rejects(tools.edit_entry.run({ id: e.id, end: '2001-01-01T00:00:00' }), /after the start/);
  const mv = await tools.choose_project.run({ project: 'Brand New', create: true, moveThisMonth: true });
  if (new Date(Date.now() - 60 * M).getMonth() === new Date().getMonth()) assert.equal(mv.moved, 1);
  await tools.delete_entry.run({ id: e.id }); assert.ok(!db.entries.some((x) => x.id === e.id));
  handle('UserPromptSubmit', ev('once', fin)); await tools.choose_project.run({ project: 'Finance', scope: 'session' }); handle('Stop', ev('once', fin), Date.now() + 2 * M); handle('SessionEnd', ev('once', fin), Date.now() + 2 * M); await sync();
  assert.equal(db.entries.at(-1).projectId, 'pf');
  await tools.choose_project.run({ ignore: true }); quick('ign', fin, 50); await sync(); assert.equal(of('ign')[0].status, 'ignored');
  await assert.rejects(tools.configure.run({ set: { apiBase: 'https://evil.test' } }), /Invalid/);
  assert.throws(() => client({ base: 'https://evil.test' }), /Refusing/);
});

test('toggle: off without a project, on reports the whole session; entries take the session name and follow renames', async () => {
  await tools.configure.run({ set: { autoStart: 'linked' } });
  const scratch = path.join(tmp, 'scratch'); fs.mkdirSync(scratch); process.env.CLAUDE_PROJECT_DIR = scratch;
  const t = Date.now() - 40 * M;
  handle('UserPromptSubmit', ev('tog', scratch, { session_title: 'Fix login' }), t); handle('Stop', ev('tog', scratch), t + 5 * M);
  assert.equal(of('tog')[0].off, true, 'not a repo with a project: off by default');
  handle('UserPromptSubmit', ev('tog', scratch), Date.now() - 20 * M);
  assert.equal((await tools.track.run({})).reporting, 'off');
  assert.equal((await tools.track.run({ enabled: true })).reporting, 'on'); assert.equal(of('tog')[0].off, false, 'earlier time is released');
  await tools.choose_project.run({ project: 'Finance', scope: 'session' });
  handle('Stop', ev('tog', scratch), Date.now() - 18 * M); handle('SessionEnd', ev('tog', scratch), Date.now() - 18 * M); await sync();
  assert.equal(of('tog').length, 1); const id = of('tog')[0].entryId; const e = () => db.entries.find((x) => x.id === id);
  assert.deepEqual([e().description, e().projectId], ['Fix login', 'pf']);
  handle('SessionStart', ev('tog', scratch, { session_title: 'Fix login flow' })); await sync(); assert.equal(e().description, 'Fix login flow');
  handle('UserPromptSubmit', ev('tog', scratch)); await tools.track.run({ name: 'Login work' }); await sync(); assert.equal(e().description, 'Login work');
  e().description = 'edited by hand'; await tools.track.run({ name: '' }); await sync(); assert.equal(e().description, 'edited by hand', 'hand edits win');
  const n = db.entries.length; await tools.track.run({ enabled: false });
  handle('Stop', ev('tog', scratch), Date.now() + 3 * M); handle('SessionEnd', ev('tog', scratch), Date.now() + 3 * M); await sync();
  assert.equal(db.entries.length, n, 'off: nothing sent');
  await tools.configure.run({ set: { autoStart: 'always' } });
});

test('settings: autoStart, autoLink, endOnSessionClose, countWaits', async () => {
  const set = (x) => tools.configure.run({ set: x });
  await set({ autoStart: 'never' }); quick('never', repo, 30); assert.equal(of('never')[0].off, true);
  const loose = path.join(tmp, 'loose'); fs.mkdirSync(loose);
  await set({ autoStart: 'always' }); quick('always', loose, 28); assert.equal(of('always')[0].off, false);
  await sync(); assert.equal(of('always')[0].status, 'held', 'always: reported, waits for a project');
  await set({ autoStart: 'linked' }); quick('linked', repo, 27); assert.equal(of('linked')[0].off, false, 'linked: the repo has its project');
  quick('nolink', loose, 26); assert.equal(of('nolink')[0].off, true, 'linked: no project, never auto-started');
  await set({ autoStart: 'always' });
  const P = [{ id: 'k', name: 'Koala Inspector', clientName: '' }]; const R = { name: 'koala-inspector', key: 'github.com/x/koala-inspector', git: true };
  assert.equal(resolve(R, null, store.loadConfig(), P).action, 'use');
  await set({ autoLink: false }); assert.deepEqual(resolve(R, null, store.loadConfig(), P), { action: 'hold', suggestions: ['Koala Inspector'] }); await set({ autoLink: true });
  await set({ endOnSessionClose: false }); quick('keep', repo, 40); assert.equal(of('keep')[0].status, 'open'); sweep(); assert.equal(of('keep')[0].status, 'pending', 'idle ends it');
  await set({ endOnSessionClose: true, countWaits: false });
  const u = Date.now() - 20 * M; handle('UserPromptSubmit', ev('cw'), u); handle('Wait', ev('cw'), u + 2 * M);
  handle('Resume', ev('cw', repo, { tool_name: 'AskUserQuestion' }), u + 7 * M); handle('Stop', ev('cw'), u + 9 * M); handle('SessionEnd', ev('cw'), u + 9 * M);
  assert.deepEqual(of('cw').map((b) => (b.end - b.start) / M), [2, 2]);
  await set({ countWaits: true });
  await assert.rejects(set({ autoStart: 'sometimes' }), /Invalid/);
  assert.equal((await sync()).error, null);
});

test('status line: badge per state, chained after the existing one, install and uninstall restore it', async () => {
  const sl = await import('../platforms/claude-code/statusline.mjs');
  const plain = (x) => x.replace(/\x1b\[\d+m/g, '');
  assert.equal(plain(sl.badge({ on: true, action: 'use', project: 'Finance', ms: 65 * M, running: true })), '⏱ Finance 1h05m');
  assert.equal(plain(sl.badge({ on: true, action: 'hold', ms: 0 })), '⏱ no project 0h00m · /clockify:link');
  assert.equal(plain(sl.badge({ on: false })), '⏸ Clockify off');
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

test('picker: a repo pick replaces an earlier session choice, so the session reports to it', async () => {
  await tools.configure.run({ set: { autoStart: 'linked', autoLink: false } });
  const dir = path.join(tmp, 'picker'); fs.mkdirSync(dir); git(dir, 'init', '-q'); git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/picker.git');
  handle('UserPromptSubmit', ev('pick', dir), Date.now() - 2 * M);
  await tools.choose_project.run({ session: 'pick', scope: 'session', ignore: true }); // the old picker's "Do not log this session"
  const cli = new URL('../cli/main.mjs', import.meta.url).pathname;
  const session = (...a) => JSON.parse(execFileSync(process.execPath, [cli, 'session', 'pick', ...a], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] }).toString());
  assert.equal(session().on, false);
  const v = session('project', 'pf');
  assert.deepEqual([v.on, v.project, v.repoProject, v.override], [true, 'Finance', 'Finance', null]);
  assert.equal(store.loadConfig().links['github.com/acme/picker'].projectName, 'Finance', 'first pick links the repo');
  const none = session('project', 'none');
  assert.deepEqual([none.on, none.repoProject], [false, 'Finance'], 'None stops this session, the repo keeps its project');
  await tools.configure.run({ set: { autoStart: 'always', autoLink: true } });
});

test('parallel hooks do not lose updates', async () => {
  const cli = new URL('../cli/main.mjs', import.meta.url).pathname;
  const run = (kind, e) => new Promise((r) => { const p = spawn(process.execPath, [cli, 'hook', kind], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env }); p.on('exit', r); p.stdin.end(JSON.stringify(e)); });
  handle('UserPromptSubmit', ev('par'), Date.now() - 5 * M);
  await Promise.all(Array.from({ length: 12 }, () => run('SubagentStop', ev('par', repo, { agent_id: 'a', agent_type: 'Explore' }))));
  handle('Stop', ev('par')); assert.equal(of('par')[0].subagents, 12);
});
