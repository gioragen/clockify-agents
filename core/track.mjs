// Turns agent session events into work blocks. Platform-neutral and local only: no network here.
//
// Platform adapters (see platforms/) translate their own hook payloads into these events:
//   start    { session, cwd, title?, activity?, resumed? }   a session opened; resumed = an existing one reopened
//   prompt   { session, cwd, title?, activity? }   the person asked the agent for something: a turn starts
//   wait     { session }                           the agent is blocked on the person (permission, question)
//   resume   { session, ranMs? }                   the block ended; ranMs = time the tool itself ran, which counts
//   subagent { session }                           a helper agent finished
//   stop     { session, cwd?, background? }        the turn ended; background = helper agents still running
//   end      { session }                           the session closed
// `activity` is { kind, ... }: the reader registered for that kind returns timestamps of agent activity.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { blockMonths, loadBlocks, loadCache, loadConfig, loadSessions, locked, patchBlock, readJson, saveBlock, sessionFile, waitFile, writeJson } from './store.mjs';
import { commitsBetween, repoInfo } from './repo.mjs';
import { resolve } from './match.mjs';

const MIN = 60_000;
const UNSENT = ['open', 'pending', 'held'];

const readers = new Map();
/** A platform registers how to read activity timestamps for its sessions. */
export const registerActivity = (kind, read) => readers.set(kind, read);
function activity(s, from, to) {
  const read = s.activity && readers.get(s.activity.kind);
  try { return read ? read(s.activity, from, to) : []; } catch { return []; }
}

const titleReaders = new Map();
/** A platform registers how to look up a session's name when its events did not carry one. */
export const registerTitle = (kind, read) => titleReaders.set(kind, read);
/** The session's name: from its events, else looked up (Claude Code's first turn has no name in its events). */
export function titleOf(s) {
  if (s.title) return s.title;
  const read = s.activity && titleReaders.get(s.activity.kind);
  try { return (read && read(s.activity)) || ''; } catch { return ''; }
}

/** Splits [start,end] at long silences, then removes waits for the person longer than keepWait. */
export function segments(start, end, times, waits, maxSilent, keepWait = 0) {
  const pts = [start, ...times.filter((t) => t > start && t < end), end];
  let segs = []; let s = start;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i] - pts[i - 1] > maxSilent) { segs.push([s, pts[i - 1]]); s = pts[i]; }
  }
  segs.push([s, end]);
  for (const [a, b] of waits.filter(([a, b]) => b - a > keepWait)) {
    segs = segs.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, Math.max(x, a)], [Math.min(y, b), y]]));
  }
  return segs.filter(([a, b]) => b > a);
}

/**
 * Whether a session's time is reported to Clockify. Never without a project (this session's choice, the repo's
 * link or a rule). Then: started or stopped by hand, else autoStart as it applied when the session was created.
 * why: 'no project' | 'started' | 'stopped' | 'autoStart' | 'autoStart off' | 'not linked at start'
 */
export function tracking(s, repo, cfg = loadConfig(), projects = loadCache().projects || []) {
  const r = resolve(repo, s?.override || null, cfg, projects);
  if (r.action !== 'use') return { on: false, why: 'no project', r };
  if (typeof s?.track === 'boolean') return { on: s.track, why: s.track ? 'started' : 'stopped', r };
  if (cfg.autoStart === false) return { on: false, why: 'autoStart off', r };
  const on = s?.auto ?? true; // sessions from before 2.0 have no `auto`
  return { on, why: on ? 'autoStart' : 'not linked at start', r };
}

/** A block's `off`: false while reported, else why not. Only 'project' blocks are released by a later project choice. */
const offReason = (t) => (t.on ? false : t.why === 'no project' ? 'project' : 'stopped');

const recent = () => blockMonths().slice(-2).flatMap(loadBlocks);

/** After a project was chosen: unsent blocks that were off for lack of a project follow the session's state now. */
export function refreshOff(match) {
  const cfg = loadConfig(); const projects = loadCache().projects || []; const sessions = new Map();
  for (const b of recent()) {
    if (!match(b) || !UNSENT.includes(b.status) || !(b.off === 'project' || b.off === true)) continue;
    if (!sessions.has(b.sessionId)) sessions.set(b.sessionId, readJson(sessionFile(b.sessionId), null) || {});
    const s = sessions.get(b.sessionId);
    const off = offReason(tracking({ ...s, override: b.override || s.override }, { key: b.repoKey, name: b.repoName, git: b.git }, cfg, projects));
    if (b.off !== off) patchBlock(b, { off });
  }
}

