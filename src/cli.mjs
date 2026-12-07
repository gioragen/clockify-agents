#!/usr/bin/env node
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { allBlocks, at, loadCache, loadConfig, log, updateCache } from './store.mjs';

const [cmd, arg] = process.argv.slice(2);

async function hook(kind) {
  // Hooks must never get in the way of Claude Code: any failure is logged and swallowed.
  try {
    if (!fs.existsSync(at('config.json'))) return;
    const { handle } = await import('./track.mjs');
    const e = JSON.parse(fs.readFileSync(0, 'utf8'));
    handle(kind, e);
    if (kind === 'SessionStart' && e.source !== 'compact') {
      const { repoInfo } = await import('./repo.mjs'); const { resolve } = await import('./match.mjs');
      const repo = repoInfo(e.cwd); const cache = loadCache(); const lines = [];
      if (cache.notices?.[repo.key]) lines.push(cache.notices[repo.key]);
      if (cache.reportNotice) lines.push(cache.reportNotice);
      const r = resolve(repo, null, loadConfig(), cache.projects || []);
      if (r.action === 'hold' && repo.git && allBlocks().some((b) => b.repoKey === repo.key && b.status === 'held')) {
        lines.push(`${repo.name} has time waiting for a project${r.suggestions.length ? ` (maybe ${r.suggestions.join(' or ')})` : ''}. Run /clockify:link to choose one.`);
      }
      if (lines.length) {
        updateCache((c) => { if (c.notices) delete c.notices[repo.key]; delete c.reportNotice; });
        process.stdout.write(JSON.stringify({ systemMessage: `Clockify: ${lines.join('\n')}` }));
      }
    }
    if (['SessionStart', 'Stop', 'SessionEnd'].includes(kind)) {
      spawn(process.execPath, [process.argv[1], 'tick'], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (e) { log(`hook ${kind}: ${e.message}`); }
}

try {
  if (cmd === 'hook') await hook(arg);
  else if (cmd === 'mcp') (await import('./mcp.mjs')).serve();
  else if (cmd === 'tick') { if (loadConfig().workspaceId) await (await import('./report.mjs')).tick(); }
  else if (cmd === 'sync') console.log(await (await import('./sync.mjs')).sync({ auto: false, retryRejected: true }));
  else if (cmd === 'report') { const { tools } = await import('./mcp.mjs'); console.log(await tools.monthly_report.run({ month: arg })); }
  else if (['setup', 'doctor', 'uninstall'].includes(cmd)) await (await import('./setup.mjs'))[cmd]();
  else console.log('Usage: sh scripts/run.sh setup | doctor | sync | report [YYYY-MM] | uninstall');
} catch (e) { console.error(e.message); process.exitCode = 1; }
