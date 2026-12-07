// Claude Code status line: runs the status line you had before, then appends the Clockify badge.
// Claude Code allows one status line command, so setup saves yours as `statusLineChain` and puts this in its place.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { at, loadConfig, updateConfig } from '../../core/store.mjs';
import { hm, loadSession, sessionSummary } from '../../core/summary.mjs';

const C = { green: '\x1b[32m', yellow: '\x1b[33m', dim: '\x1b[2m', reset: '\x1b[0m' };

/** One short segment: project and session time, or why this session is not reported. */
export function badge(v) {
  const t = hm(v.ms).replace(' ', '');
  if (!v.on) return `${C.dim}⏸ Clockify off${C.reset}`;
  if (v.action === 'ignore') return `${C.dim}⏸ Clockify: repo ignored${C.reset}`;
  if (v.action === 'hold') return `${C.yellow}⏱ no project ${t} · /clockify:link${C.reset}`;
  return `${v.running ? C.green : ''}⏱ ${v.project || `new: ${v.repo}`} ${t}${C.reset}`;
}

/** input = the JSON Claude Code sends the status line command. Never throws. */
export function render(input, { chain, now } = {}) {
  let cfg = {}; try { cfg = loadConfig(); } catch {}
  chain ??= cfg.statusLineChain;
  let prev = '';
  if (chain) {
    const r = spawnSync('/bin/sh', ['-c', chain], { input, encoding: 'utf8', timeout: 3000 });
    prev = (r.stdout || '').replace(/\n+$/, '');
  }
  let mine = '';
  try {
    if (cfg.statusLine && cfg.workspaceId) {
      const e = JSON.parse(input);
      mine = badge(sessionSummary(loadSession(e.session_id), e.workspace?.current_dir || e.cwd, now));
    }
  } catch {}
  return [prev, mine].filter(Boolean).join(' │ ');
}

const SETTINGS = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
const command = (script) => `/bin/sh "${script}" statusline`;
const isOurs = (cmd) => /clockify[^"]*run\.sh"? statusline$/.test(cmd || "");

function readSettings() {
  const f = SETTINGS();
  if (!fs.existsSync(f)) return {};
  return JSON.parse(fs.readFileSync(f, 'utf8')); // throws on a broken file: better than overwriting it
}
function writeSettings(d) {
  const f = SETTINGS(); fs.mkdirSync(path.dirname(f), { recursive: true });
  if (fs.existsSync(f) && !fs.existsSync(`${f}.clockify-backup`)) fs.copyFileSync(f, `${f}.clockify-backup`);
  const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, `${JSON.stringify(d, null, 2)}\n`); fs.renameSync(tmp, f);
}

const saveChain = (chain) => {
  updateConfig((c) => { c.statusLineChain = chain || null; });
  fs.writeFileSync(at('statusline-chain'), chain || '', { mode: 0o600 }); // the launcher's fallback if the install is gone
};

/** Puts the badge in Claude Code's status line (via the launcher script), keeping the one you had in front of it. */
export function installStatusLine(script) {
  const d = readSettings(); const cur = d.statusLine?.command;
  if (!isOurs(cur)) saveChain(cur);
  if (cur === command(script)) return 'already there';
  d.statusLine = { ...(d.statusLine || {}), type: 'command', command: command(script) };
  writeSettings(d);
  return cur && !isOurs(cur) ? 'added after your existing status line' : 'added';
}

export function uninstallStatusLine() {
  const d = readSettings();
  if (!isOurs(d.statusLine?.command)) return;
  const chain = loadConfig().statusLineChain;
  if (chain) d.statusLine = { ...d.statusLine, command: chain }; else delete d.statusLine;
  writeSettings(d);
  saveChain(null);
}

export const statusLineInstalled = () => { try { return isOurs(readSettings().statusLine?.command); } catch { return false; } };