/** Gives every block of a session a new entry name. Sync updates entries that were already sent. */
export function retitle(sessionId, title) {
  for (const b of recent()) {
    if (b.sessionId === sessionId && !['ignored', 'skipped'].includes(b.status) && (b.title || '') !== (title || '')) patchBlock(b, { title });
  }
}

function load(id) {
  const s = readJson(sessionFile(id), null) || { id, waits: [], subagents: 0, isNew: true };
  if (s.transcript && !s.activity) { s.activity = { kind: 'claude-code', path: s.transcript }; delete s.transcript; } // 1.0 sessions
  return s;
}
const save = (s) => writeJson(sessionFile(s.id), s);

function addSegments(s, segs, cfg, responded) {
  const { repo } = s.turn;
  const off = offReason(tracking(s, repo, cfg));
  const title = s.name || titleOf(s);
  let block = s.blockId ? recent().find((b) => b.id === s.blockId) : null;
  segs.forEach(([a, b], i) => {
    // Only a turn's first segment can continue the entry: later ones were cut by a silence or an excluded wait.
    const joins = i === 0 && block && block.status === 'open' && block.repoKey === repo.key && a - block.end <= cfg.idleMinutes * MIN;
    if (!joins) {
      if (block?.status === 'open') patchBlock(block, { status: 'pending' });
      block = {
        id: randomUUID(), sessionId: s.id, repoKey: repo.key, repoName: repo.name, git: repo.git, start: a, end: b,
        activeMs: 0, turns: 0, responses: 0, subagents: 0, commits: [], status: 'open', override: s.override || null,
      };
    }
    block.end = Math.max(block.end, b);
    block.activeMs += b - a;
    block.off = off;
    block.branch = repo.branch || block.branch || '';
    block.title = title || block.title || '';
    for (const c of commitsBetween(s.turn.cwd, a, b)) if (!block.commits.includes(c)) block.commits.push(c);
    if (i === segs.length - 1) { block.turns++; block.responses = (block.responses || 0) + (responded ? 1 : 0); block.subagents += s.subagents; s.subagents = 0; }
    saveBlock(block);
  });
  s.blockId = block?.id;
}

/**
 * `exact` = the turn ends at `now`: the agent answered (stop) or it was split there (manual start/stop).
 * Otherwise (Esc, crash) the last recorded activity is the end. `answered` = the agent finished a response.
 */
function closeTurn(s, now, exact, cfg, answered = false) {
  if (!s.turn) return;
  const times = activity(s, s.turn.start, exact ? now : now - 1500);
  const end = exact ? now : (times.at(-1) ?? s.turn.lastStop ?? s.turn.start);
  // An entry with no agent response at all is dropped at sync, with no trace in Clockify.
  const responded = answered || !!s.turn.lastStop || times.some((t) => t - s.turn.prompted > 1000);
  // Still "waiting" means the request was denied or cancelled: the wait ended at the next sign of activity.
  if (s.waitSince) { s.waits.push([s.waitSince, times.find((t) => t > s.waitSince) ?? Math.max(s.waitSince, end)]); clearWait(s); }
  const segs = segments(s.turn.start, Math.max(end, s.turn.lastStop ?? 0), times, s.waits, cfg.maxSilentMinutes * MIN, cfg.countWaits ? cfg.idleMinutes * MIN : 0);
  if (segs.length) addSegments(s, segs, cfg, responded);
  s.turn = null; s.waits = [];
}
const clearWait = (s) => { s.waitSince = null; fs.rmSync(waitFile(s.id), { force: true }); };

