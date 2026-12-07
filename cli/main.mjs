#!/usr/bin/env node
// Entry point. Wires the platform adapters into the core and the MCP server.
import { loadConfig } from '../core/store.mjs';
import { platform, platforms } from '../platforms/index.mjs';

const [cmd, ...args] = process.argv.slice(2);
const USAGE = `Usage: sh cli/run.sh <command>
  setup [--reconfigure]   connect Clockify and install for every agent platform
  doctor                  check the install
  sync                    send finished time now
  report [YYYY-MM]        build a monthly report (default: last month)
  mcp                     run the MCP server on stdio
  uninstall               remove the background job, plugins and saved key`;

try {
  if (cmd === 'hook') {
    // hook <platform> <event>; 1.0 hooks passed only the event.
    const [id, kind] = args.length > 1 ? args : ['claude-code', args[0]];
    await platform(id)?.runHook(kind);
  } else if (cmd === 'mcp') {
    const mcp = await import('../mcp/server.mjs'); mcp.usePlatforms(platforms); mcp.serve();
  } else if (cmd === 'tick') {
    if (loadConfig().workspaceId) await (await import('../core/report.mjs')).tick();
  } else if (cmd === 'sync') {
    console.log(await (await import('../core/sync.mjs')).sync({ auto: false, retryRejected: true }));
  } else if (cmd === 'report') {
    const { tools } = await import('../mcp/server.mjs'); console.log(await tools.monthly_report.run({ month: args[0] }));
  } else if (cmd === 'setup') {
    await (await import('../core/setup.mjs')).setup(platforms, { reconfigure: args.includes('--reconfigure') });
  } else if (cmd === 'doctor' || cmd === 'uninstall') {
    await (await import('../core/setup.mjs'))[cmd](platforms);
  } else console.log(USAGE);
} catch (e) { console.error(e.message); process.exitCode = 1; }
