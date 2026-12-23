// Claude Code adapter: hook payloads -> tracker events, transcript timestamps -> activity,
// plus installing the plugin. Everything Claude Code specific lives in this folder.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handle, registerActivity, registerTitle, tracking } from '../../core/track.mjs';
import { allBlocks, at, launcher, loadCache, loadConfig, log, updateCache, writeLauncher } from '../../core/store.mjs';
import { repoInfo } from '../../core/repo.mjs';
import { installStatusLine, render, statusLineInstalled, uninstallStatusLine } from './statusline.mjs';

export const statusLine = render;

export const id = 'claude-code';
export const name = 'Claude Code';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = path.join(ROOT, 'cli/main.mjs');
const PLUGIN = 'clockify@gyoza';
const TAIL = 20 * 1024 * 1024;

function tail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, TAIL));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}

/** Times at which the session or its subagents did something. Only timestamps are read, never content. */
export function transcriptActivity({ path: transcript }, from, to) {
  if (!transcript) return [];
  const files = [transcript];
  const sub = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  try { for (const n of fs.readdirSync(sub)) if (n.endsWith('.jsonl')) files.push(path.join(sub, n)); } catch {}
  const out = [];
  for (const f of files) {
    try {
      if (fs.statSync(f).mtimeMs < from) continue;
      for (const line of tail(f).split('\n')) {
        if (!/"type":\s*"(assistant|user)"/.test(line)) continue;
        let t; try { t = Date.parse(JSON.parse(line).timestamp); } catch { continue; }
        if (t > from && t < to) out.push(t);
      }
    } catch {}
  }
  return out.sort((a, b) => a - b);
}
registerActivity(id, transcriptActivity);

