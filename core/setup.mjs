import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { client, REGIONS } from './api.mjs';
import { deleteKey, getKey, looksLikeKey, setKey } from './secret.mjs';
import { at, HOME, launcher, writeLauncher, loadCache, loadConfig, prevMonth, updateCache, updateConfig } from './store.mjs';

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

export function plist() {
  const x = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${x(launcher())}</string><string>tick</string></array>
  <key>StartCalendarInterval</key><dict><key>Minute</key><integer>7</integer></dict>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
`;
}

/**
 * Connects Clockify, schedules the hourly job and installs every platform adapter.
 * Already set up: re-runs without questions (use after moving the folder or updating). --reconfigure asks again.
 * Without a terminal (from an agent): --clipboard reads the key from the clipboard, so it never appears in a
 * transcript; --workspace <name|number> and --create-projects / --hold-projects answer the questions.
 */
export async function setup(platforms = [], { reconfigure = false, clipboard = false, workspace = null, createProjects = null } = {}) {
  if (mac && /^(Downloads|Desktop|Documents)(\/|$)/.test(path.relative(os.homedir(), ROOT))) {
    throw new Error(`macOS blocks background jobs from reading ${ROOT}. Move this folder somewhere like ~/repos/clockify-agents and run setup there.`);
  }
  let key = getKey(); let found;
  if (key) { try { found = await connect(key); } catch (e) { if (![401, 403].includes(e.status)) throw e; key = null; console.log('The saved API key no longer works.'); } }
  const ask = reconfigure || !found || !loadConfig().workspaceId;
  const tty = process.stdin.isTTY;
  if (!found && !tty && !(clipboard && mac)) throw new Error('No API key yet. Copy one from Clockify, then run setup with --clipboard (macOS), or run setup in a terminal.');
  const rl = ask && tty ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  const question = async (q, fallback) => (rl ? rl.question(q) : fallback);
  try {
    if (!found && clipboard && !tty) {
      key = run('pbpaste').stdout.trim();
      if (!looksLikeKey(key)) throw new Error('The clipboard does not hold a Clockify API key. Copy it again and re-run.');
      try { found = await connect(key); } catch (e) { if (![401, 403].includes(e.status)) throw e; throw new Error('Clockify did not accept the key on the clipboard. Copy it again and re-run.'); }
    }
    if (!found && mac) {
      console.log('\nOpening Clockify in your browser. On the Advanced tab: Manage API keys > Generate new, name it "Agents", then click Copy.');
      if (run('open', '-a', 'Google Chrome', KEY_PAGE).status !== 0) run('open', KEY_PAGE);
    }
    while (!found) {
      if (mac) { await rl.question('\nPress Enter once the key is on your clipboard. '); key = run('pbpaste').stdout.trim(); } else key = (await rl.question(`\nAPI key from ${KEY_PAGE}: `)).trim();
      if (!looksLikeKey(key)) { console.log('That is not an API key. Copy it again.'); continue; }
      try { found = await connect(key); } catch (e) { if (![401, 403].includes(e.status)) throw e; console.log('Clockify did not accept that key. Copy it again.'); }
    }
    fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
    if (getKey() !== key) { setKey(key); if (mac) spawnSync('pbcopy', { input: '' }); }
    console.log(`\nConnected as ${found.user.name || found.user.email}.${mac ? ' Key saved in your Keychain.' : ''}`);

    if (ask) {
      let ws = found.workspaces.find((w) => w.id === (found.user.activeWorkspace || found.user.defaultWorkspace)) || found.workspaces[0];
      if (workspace) {
        ws = found.workspaces[Number(workspace) - 1] || found.workspaces.find((w) => w.name.toLowerCase() === String(workspace).toLowerCase());
        if (!ws) throw new Error(`No workspace "${workspace}". You have: ${found.workspaces.map((w, i) => `${i + 1}. ${w.name}`).join(', ')}`);
      } else if (found.workspaces.length > 1 && !rl) {
        throw new Error(`Several workspaces: ${found.workspaces.map((w, i) => `${i + 1}. ${w.name}`).join(', ')}. Re-run with --workspace "<name>".`);
      } else if (found.workspaces.length > 1) {
        found.workspaces.forEach((w, i) => console.log(`  ${i + 1}. ${w.name}`));
        const n = Number(await question(`Workspace number [${found.workspaces.indexOf(ws) + 1}]: `, ''));
        ws = found.workspaces[n - 1] || ws;
      }
      const a = createProjects !== null ? (createProjects ? 'y' : 'n')
        : String(await question('\nWhen a repo matches no Clockify project, create one with the repo name? [y/N] ', 'n')).trim().toLowerCase();
      const changed = loadConfig().workspaceId && loadConfig().workspaceId !== ws.id;
      updateConfig((c) => {
        Object.assign(c, { apiBase: found.base, workspaceId: ws.id, userId: found.user.id, onNoMatch: a.startsWith('y') ? 'create' : 'hold' });
        if (changed) { c.links = {}; c.rules = []; delete c.defaultProjectId; } // project ids belong to one workspace
      });
      updateCache((c) => { if (changed) { c.projects = null; c.tagIds = {}; } c.lastReport ||= prevMonth(); });
    }
    const api = client(); await api.tagId(); const projects = await api.projects(0);
    console.log(`Using workspace "${(found.workspaces.find((w) => w.id === loadConfig().workspaceId) || {}).name || loadConfig().workspaceId}" with ${projects.length} active projects.`);
    fs.writeFileSync(at('node-path'), process.execPath);
    writeLauncher(ROOT);

    if (mac) {
      fs.mkdirSync(path.dirname(PLIST), { recursive: true }); fs.writeFileSync(PLIST, plist());
      run('launchctl', 'bootout', `gui/${process.getuid()}/${LABEL}`);
      const r = run('launchctl', 'bootstrap', `gui/${process.getuid()}`, PLIST);
      console.log(r.status === 0 ? 'Hourly sync and the monthly report are scheduled.' : `Could not schedule the background job: ${r.stderr.trim()}. Reports will still run when an agent session starts.`);
    }
    for (const p of platforms) { const r = p.install(ROOT); console.log(`${p.name}: ${r.message}`); }
  } finally { rl?.close(); }
}

export function doctor(platforms = []) {
  const cfg = loadConfig(); const c = loadCache();
  const row = (ok, text) => console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  row(Number(process.versions.node.split('.')[0]) >= 20, `Node ${process.versions.node}`);
  row(!!getKey(), 'API key readable');
  row(!!cfg.workspaceId, 'Workspace chosen');
  if (mac) row(run('launchctl', 'print', `gui/${process.getuid()}/${LABEL}`).status === 0, 'Background job loaded');
  for (const p of platforms) for (const [ok, text] of p.checks()) row(ok, text);
  row(!c.lastError, `Last sync ${c.lastSync ? new Date(c.lastSync).toLocaleString() : 'never'}${c.lastError ? `: ${c.lastError}` : ''}`);
}

export function uninstall(platforms = []) {
  if (mac) { run('launchctl', 'bootout', `gui/${process.getuid()}/${LABEL}`); fs.rmSync(PLIST, { force: true }); }
  for (const p of platforms) p.uninstall();
  deleteKey();
  console.log(`Removed the plugin, the background job and the saved key. Your local history stays in ${HOME}. Revoke the key in Clockify if you no longer need it.`);
}
