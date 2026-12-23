// What happens to one session's time, and why. Local only, cheap enough for a status line.
import { blockMonths, loadBlocks, loadConfig, readJson, sessionFile } from './store.mjs';
import { repoInfo } from './repo.mjs';
import { titleOf, tracking } from './track.mjs';

const MIN = 60_000;
export const hm = (ms) => `${Math.floor(ms / 3_600_000)}h ${String(Math.floor((ms % 3_600_000) / MIN)).padStart(2, '0')}m`;

export const loadSession = (id) => (id && readJson(sessionFile(id), null)) || { id };

/**
 * -> { on, why, action, project, suggestions, name, ms, live, running, recording }
 * recording = an entry is being recorded now (it can be cancelled).
 * ms includes the turn in progress, so the number moves while the agent works.
 */
export function sessionSummary(s, cwd, now = Date.now()) {
  const cfg = loadConfig();
  const repo = repoInfo(s.turn?.cwd || s.cwd || cwd);
  const t = tracking(s, repo, cfg);
  const blocks = blockMonths().slice(-2).flatMap(loadBlocks)
    .filter((b) => b.sessionId === s.id && !['ignored', 'skipped'].includes(b.status) && !b.off);
  let ms = blocks.reduce((n, b) => n + b.end - b.start, 0);
  // live = the entry grows with the clock right now; ms is its length at `now`.
  // Between turns that is provisional: it counts until idleMinutes, and an idle stop ends the entry at its last work.
  let live = false;
  const idle = cfg.idleMinutes * MIN;
  const open = blocks.find((b) => b.id === s.blockId && b.status === 'open');
  if (t.on && s.turn) {
    const joins = open && s.turn.start - open.end <= idle;
    ms += Math.max(0, now - (joins ? open.end : s.turn.start)); live = true;
  } else if (t.on && open && now - open.end <= idle) {
    ms += now - open.end; live = true;
  } else if (t.on && !s.prompted && s.created && cfg.countWaits && now - s.created <= idle) {
    ms += now - s.created; live = true; // started at creation, waiting for the first message
  } else if (t.on && s.startedAt && now - s.startedAt <= idle) {
    ms += now - s.startedAt; live = true; // started by hand, waiting for the next message
  }
  return {
    on: t.on, why: t.why, action: t.r.action, repo: repo.name,
    project: t.r.project?.name || null, via: t.r.via || null, suggestions: t.r.suggestions || [],
    name: s.name || titleOf(s) || null, ms, live, running: !!s.turn,
    recording: t.on && (live || !!open),
  };
}