export function handle(kind, e, now = Date.now()) {
  if (!e.session) return;
  const cfg = loadConfig();
  return locked(() => {
    const s = load(e.session);
    if (e.activity) s.activity = e.activity;
    if (e.title && e.title !== s.title) { s.title = e.title; if (!s.name) retitle(s.id, s.title); }
    s.seen = now;

    if (s.isNew && e.cwd) {
      // autoStart is decided once, when the session is created: on only in a repo that already has a project.
      delete s.isNew;
      s.auto = tracking({}, repoInfo(e.cwd), cfg, []).on;
      if (kind === 'start' && !e.resumed) s.created = now;
    }
    if (kind === 'start') {
      s.cwd = e.cwd; s.ended = false;
    } else if (kind === 'prompt') {
      closeTurn(s, now, false, cfg);
      s.cwd = e.cwd; s.ended = false;
      // The first entry starts when the session was created, unless the person took longer than idleMinutes to ask.
      const fromCreation = !s.prompted && s.created && cfg.countWaits && now - s.created <= cfg.idleMinutes * MIN;
      // Started by hand while idle: the entry runs from that press, unless the person took longer than idleMinutes to ask.
      const fromStart = s.startedAt && now - s.startedAt <= cfg.idleMinutes * MIN;
      s.turn = { start: fromCreation ? s.created : fromStart ? s.startedAt : now, prompted: now, cwd: e.cwd, repo: repoInfo(e.cwd) };
      delete s.startedAt;
      s.prompted = true;
    } else if (kind === 'wait') {
      if (s.turn && !s.waitSince) {
        s.waitSince = now;
        fs.mkdirSync(path.dirname(waitFile(s.id)), { recursive: true });
        fs.writeFileSync(waitFile(s.id), '');
      }
    } else if (kind === 'resume') {
      if (!s.waitSince) return s;
      s.waits.push([s.waitSince, Math.max(s.waitSince, now - (e.ranMs || 0))]);
      clearWait(s);
    } else if (kind === 'subagent') {
      s.subagents++;
    } else if (kind === 'stop' && s.turn) {
      s.turn.repo.branch = repoInfo(e.cwd || s.turn.cwd).branch || s.turn.repo.branch;
      // Helper agents still running: leave the turn open, their activity decides where it ends.
      if (e.background) s.turn.lastStop = now;
      else closeTurn(s, now, true, cfg, true);
    } else if (kind === 'end') {
      closeTurn(s, now, false, cfg);
      const b = s.blockId && recent().find((x) => x.id === s.blockId);
      // endOnSessionClose off: the entry stays open, so reopening the session soon continues it.
      if (cfg.endOnSessionClose) { if (b?.status === 'open') patchBlock(b, { status: 'pending' }); s.blockId = null; }
      s.ended = true;
    }
    save(s);
    return s;
  });
}

/**
 * Start (true), stop (false) or back to autoStart (null) by hand, from now on: time already recorded keeps its state.
 * A running turn is split at `now`, and the current entry ends there, so the next one starts fresh.
 */
export function setTracking(id, on, now = Date.now()) {
  const cfg = loadConfig();
  return locked(() => {
    const s = load(id);
    if (s.isNew) throw new Error(`Unknown session ${id}.`);
    const repo = s.turn?.repo || repoInfo(s.cwd || process.cwd());
    const prev = s.track;
    const set = (v) => { if (typeof v === 'boolean') s.track = v; else delete s.track; };
    const wasOn = tracking(s, repo, cfg).on;
    set(on);
    // Start pressed while the timer stands (stopped, or idle between turns): it runs from now, as the button shows.
    delete s.startedAt;
    if (on === true && !s.turn) s.startedAt = now;
    if (tracking(s, repo, cfg).on !== wasOn) {
      if (s.turn) {
        const { cwd, prompted } = s.turn;
        set(prev); closeTurn(s, now, true, cfg); set(on); // the part up to now keeps its old state
        s.turn = { start: now, prompted, cwd, repo };
      }
      const b = s.blockId && recent().find((x) => x.id === s.blockId);
      if (b?.status === 'open') patchBlock(b, { status: 'pending' });
      s.blockId = null;
    }
    save(s);
    return s;
  });
}

/**
 * Cancels the recording in progress: the current entry and the turn's time so far are dropped, never sent to Clockify,
 * and the session stops (Start begins a new entry). Earlier, finished entries are kept.
 */
export function cancelRecording(id, now = Date.now()) {
  return locked(() => {
    const s = load(id);
    if (s.isNew) throw new Error(`Unknown session ${id}.`);
    if (s.turn) { if (s.waitSince) clearWait(s); s.waits = []; s.subagents = 0; s.turn = { ...s.turn, start: now }; }
    const b = s.blockId && recent().find((x) => x.id === s.blockId);
    if (b?.status === 'open') patchBlock(b, { status: 'skipped', reason: 'cancelled' });
    s.blockId = null;
    s.track = false;
    delete s.startedAt;
    save(s);
    return s;
  });
}

/** Closes blocks nobody is adding to, and turns whose session died without saying goodbye. */
export function sweep(now = Date.now()) {
  const cfg = loadConfig();
  locked(() => {
    for (const s of loadSessions()) {
      let last = s.seen || 0;
      if (s.turn) {
        last = Math.max(last, activity(s, s.turn.start, now).at(-1) ?? 0);
        if (now - last > 3 * cfg.maxSilentMinutes * MIN) { closeTurn(s, now, false, cfg); save(s); }
      }
      if (!s.turn && now - last > 45 * 24 * 60 * MIN) fs.rmSync(sessionFile(s.id), { force: true });
    }
    const busy = new Set(loadSessions().filter((s) => s.turn).map((s) => s.blockId));
    for (const b of recent()) {
      if (b.status === 'open' && !busy.has(b.id) && now - b.end > cfg.idleMinutes * MIN) patchBlock(b, { status: 'pending' });
    }
  });
}
