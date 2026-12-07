// Monthly report. Clockify is the source of truth, so edits made in its web app are included.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { client } from './api.mjs';
import { allBlocks, loadBlocks, loadCache, loadConfig, log, monthRange, prevMonth, updateCache } from './store.mjs';
import { sync, waiting } from './sync.mjs';

const H = 3_600_000;
export const hm = (ms) => { const m = Math.round(ms / 60_000); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const pad = (n) => String(n).padStart(2, '0');
const day = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** Elapsed time with parallel agents counted once. */
export function union(list) {
  let total = 0; let end = -Infinity;
  for (const { start, end: e } of [...list].sort((a, b) => a.start - b.start)) {
    if (e > end) { total += e - Math.max(start, end); end = e; }
  }
  return total;
}

export async function buildReport(month, { auto = false } = {}) {
  const [from, to] = monthRange(month);
  const api = client({ auto });
  const local = new Map(loadBlocks(month).filter((b) => b.entryId).map((b) => [b.entryId, b]));
  const rows = (await api.entries(from, to, { tagId: await api.tagId() })).filter((e) => e.timeInterval.end).map((e) => ({
    id: e.id, start: Date.parse(e.timeInterval.start), end: Date.parse(e.timeInterval.end), description: e.description || '',
    project: e.project?.name || 'No project', client: e.project?.clientName || '', billable: !!e.billable, subagents: local.get(e.id)?.subagents || 0,
  })).filter((r) => r.start >= from && r.start < to).sort((a, b) => a.start - b.start);

  const groups = new Map();
  for (const r of rows) { const k = `${r.client}\0${r.project}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const sum = (l) => l.reduce((n, r) => n + r.end - r.start, 0);
  const stats = (l) => ({ agent: sum(l), elapsed: union(l), billable: sum(l.filter((r) => r.billable)), entries: l.length, subagents: l.reduce((n, r) => n + r.subagents, 0) });
  const missing = loadBlocks(month).filter((b) => !b.off && (b.status === 'held' || waiting(b) || b.status === 'open'));
  return {
    month, rows, total: stats(rows),
    projects: [...groups.values()].map((l) => ({ name: l[0].project, client: l[0].client, ...stats(l) })).sort((a, b) => b.agent - a.agent),
    missing: { count: missing.length, ms: sum(missing), repos: [...new Set(missing.map((b) => b.repoName))] },
  };
}

const title = (m) => new Date(monthRange(m)[0]).toLocaleString('en-GB', { month: 'long', year: 'numeric' });
const missingText = (r) => r.missing.count && `${hm(r.missing.ms)} in ${r.missing.repos.join(', ')} is not in Clockify yet and is not counted here.`;

export function markdown(r) {
  const cell = (s) => String(s).replace(/\|/g, '\\|');
  return [
    `# Agent work, ${title(r.month)}`, '',
    `Agent time ${hm(r.total.agent)}. Elapsed time ${hm(r.total.elapsed)} (parallel agents counted once). ${r.total.entries} entries.`, '',
    '| Project | Agent time | Elapsed | Billable | Entries |', '| --- | ---: | ---: | ---: | ---: |',
    ...r.projects.map((p) => `| ${cell(p.client ? `${p.client} / ${p.name}` : p.name)} | ${hm(p.agent)} | ${hm(p.elapsed)} | ${hm(p.billable)} | ${p.entries} |`),
    ...(r.missing.count ? ['', missingText(r)] : []),
  ].join('\n');
}

export function csv(r) {
  const q = (v) => { let s = String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [['Date', 'Start', 'End', 'Hours', 'Client', 'Project', 'Description', 'Billable', 'Subagent runs'],
    ...r.rows.map((x) => [day(x.start), clock(x.start), clock(x.end), ((x.end - x.start) / H).toFixed(2), x.client, x.project, x.description, x.billable ? 'Yes' : 'No', x.subagents])];
  return `\uFEFF${lines.map((l) => l.map(q).join(',')).join('\r\n')}\r\n`;
}

export function html(r) {
  const e = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const max = Math.max(1, ...r.projects.map((p) => p.agent));
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Agent work, ${title(r.month)}</title>
<style>
:root{color-scheme:light dark;--fg:#1c2024;--mut:#646b73;--line:#dfe2e6;--bg:#fff;--bar:#2f7fb8}
@media(prefers-color-scheme:dark){:root{--fg:#e8eaed;--mut:#9aa1a9;--line:#33383e;--bg:#16181b;--bar:#5ba6db}}
@media print{:root{--fg:#000;--mut:#555;--line:#ccc;--bg:#fff;--bar:#2f7fb8}tr{break-inside:avoid}}
body{font:15px/1.5 -apple-system,system-ui,sans-serif;color:var(--fg);background:var(--bg);max-width:920px;margin:48px auto;padding:0 20px}
h1{font-size:28px;margin:0 0 20px}h2{font-size:18px;margin:40px 0 8px}
.k{display:flex;flex-wrap:wrap;gap:16px 48px}.k b{display:block;font-size:26px;font-weight:600}.k span,.n{color:var(--mut);font-size:13px}
.w{overflow-x:auto}table{width:100%;border-collapse:collapse}th{text-align:start;font-size:13px;color:var(--mut);font-weight:500}
th,td{padding:8px 12px 8px 0;border-bottom:1px solid var(--line);vertical-align:top}.r{text-align:end;font-variant-numeric:tabular-nums;white-space:nowrap}
.b{height:4px;background:var(--bar);border-radius:2px;margin-top:6px}.d{white-space:nowrap;font-variant-numeric:tabular-nums}
</style>
<h1>Agent work, ${title(r.month)}</h1>
<div class="k"><div><b>${hm(r.total.agent)}</b><span>Agent time</span></div><div><b>${hm(r.total.elapsed)}</b><span>Elapsed, parallel agents counted once</span></div><div><b>${hm(r.total.billable)}</b><span>Marked billable</span></div></div>
${r.missing.count ? `<p class="n">${e(missingText(r))}</p>` : ''}
<h2>By project</h2><div class="w"><table><tr><th>Project<th class="r">Agent time<th class="r">Elapsed<th class="r">Billable<th class="r">Entries</tr>
${r.projects.map((p) => `<tr><td><span dir="auto">${e(p.name)}</span>${p.client ? ` <span class="n" dir="auto">${e(p.client)}</span>` : ''}<div class="b" style="width:${(p.agent / max * 100).toFixed(1)}%"></div><td class="r">${hm(p.agent)}<td class="r">${hm(p.elapsed)}<td class="r">${hm(p.billable)}<td class="r">${p.entries}</tr>`).join('\n')}</table></div>
<h2>Entries</h2><div class="w"><table><tr><th>Date<th>Time<th>Project<th>Work<th class="r">Duration</tr>
${r.rows.map((x) => `<tr><td class="d">${day(x.start)}<td class="d">${clock(x.start)}–${clock(x.end)}<td dir="auto">${e(x.project)}<td dir="auto">${e(x.description)}<td class="r">${hm(x.end - x.start)}</tr>`).join('\n')}</table></div></html>`;
}

export function saveReport(r) {
  const dir = loadConfig().reportDir.replace(/^~(?=\/|$)/, os.homedir());
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `agent-work-${r.month}`);
  fs.writeFileSync(`${base}.html`, html(r)); fs.writeFileSync(`${base}.csv`, csv(r));
  return [`${base}.html`, `${base}.csv`];
}

/** Writes last month's report once, from reportHour on the 1st, or the first chance after that. */
export async function monthlyReportIfDue(now = Date.now()) {
  const cfg = loadConfig(); const month = prevMonth(now); const d = new Date(now);
  const done = loadCache().lastReport || '';
  if (!cfg.workspaceId || done >= month || (d.getDate() === 1 && d.getHours() < cfg.reportHour)) return null;
  // Give unsent time up to three days to reach Clockify before reporting without it.
  const unsent = allBlocks().some((b) => !b.off && b.start < monthRange(month)[1] && (b.status === 'open' || b.status === 'pending' || b.status === 'sending'));
  if (unsent && d.getDate() <= 3) return null;
  const r = await buildReport(month, { auto: true });
  const files = r.rows.length || r.missing.count ? saveReport(r) : [];
  updateCache((c) => { c.lastReport = month; if (files.length) c.reportNotice = `Your ${title(month)} agent report is ready: ${files[0]}`; });
  if (files.length && cfg.notify && process.platform === 'darwin') {
    execFile('/usr/bin/osascript', ['-e', `display notification "${hm(r.total.agent)} of agent time. Saved in ${path.basename(path.dirname(files[0])).replace(/["\\]/g, '')}." with title "${title(month)} agent report is ready"`], () => {});
  }
  return files;
}

export async function tick() {
  const res = await sync();
  try { res.report = await monthlyReportIfDue(); } catch (e) { log(`report: ${e.message}`); res.error ||= e.message; }
  return res;
}
