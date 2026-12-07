// The API key lives in the macOS Keychain, so hooks, the MCP server and the hourly job share it
// and it never sits in a config file, a command line or a Claude transcript.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { at } from './store.mjs';

const SERVICE = 'clockify-agents';
const mac = process.platform === 'darwin';
export const looksLikeKey = (s) => /^[A-Za-z0-9+/=_.-]{20,200}$/.test(s);

export function getKey() {
  if (process.env.CLOCKIFY_API_KEY) return process.env.CLOCKIFY_API_KEY;
  try {
    if (!mac) return fs.readFileSync(at('api-key'), 'utf8').trim();
    return execFileSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', 'api-key', '-w'],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}

export function setKey(key) {
  if (!looksLikeKey(key)) throw new Error('That does not look like a Clockify API key.');
  if (!mac) return fs.writeFileSync(at('api-key'), key, { mode: 0o600 });
  // `security -i` reads the command from stdin, which keeps the key out of the process list.
  execFileSync('/usr/bin/security', ['-i'], { input: `add-generic-password -U -s ${SERVICE} -a api-key -w "${key}"\n`, stdio: ['pipe', 'ignore', 'pipe'] });
  if (getKey() !== key) throw new Error('Could not save the key to the Keychain. Run setup from a normal Terminal window, not over SSH.');
}

export function deleteKey() {
  try {
    if (!mac) fs.rmSync(at('api-key'), { force: true });
    else execFileSync('/usr/bin/security', ['delete-generic-password', '-s', SERVICE, '-a', 'api-key'], { stdio: 'ignore' });
  } catch {}
}
