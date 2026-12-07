// Picks a Clockify project for a repo.
const GENERIC = new Set(['app', 'apps', 'web', 'website', 'site', 'mobile', 'frontend', 'backend', 'front', 'back', 'end', 'api', 'client',
  'server', 'dev', 'ios', 'android', 'monorepo', 'repo', 'the', 'project', 'main', 'prod', 'staging']);

const tokens = (s) => String(s || '').normalize('NFKD').replace(/\p{M}/gu, '')
  .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const core = (t) => t.filter((x) => !GENERIC.has(x));

export function score(repo, project) {
  const r = tokens(repo.name); const p = tokens(project.name);
  if (!p.length) return 0;
  if (r.join('') === p.join('')) return 1;
  const rc = core(r); const pc = core(p);
  if (rc.length && rc.join('') === pc.join('')) return 0.9;
  if (!rc.length) { // "acme/web": the owner is the only meaningful part
    const owner = tokens(repo.key.split('/').slice(-2, -1)[0]);
    return owner.length && [p.join(''), tokens(project.clientName).join('')].includes(owner.join('')) ? 0.8 : 0;
  }
  const shared = rc.filter((x) => pc.includes(x)).length;
  if (shared && (shared === rc.length || shared === pc.length)) return shared >= 2 ? 0.8 : 0.6;
  if (rc.join('') === tokens(project.clientName).join('')) return 0.75;
  return 0;
}

const globMatch = (pattern, text) =>
  new RegExp(`^${pattern.toLowerCase().split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(text.toLowerCase());

/** -> { action: 'use'|'ignore'|'create'|'hold', project?, via?, suggestions? } */
export function resolve(repo, override, cfg, projects) {
  const use = (x, via) => (x.ignore ? { action: 'ignore', via } : { action: 'use', project: { id: x.projectId, name: x.projectName }, billable: x.billable, via });
  if (override) return use(override, 'session');
  if (cfg.links[repo.key]) return use(cfg.links[repo.key], 'link');
  const rule = cfg.rules.find((r) => globMatch(r.match, repo.key) || globMatch(r.match, repo.name));
  if (rule) return use(rule, 'rule');

  const ranked = projects.filter((p) => !p.archived).map((p) => ({ p, s: score(repo, p) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  const [best, next] = ranked;
  if (cfg.autoLink !== false && best?.s >= 0.75 && !(next && best.s - next.s < 0.05)) return { action: 'use', project: { id: best.p.id, name: best.p.name }, via: 'auto' };
  const suggestions = ranked.slice(0, 4).map((x) => x.p.name);
  // Similar names exist, so guessing or creating a near-duplicate would be wrong: ask.
  if (suggestions.length) return { action: 'hold', suggestions };
  if (cfg.onNoMatch === 'default' && cfg.defaultProjectId) {
    const d = projects.find((p) => p.id === cfg.defaultProjectId);
    if (d) return { action: 'use', project: { id: d.id, name: d.name }, via: 'default' };
  }
  if (cfg.onNoMatch === 'create' && repo.git && repo.name.length >= 2) return { action: 'create' };
  return { action: 'hold', suggestions };
}

export function findProject(projects, q) {
  const exact = projects.filter((p) => p.id === q || p.name.toLowerCase() === q.toLowerCase());
  if (exact.length === 1) return exact[0];
  const norm = tokens(q).join('');
  const loose = exact.length ? exact : projects.filter((p) => norm && tokens(p.name).join('').includes(norm));
  if (loose.length === 1) return loose[0];
  const label = (p) => `${p.name}${p.clientName ? ` (${p.clientName})` : ''} [${p.id}]`;
  throw new Error(loose.length ? `"${q}" matches several projects: ${loose.map(label).join(', ')}. Use the id.` : `No active Clockify project called "${q}".`);
}
