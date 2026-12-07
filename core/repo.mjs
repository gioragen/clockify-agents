// Repo identity. Every worktree of a repo (Conductor, Tamago, git worktree) resolves to the same key.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const git = (cwd, ...args) => {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; }
};

export function normalizeRemote(url) {
  if (!url) return '';
  const m = url.trim().match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+(?=\/))?[:/](.+?)(?:\.git)?\/?$/i);
  return m && !url.startsWith('/') && !url.startsWith('.') && !/^file:/i.test(url) ? `${m[1]}/${m[2]}`.toLowerCase() : '';
}

export function repoInfo(cwd) {
  const common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!common) return { key: cwd, name: path.basename(cwd) || cwd, git: false, branch: '' };
  const root = path.basename(common) === '.git' ? path.dirname(common) : common.replace(/\.git$/, '');
  const key = normalizeRemote(git(cwd, 'config', '--get', 'remote.origin.url')) || root;
  return { key, name: path.basename(key), git: true, branch: git(cwd, 'symbolic-ref', '--short', '-q', 'HEAD') };
}

/** Subjects of commits you (or an agent using your git identity) authored in the window. */
export function commitsBetween(cwd, start, end) {
  const email = git(cwd, 'config', 'user.email');
  const out = git(cwd, 'log', 'HEAD', '--no-merges', '-n', '50', '--format=%at%x09%ae%x09%s');
  return out.split('\n').map((l) => l.split('\t'))
    .filter(([t, ae]) => t && (!email || ae === email) && t * 1000 >= start - 1000 && t * 1000 <= end + 1000)
    .map(([, , ...s]) => s.join('\t')).reverse();
}
