import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { client, REGIONS } from './api.mjs';
import { deleteKey, getKey, looksLikeKey, setKey } from './secret.mjs';
import { at, HOME, loadCache, loadConfig, prevMonth, updateCache, updateConfig } from './store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LABEL = 'dev.gyoza.clockify-agents';
const PLIST = path.join(os.homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const mac = process.platform === 'darwin';
const KEY_PAGE = 'https://app.clockify.me/user/preferences#advanced';
const run = (cmd, ...args) => spawnSync(cmd, args, { encoding: 'utf8' });

async function connect(key) {
  let last;
  for (const base of REGIONS) {
    try { const api = client({ key, base }); return { base, user: await api.user(), workspaces: await api.workspaces() }; }
    catch (e) { last = e; if (![401, 403].includes(e.status)) throw e; }
  }
  throw last;
}

export function plist(root = ROOT) {
  const x = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${x(path.join(root, 'scripts/run.sh'))}</string><string>tick</string></array>
  <key>StartCalendarInterval</key><dict><key>Minute</key><integer>7</integer></dict>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
`;
}

export async function setup() {
  if (mac && /^(Downloads|Desktop|Documents)(\/|$)/.test(path.relative(os.homedir(), ROOT))) {
    throw new Error(`macOS blocks background jobs from reading ${ROOT}. Move this folder somewhere like ~/repos/clockify-agents and run setup there.`);
  }
  if (!process.stdin.isTTY) throw new Error('Run setup in a terminal window: it asks a few questions.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    let key = getKey(); let found;
    if (key) { try { found = await connect(key); } catch (e) { if (![401, 403].includes(e.status)) throw e; key = null; console.log('The saved API key no longer works.'); } }
    if (!key && mac) {
      console.log('\nOpening Clockify in Chrome. On the Advanced tab: Manage API keys > Generate new, name it "Claude Code", then click Copy.');
      if (run('open', '-a', 'Google Chrome', KEY_PAGE).status !== 0) run('open', KEY_PAGE);
    }
    while (!found) {
      if (mac) { await rl.question('\nPress Enter once the key is on your clipboard. '); key = run('pbpaste').stdout.trim(); } else key = (await rl.question(`\nAPI key from ${KEY_PAGE}: `)).trim();
      if (!looksLikeKey(key)) { console.log('That is not an API key. Copy it again.'); continue; }
      try { found = await connect(key); } catch (e) { if (![401, 403].includes(e.status)) throw e; console.log('Clockify did not accept that key. Copy it again.'); }
    }
    fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
    if (getKey() !== key) { setKey(key); if (mac) spawnSync('pbcopy', { input: '' }); }
    console.log(`\nConnected as ${found.user.name || found.user.email}.${mac ? ' Key saved in your Keychain, clipboard cleared.' : ''}`);

    let ws = found.workspaces.find((w) => w.id === (found.user.activeWorkspace || found.user.defaultWorkspace)) || found.workspaces[0];
    if (found.workspaces.length > 1) {
      found.workspaces.forEach((w, i) => console.log(`  ${i + 1}. ${w.name}`));
      const n = Number(await rl.question(`Workspace number [${found.workspaces.indexOf(ws) + 1}]: `));
      ws = found.workspaces[n - 1] || ws;
    }
    const a = (await rl.question('\nWhen a repo matches no Clockify project, create one with the repo name? [Y/n] ')).trim().toLowerCase();
    const changed = loadConfig().workspaceId && loadConfig().workspaceId !== ws.id;
    updateConfig((c) => {
      Object.assign(c, { apiBase: found.base, workspaceId: ws.id, userId: found.user.id, onNoMatch: a.startsWith('n') ? 'hold' : 'create' });
      if (changed) { c.links = {}; c.rules = []; delete c.defaultProjectId; } // project ids belong to one workspace
    });
    updateCache((c) => { if (changed) { c.projects = null; c.tagIds = {}; } c.lastReport ||= prevMonth(); });
    const api = client(); await api.tagId(); const projects = await api.projects(0);
    console.log(`Using workspace "${ws.name}" with ${projects.length} active projects.`);
    fs.writeFileSync(at('node-path'), process.execPath);

    if (mac) {
      fs.mkdirSync(path.dirname(PLIST), { recursive: true }); fs.writeFileSync(PLIST, plist());
      run('launchctl', 'bootout', `gui/${process.getuid()}/${LABEL}`);
      const r = run('launchctl', 'bootstrap', `gui/${process.getuid()}`, PLIST);
      console.log(r.status === 0 ? 'Hourly sync and the monthly report are scheduled.' : `Could not schedule the background job: ${r.stderr.trim()}. Reports will still run when you open Claude Code.`);
    }
    const add = run('claude', 'plugin', 'marketplace', 'add', ROOT);
    const inst = add.error ? add : run('claude', 'plugin', 'install', 'clockify@gyoza');
    console.log(inst.status === 0 ? '\nDone. Restart Claude Code sessions that are already open.'
      : `\nAlmost done. The plugin could not be added automatically, so run:\n  claude plugin marketplace add "${ROOT}"\n  claude plugin install clockify@gyoza\n${(inst.stderr || '').trim()}`);
  } finally { rl.close(); }
}

export function doctor() {
  const cfg = loadConfig(); const c = loadCache();
  const row = (ok, text) => console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  row(Number(process.versions.node.split('.')[0]) >= 20, `Node ${process.versions.node}`);
  row(!!getKey(), 'API key readable');
  row(!!cfg.workspaceId, 'Workspace chosen');
  if (mac) row(run('launchctl', 'print', `gui/${process.getuid()}/${LABEL}`).status === 0, 'Background job loaded');
  row((run('claude', 'plugin', 'list').stdout || '').includes('clockify@gyoza'), 'Claude Code plugin installed');
  row(!c.lastError, `Last sync ${c.lastSync ? new Date(c.lastSync).toLocaleString() : 'never'}${c.lastError ? `: ${c.lastError}` : ''}`);
}

export function uninstall() {
  if (mac) { run('launchctl', 'bootout', `gui/${process.getuid()}/${LABEL}`); fs.rmSync(PLIST, { force: true }); }
  run('claude', 'plugin', 'uninstall', 'clockify@gyoza'); run('claude', 'plugin', 'marketplace', 'remove', 'gyoza');
  deleteKey();
  console.log(`Removed the plugin, the background job and the saved key. Your local history stays in ${HOME}. Revoke the key in Clockify if you no longer need it.`);
}
