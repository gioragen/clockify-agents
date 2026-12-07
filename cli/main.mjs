#!/usr/bin/env node
// Entry point. Wires the platform adapters into the core and the MCP server.
import { loadConfig } from '../core/store.mjs';
import { platform, platforms } from '../platforms/index.mjs';

const [cmd, ...args] = process.argv.slice(2);
const USAGE = `Usage: sh cli/run.sh <command>
  setup [--reconfigure]   connect Clockify and install for every agent platform
        [--clipboard] [--workspace <name|n>] [--create-projects|--hold-projects]   (no terminal needed)
  doctor                  check the install
  sync                    send finished time now
  report [YYYY-MM]        build a monthly report (default: last month)
  mcp                     run the MCP server on stdio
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
      createProjects: args.includes('--create-projects') ? true : args.includes('--hold-projects') ? false : null,
    });
  } else if (cmd === 'doctor' || cmd === 'uninstall') {
    await (await import('../core/setup.mjs'))[cmd](platforms);
  } else console.log(USAGE);
} catch (e) { console.error(e.message); process.exitCode = 1; }
