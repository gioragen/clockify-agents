#!/usr/bin/env node
// Entry point. Wires the platform adapters into the core and the MCP server.
import { loadConfig } from '../core/store.mjs';
import { platform, platforms } from '../platforms/index.mjs';

const [cmd, ...args] = process.argv.slice(2);
const USAGE = `Usage: sh cli/run.sh <command>
  setup [--reconfigure]   connect Clockify and install for every agent platform
        [--clipboard] [--workspace <name|n>]   (no terminal needed)
  doctor                  check the install
  sync                    send finished time now
  report [YYYY-MM]        build a monthly report (default: last month)
  mcp                     run the MCP server on stdio
  session <id> [action]   one session's state as JSON; actions: start | stop | cancel | auto | name <text> |
                          project <name|id|none> [--repo|--session] (the first pick for a repo links it)
  statusline              status line with the Clockify badge (reads the status line JSON on stdin)
  uninstall               remove the background job, plugins and saved key`;

try {
  if (cmd === 'hook') {
    // hook <platform> <event>; 1.0 hooks passed only the event.
    const [id, kind] = args.length > 1 ? args : ['claude-code', args[0]];
    await platform(id)?.runHook(kind);
  } else if (cmd === 'statusline') {
    // statusline [platform]: stdin = the platform's status line JSON. Must always print something fast.
    const fs = await import('node:fs');
    process.stdout.write(platform(args[0] || 'claude-code').statusLine(fs.readFileSync(0, 'utf8')));
  } else if (cmd === 'session') {
    // session <id> [start|stop|cancel|auto | name <text> | project <name|id|none> [--repo|--session]]  -> JSON, for UIs like the desktop band
    const [id, action, ...rest] = args;
    const { tools } = await import('../mcp/server.mjs'); const { sessionSummary, loadSession } = await import('../core/summary.mjs');
    if (['start', 'stop', 'on', 'off'].includes(action)) await tools.track.run({ session: id, enabled: ['start', 'on'].includes(action) });
    else if (action === 'auto') await tools.track.run({ session: id, reset: true });
    else if (action === 'cancel') await tools.track.run({ session: id, cancel: true });
    else if (action === 'name') await tools.track.run({ session: id, name: rest.join(' ') });
    else if (action === 'project') {
      // project <name|id>: an unlinked repo's first pick links it; once linked, a pick is this session's only.
      // Either way the session starts reporting from its start, unless it was stopped by hand.
      // project none: drop this session's own choice (back to the repo's project, or none). --repo / --session force the scope.
      const target = rest.filter((x) => !x.startsWith('--')).join(' ');
      const { loadConfig, locked, readJson, sessionFile, writeJson } = await import('../core/store.mjs');
      const { repoInfo } = await import('../core/repo.mjs');
      const dropOwn = () => locked(() => { const x = readJson(sessionFile(id)); delete x.override; writeJson(sessionFile(id), x); });
      // The band only offers a pick while the session has no project: a running session, or a repo with a project,
      // changes project only when asked in chat (the choose_project tool).
      const cur = loadSession(id);
      if (sessionSummary(cur, cur.cwd || process.cwd()).project) throw new Error('This session already has a project; change it in chat with /clockify:link.');
      if (target === 'none') dropOwn();
      else {
        const s = cur; const linked = loadConfig().links[repoInfo(s.cwd || process.cwd()).key];
        const scope = rest.includes('--repo') ? 'repo' : rest.includes('--session') ? 'session' : linked && !linked.ignore ? 'session' : 'repo';
        // A repo pick is what this session reports to as well: drop its own earlier choice, which would win over the link.
        if (scope === 'repo') dropOwn();
        await tools.choose_project.run({ session: id, scope, project: target });
      }
    } else if (action) throw new Error(`Unknown session action ${action}`);
    const s = loadSession(id); const { loadCache } = await import('../core/store.mjs');
    let projects = loadCache().projects;
    if (!projects) try { projects = await (await import('../core/api.mjs')).client().projects(); } catch { projects = []; }
    const { loadConfig: cfgNow } = await import('../core/store.mjs'); const { repoInfo: repoOf } = await import('../core/repo.mjs');
    const repoLink = cfgNow().links[repoOf(s.cwd || process.cwd()).key];
    console.log(JSON.stringify({ ...sessionSummary(s, s.cwd || process.cwd()), track: s.track ?? null, repoProject: repoLink && !repoLink.ignore ? repoLink.projectName : null, override: s.override?.projectName || null, projects: projects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name })) }));
  } else if (cmd === 'mcp') {
    const mcp = await import('../mcp/server.mjs'); mcp.usePlatforms(platforms); mcp.serve();
  } else if (cmd === 'tick') {
    if (loadConfig().workspaceId) await (await import('../core/report.mjs')).tick();
  } else if (cmd === 'sync') {
    console.log(await (await import('../core/sync.mjs')).sync({ auto: false, retryRejected: true }));
  } else if (cmd === 'report') {
    const { tools } = await import('../mcp/server.mjs'); console.log(await tools.monthly_report.run({ month: args[0] }));
  } else if (cmd === 'setup') {
    const flag = (n) => { const i = args.indexOf(n); return i < 0 ? null : args[i + 1]; };
    await (await import('../core/setup.mjs')).setup(platforms, {
      reconfigure: args.includes('--reconfigure'), clipboard: args.includes('--clipboard'), workspace: flag('--workspace'),
    });
  } else if (cmd === 'doctor' || cmd === 'uninstall') {
    await (await import('../core/setup.mjs'))[cmd](platforms);
  } else console.log(USAGE);
} catch (e) { console.error(e.message); process.exitCode = 1; }
