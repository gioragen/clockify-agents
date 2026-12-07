// Turns Claude Code hook events into work blocks. Local only: no network here.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { allBlocks, blockMonths, loadBlocks, loadConfig, loadSessions, locked, patchBlock, readJson, saveBlock, sessionFile, waitFile, writeJson } from './store.mjs';
import { commitsBetween, repoInfo } from './repo.mjs';

const MIN = 60_000;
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
export function activity(transcript, from, to) {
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

/** Splits [start,end] at long silences, then removes the time spent waiting for you. */
export function segments(start, end, times, waits, maxSilent) {
  const pts = [start, ...times.filter((t) => t > start && t < end), end];
  let segs = []; let s = start;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i] - pts[i - 1] > maxSilent) { segs.push([s, pts[i - 1]]); s = pts[i]; }
  }
  segs.push([s, end]);
  for (const [a, b] of waits) {
    segs = segs.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, Math.max(x, a)], [Math.min(y, b), y]]));
  }
  return segs.filter(([a, b]) => b > a);
}

const load = (e) => readJson(sessionFile(e.session_id), null) || { id: e.session_id, waits: [], subagents: 0 };
const save = (s) => writeJson(sessionFile(s.id), s);

function addSegments(s, segs, cfg) {
  const { repo } = s.turn;
  let block = s.blockId ? allRecent().find((b) => b.id === s.blockId) : null;
  segs.forEach(([a, b], i) => {
    const joins = block && block.status === 'open' && block.repoKey === repo.key && a - block.end <= cfg.mergeGapMinutes * MIN;
    if (!joins) {
      if (block?.status === 'open') patchBlock(block, { status: 'pending' });
      block = {
        id: randomUUID(), sessionId: s.id, repoKey: repo.key, repoName: repo.name, git: repo.git, start: a, end: b,
        activeMs: 0, turns: 0, subagents: 0, commits: [], status: 'open', override: s.override || null,
      };
    }
    block.end = Math.max(block.end, b);
    block.activeMs += b - a;
    block.branch = repo.branch || block.branch || '';
    block.title = s.title || block.title || '';
    for (const c of commitsBetween(s.turn.cwd, a, b)) if (!block.commits.includes(c)) block.commits.push(c);
    if (i === segs.length - 1) { block.turns++; block.subagents += s.subagents; s.subagents = 0; }
    saveBlock(block);
  });
  s.blockId = block?.id;
}
const allRecent = () => blockMonths().slice(-2).flatMap(loadBlocks);

/** `exact` = we saw the turn end. Otherwise (Esc, crash) the last recorded activity is the end. */
function closeTurn(s, now, exact, cfg) {
  if (!s.turn) return;
  const times = activity(s.transcript, s.turn.start, exact ? now : now - 1500);
  const end = exact ? now : (times.at(-1) ?? s.turn.lastStop ?? s.turn.start);
  // Still "waiting" means the request was denied or cancelled: the wait ended at the next sign of activity.
  if (s.waitSince) { s.waits.push([s.waitSince, times.find((t) => t > s.waitSince) ?? Math.max(s.waitSince, end)]); clearWait(s); }
  const segs = segments(s.turn.start, Math.max(end, s.turn.lastStop ?? 0), times, s.waits, cfg.maxSilentMinutes * MIN);
  if (segs.length) addSegments(s, segs, cfg);
  s.turn = null; s.waits = [];
}
const clearWait = (s) => { s.waitSince = null; fs.rmSync(waitFile(s.id), { force: true }); };

const isAgentTask = (t) => ['subagent', 'workflow', 'teammate'].includes(t.type) && !/complete|fail|kill|stop/i.test(t.status || '');

export function handle(kind, e, now = Date.now()) {
  if (!e.session_id) return;
  const cfg = loadConfig();
  return locked(() => {
    const s = load(e);
    if (e.transcript_path) s.transcript = e.transcript_path;
    if (e.session_title) s.title = e.session_title;
    s.seen = now;

    if (kind === 'SessionStart') {
      s.cwd = e.cwd; s.ended = false;
    } else if (kind === 'UserPromptSubmit' && !e.agent_id) {
      closeTurn(s, now, false, cfg);
      s.cwd = e.cwd; s.ended = false;
      s.turn = { start: now, cwd: e.cwd, repo: repoInfo(e.cwd) };
    } else if (kind === 'Wait') {
      if (s.turn && !s.waitSince) {
        s.waitSince = now;
        fs.mkdirSync(path.dirname(waitFile(s.id)), { recursive: true });
        fs.writeFileSync(waitFile(s.id), '');
      }
    } else if (kind === 'Resume') {
      if (!s.waitSince) return s;
      const ran = /^(AskUserQuestion|ExitPlanMode)$/.test(e.tool_name) ? 0 : e.duration_ms || 0;
      s.waits.push([s.waitSince, Math.max(s.waitSince, now - ran)]);
      clearWait(s);
    } else if (kind === 'SubagentStop') {
      if (!e.agent_type) return s; // Claude Code's own helper agents
      s.subagents++;
    } else if (kind === 'Stop' && !e.agent_id && s.turn) {
      s.turn.repo.branch = repoInfo(e.cwd || s.turn.cwd).branch || s.turn.repo.branch;
      // Background agents still running: leave the turn open, their activity decides where it ends.
      if ((e.background_tasks || []).some(isAgentTask)) s.turn.lastStop = now;
      else closeTurn(s, now, true, cfg);
    } else if (kind === 'SessionEnd') {
      closeTurn(s, now, false, cfg);
      const b = s.blockId && allRecent().find((x) => x.id === s.blockId);
      if (b?.status === 'open') patchBlock(b, { status: 'pending' });
      s.blockId = null; s.ended = true;
    }
    save(s);
    return s;
  });
}

/** Closes blocks nobody is adding to, and turns whose session died without saying goodbye. */
export function sweep(now = Date.now()) {
  const cfg = loadConfig();
  locked(() => {
    const sessions = loadSessions();
    for (const s of sessions) {
      let last = s.seen || 0;
      if (s.turn) {
        last = Math.max(last, activity(s.transcript, s.turn.start, now).at(-1) ?? 0);
        if (now - last > 3 * cfg.maxSilentMinutes * MIN) { closeTurn(s, now, false, cfg); save(s); }
      }
      if (!s.turn && now - last > 45 * 24 * 60 * MIN) fs.rmSync(sessionFile(s.id), { force: true });
    }
    const busy = new Set(loadSessions().filter((s) => s.turn).map((s) => s.blockId));
    for (const b of allBlocks()) {
      if (b.status === 'open' && !busy.has(b.id) && now - b.end > cfg.mergeGapMinutes * MIN) patchBlock(b, { status: 'pending' });
    }
  });
}