/** The session's name as the transcript records it: the last one set, else the last one generated. */
export function transcriptTitle({ path: transcript }) {
  if (!transcript || !fs.existsSync(transcript)) return '';
  let custom = ''; let ai = '';
  for (const line of tail(transcript).split('\n')) {
    if (!/^\{"type":\s*"(custom|ai)-title"/.test(line)) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (r.type === 'custom-title') custom = r.customTitle || ''; else ai = r.aiTitle || ai;
  }
  return custom || ai;
}
registerTitle(id, transcriptTitle);

const isAgentTask = (t) => ['subagent', 'workflow', 'teammate'].includes(t.type) && !/complete|fail|kill|stop/i.test(t.status || '');

/** Maps one hook payload to a tracker event, or null when the tracker does not care. */
export function toEvent(hook, e) {
  if (!e.session_id) return null;
  const base = { session: e.session_id, cwd: e.cwd, title: e.session_title, activity: e.transcript_path && { kind: id, path: e.transcript_path } };
  switch (hook) {
    case 'SessionStart': return ['start', { ...base, resumed: !!e.source && e.source !== 'startup' }];
    case 'UserPromptSubmit': return e.agent_id ? null : ['prompt', base];
    case 'Wait': return ['wait', base];
    case 'Resume': return ['resume', { ...base, ranMs: /^(AskUserQuestion|ExitPlanMode)$/.test(e.tool_name) ? 0 : e.duration_ms || 0 }];
    case 'SubagentStop': return e.agent_type ? ['subagent', base] : null; // Claude Code's own helper agents have no type
    case 'Stop': return e.agent_id ? null : ['stop', { ...base, background: (e.background_tasks || []).some(isAgentTask) }];
    case 'SessionEnd': return ['end', base];
    default: return null;
  }
}

export function hook(kind, e, now) {
  const ev = toEvent(kind, e);
  return ev ? handle(ev[0], ev[1], now) : null;
}

/** Lines to show when a session opens: notices, and why this session is or is not reported. */
function startNotice(e) {
  const repo = repoInfo(e.cwd); const cache = loadCache(); const lines = [];
  if (cache.notices?.[repo.key]) lines.push(cache.notices[repo.key]);
  if (cache.reportNotice) lines.push(cache.reportNotice);
  const t = tracking(null, repo, loadConfig(), cache.projects || []);
  const maybe = t.r.suggestions?.length ? ` (maybe ${t.r.suggestions.join(' or ')})` : '';
  if (t.r.action === 'hold' && repo.git && allBlocks().some((b) => b.repoKey === repo.key && b.status === 'held' && !b.off)) {
    lines.push(`${repo.name} has time waiting for a project${maybe}. Run /clockify:link to choose one.`);
  } else if (t.r.action === 'hold' && repo.git && maybe) {
    lines.push(`Not reporting this session: ${repo.name} has no project yet${maybe}. Run /clockify:link to choose one; the first pick links the repo.`);
  }
  if (lines.length) updateCache((c) => { if (c.notices) delete c.notices[repo.key]; delete c.reportNotice; });
  return lines;
}

/** Entry point for `run.sh hook claude-code <Hook>`. Must never get in the way of Claude Code. */
export async function runHook(kind) {
  try {
    const ready = fs.existsSync(at('config.json'));
    if (kind === 'SessionStart') {
      if (ready) writeLauncher(ROOT); // the plugin may have moved with an update
      else { process.stdout.write(JSON.stringify({ systemMessage: 'Clockify is installed but not connected yet. Run /clockify:setup.' })); return; }
    }
    if (!ready) return;
    const e = JSON.parse(fs.readFileSync(0, 'utf8'));
    hook(kind, e);
    if (kind === 'SessionStart' && e.source !== 'compact') {
      const lines = startNotice(e);
      if (lines.length) process.stdout.write(JSON.stringify({ systemMessage: `Clockify: ${lines.join('\n')}` }));
    }
    if (['SessionStart', 'Stop', 'SessionEnd'].includes(kind)) {
      spawn(process.execPath, [CLI, 'tick'], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (err) { log(`hook ${kind}: ${err.message}`); }
}

/** Which folder and session an MCP call comes from. */
export const context = () => ({ projectDir: process.env.CLAUDE_PROJECT_DIR, sessionId: process.env.CLAUDE_CODE_SESSION_ID });

const claude = (...args) => spawnSync('claude', args, { encoding: 'utf8' });
export const available = () => !claude('--version').error;

/** Adds this folder as a plugin marketplace and installs (or refreshes) the plugin for the user. */
export function install(root = ROOT) {
  if (!available()) return { ok: false, message: 'Claude Code CLI not found, skipped.' };
  // Running from the installed plugin itself (/clockify:setup): the plugin is there already.
  if (root.split(path.sep).join('/').includes('/.claude/plugins/')) {
    const line = loadConfig().statusLine ? applyStatusLine(true) : 'status line badge off';
    return { ok: true, message: `plugin in place, ${line}.` };
  }
  const add = claude('plugin', 'marketplace', 'add', root);
  if (add.status !== 0) claude('plugin', 'marketplace', 'update', 'gyoza');
  const listed = (claude('plugin', 'list').stdout || '').includes(PLUGIN);
  const r = listed ? claude('plugin', 'update', PLUGIN) : claude('plugin', 'install', PLUGIN);
  const line = loadConfig().statusLine ? applyStatusLine(true) : 'status line badge off';
  return r.status === 0
    ? { ok: true, message: `plugin installed, ${line}. Restart open Claude Code sessions.` }
    : { ok: false, message: `Could not install the Claude Code plugin. Run:\n  claude plugin marketplace add "${root}"\n  claude plugin install ${PLUGIN}\n${(r.stderr || '').trim()}` };
}

/** Turns the badge on or off in ~/.claude/settings.json. Called by setup and when the statusLine setting changes. */
export function applyStatusLine(on) {
  try { if (!on) { uninstallStatusLine(); return 'status line badge removed'; } return `status line badge ${installStatusLine(launcher())}`; }
  catch (e) { return `status line not changed (${e.message})`; }
}

export function uninstall() {
  try { uninstallStatusLine(); } catch {}
  if (!available()) return;
  claude('plugin', 'uninstall', PLUGIN); claude('plugin', 'marketplace', 'remove', 'gyoza');
}

export const checks = () => [
  [available() && (claude('plugin', 'list').stdout || '').includes(PLUGIN), 'Claude Code plugin installed'],
  [statusLineInstalled(), 'Claude Code status line badge'],
];
