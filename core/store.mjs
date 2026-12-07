// Local state: plain JSON under ~/.clockify-agents, written atomically under a lock.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = process.env.CLOCKIFY_AGENTS_HOME || path.join(os.homedir(), '.clockify-agents');
export const at = (...p) => path.join(HOME, ...p);

export const DEFAULTS = {
  apiBase: 'https://api.clockify.me/api/v1',
  workspaceId: null,
  billable: false,          // can be overridden per link
  tag: 'claude-code',
  autoStart: true,          // auto-start: a session created in a repo linked to a project starts its entry at once
  idleMinutes: 30,          // auto-stop: an entry ends after this long with no agent work; shorter pauses stay inside it
  endOnSessionClose: true,  // auto-stop: closing, archiving or deleting a session ends its entry at once
  countWaits: true,         // time waiting for your approval or answer counts, unless longer than idleMinutes
  minMinutes: 1,            // shorter blocks are not sent
  maxSilentMinutes: 60,     // no agent activity for this long = laptop asleep or hung
  describe: ['title', 'commits', 'branch'], // first available; title = session name, sent as is
  autoRequestsPerHour: 20,  // Clockify Free allows 30/hour per workspace
  reportDir: '~/clockify-reports',
  reportHour: 9,
  notify: true,
  statusLine: true,         // Clockify badge in the agent's status line
  rules: [],                // [{ match: "github.com/acme/*", projectId, projectName, billable }]: links by pattern, set by hand
  links: {},                // repoKey -> { projectId, projectName, billable }: set by the first project picked for the repo
};

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`Cannot read ${file}: ${e.message}`);
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Returns a release function, or null if the lock stayed busy for waitMs. */
export function acquire(name, waitMs) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const file = at(`${name}.lock`);
  const until = Date.now() + waitMs;
  // The lock appears with its owner's pid already inside (link is atomic), so it is never seen half-written.
  const mine = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(mine, String(process.pid));
  try {
    for (;;) {
      try { fs.linkSync(mine, file); return () => fs.rmSync(file, { force: true }); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
      let owner = 0;
      try { owner = Number(fs.readFileSync(file, 'utf8')); } catch { continue; }
      if (!alive(owner)) {
        const dead = `${mine}.dead`;
        try {
          fs.renameSync(file, dead);
          // Someone else may have replaced the dead lock first; if so, put theirs back.
          if (Number(fs.readFileSync(dead, 'utf8')) !== owner) { try { fs.linkSync(dead, file); } catch {} }
          fs.rmSync(dead, { force: true });
        } catch {}
        continue;
      }
      if (Date.now() > until) return null;
      nap(15);
    }
  } finally { fs.rmSync(mine, { force: true }); }
}

let held = false;
/** Short, local-only critical section. Never do network work inside it. */
export function locked(fn) {
  if (held) return fn();
  const release = acquire('state', 4000);
  if (!release) throw new Error('clockify-agents state is busy');
  held = true;
  try { return fn(); } finally { held = false; release(); }
}

export const loadConfig = () => {
  const raw = readJson(at('config.json'), {});
  if (raw.mergeGapMinutes !== undefined && raw.idleMinutes === undefined) raw.idleMinutes = raw.mergeGapMinutes; // 1.0 name
  if (typeof raw.autoStart === 'string') raw.autoStart = raw.autoStart !== 'never'; // 1.x: linked | always | never
  const { onNoMatch, defaultProjectId, autoLink, ...cfg } = raw; // 1.x: linking was partly automatic, now it is by hand only
  return { ...DEFAULTS, ...cfg };
};
export const updateConfig = (fn) => locked(() => {
  const raw = readJson(at('config.json'), {});
  raw.links ??= {}; raw.rules ??= [];
  fn(raw);
  writeJson(at('config.json'), raw);
});

export const loadCache = () => readJson(at('cache.json'), {});
export const updateCache = (fn) => locked(() => {
  const c = loadCache(); const out = fn(c); writeJson(at('cache.json'), c); return out;
});

const safe = (id) => String(id).replace(/[^\w-]/g, '_').slice(0, 100);
export const sessionFile = (id) => at('sessions', `${safe(id)}.json`);
export const waitFile = (id) => at('waiting', safe(id));
export const loadSessions = () => {
  let names = [];
  try { names = fs.readdirSync(at('sessions')); } catch {}
  return names.filter((n) => n.endsWith('.json')).map((n) => readJson(at('sessions', n), null)).filter(Boolean);
};

export const monthOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
export const prevMonth = (now = Date.now()) => { const d = new Date(now); return monthOf(new Date(d.getFullYear(), d.getMonth() - 1, 1).getTime()); };
export const monthRange = (m) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new Error(`Month must look like 2026-11, got "${m}"`);
  const [y, mo] = m.split('-').map(Number);
  return [new Date(y, mo - 1, 1).getTime(), new Date(y, mo, 1).getTime()];
};

/** Blocks live in one file per month, keyed by the month they started in. */
export const blockMonths = () => {
  try { return fs.readdirSync(at('blocks')).filter((n) => /^\d{4}-\d\d\.json$/.test(n)).map((n) => n.slice(0, 7)).sort(); }
  catch { return []; }
};
export const loadBlocks = (month) => readJson(at('blocks', `${month}.json`), []);
export const allBlocks = () => blockMonths().flatMap(loadBlocks);
export function saveBlock(block) {
  locked(() => {
    const m = monthOf(block.start);
    const list = loadBlocks(m);
    const i = list.findIndex((b) => b.id === block.id);
    if (i < 0) list.push(block); else list[i] = block;
    writeJson(at('blocks', `${m}.json`), list);
  });
}
/** Re-reads the block under the lock, so concurrent hooks never overwrite each other. */
export const patchBlock = (b, patch) => locked(() => {
  const cur = loadBlocks(monthOf(b.start)).find((x) => x.id === b.id);
  if (!cur) return null;
  const next = { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) };
  saveBlock(next);
  return next;
});

export function log(msg) {
  try {
    fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
    const f = at('log.txt');
    if (fs.existsSync(f) && fs.statSync(f).size > 512_000) fs.renameSync(f, `${f}.old`);
    fs.appendFileSync(f, `${new Date().toISOString()} ${msg}\n`, { mode: 0o600 });
  } catch {}
}

/**
 * A launcher at a fixed path (~/.clockify-agents/run.sh) that runs whichever install is current.
 * Plugin managers move the code on every update; the background job and status line point here instead.
 * `root` is refreshed by setup and by every session start.
 */
export const launcher = () => at('run.sh');
const LAUNCHER = `#!/bin/sh
# Written by clockify-agents. Runs the current install, wherever it lives (see ./root).
here=$(dirname "$0")
root=$(cat "$here/root" 2>/dev/null)
[ -f "$root/cli/run.sh" ] && exec /bin/sh "$root/cli/run.sh" "$@"
# Install gone: keep the status line you had, and say so elsewhere.
[ "$1" = statusline ] && [ -s "$here/statusline-chain" ] && exec /bin/sh -c "$(cat "$here/statusline-chain")"
[ "$1" = statusline ] && exit 0
echo "clockify-agents: install not found at '$root'. Run its setup again." >&2
exit 1
`;
export function writeLauncher(root) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const write = (f, s, mode = 0o600) => { if ((() => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } })() !== s) fs.writeFileSync(f, s, { mode }); };
  write(at('root'), root);
  write(launcher(), LAUNCHER, 0o700);
}
