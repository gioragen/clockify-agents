// Clockify REST client with an hourly request budget (the Free plan allows 30 an hour per workspace).
import { loadCache, loadConfig, updateCache, updateConfig } from './store.mjs';
import { getKey } from './secret.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const REGIONS = ['https://api.clockify.me/api/v1', 'https://euc1.clockify.me/api/v1', 'https://use2.clockify.me/api/v1',
  'https://euw2.clockify.me/api/v1', 'https://apse2.clockify.me/api/v1'];

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function checkBase(base) {
  const u = new URL(base);
  const ok = (u.protocol === 'https:' && u.hostname.endsWith('.clockify.me')) || (process.env.CLOCKIFY_AGENTS_TEST && u.hostname === '127.0.0.1');
  if (!ok) throw new Error(`Refusing to send the API key to ${u.host}`);
}

/** auto = background work: stays inside the budget. Manual calls always try. */
export function client({ auto = false, key = getKey(), base = loadConfig().apiBase } = {}) {
  checkBase(base);
  if (!key) throw new ApiError(401, 'No Clockify API key available. Run setup, or unlock the login Keychain if this is an SSH session.');

  async function call(method, path, body) {
    const now = Date.now();
    const allowed = updateCache((c) => {
      c.requests = (c.requests || []).filter((t) => now - t < HOUR);
      if (auto && (c.backoffUntil > now || c.requests.length >= loadConfig().autoRequestsPerHour)) return false;
      c.requests.push(now);
      return true;
    });
    if (!allowed) throw new ApiError(429, 'Hourly Clockify request budget used up; the rest syncs later.');
    let res;
    try {
      res = await fetch(base + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { 'X-Api-Key': key, ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
      });
    } catch (e) { throw new ApiError(0, `Clockify unreachable: ${e.cause?.code || e.message}`); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok) {
      if (res.status === 429) updateCache((c) => { c.backoffUntil = Date.now() + (Number(res.headers.get('retry-after')) * 1000 || HOUR / 4); });
      throw new ApiError(res.status, res.status === 429 ? 'Clockify rate limit reached (Free plan: 30 requests an hour).' : `Clockify ${res.status}: ${data?.message || text.slice(0, 200)}`);
    }
    return { data, last: res.headers.get('last-page') };
  }

  const get = async (p) => (await call('GET', p)).data;
  async function pages(path, size = 200) {
    const out = [];
    for (let page = 1; page <= 50; page++) {
      const { data, last } = await call('GET', `${path}${path.includes('?') ? '&' : '?'}page=${page}&page-size=${size}`);
      out.push(...data);
      if (last ? last === 'true' : data.length < size) break;
    }
    return out;
  }
  const ws = () => `/workspaces/${loadConfig().workspaceId}`;

  const api = {
    user: () => get('/user'),
    workspaces: () => get('/workspaces'),
    async projects(maxAge = DAY) {
      const c = loadCache();
      if (c.projects && Date.now() - c.projectsAt < maxAge) return c.projects;
      const list = (await pages(`${ws()}/projects?archived=false`)).map((p) => ({ id: p.id, name: p.name, clientName: p.clientName || '', archived: !!p.archived }));
      updateCache((x) => { x.projects = list; x.projectsAt = Date.now(); });
      return list;
    },
    async createProject(name) {
      const { data: p } = await call('POST', `${ws()}/projects`, { name, billable: false, isPublic: false });
      const project = { id: p.id, name: p.name, clientName: p.clientName || '', archived: false };
      updateCache((c) => { (c.projects ||= []).push(project); });
      return project;
    },
    async tagId() {
      const { tag } = loadConfig();
      const known = loadCache().tagIds?.[tag];
      if (known) return known;
      const found = (await get(`${ws()}/tags?name=${encodeURIComponent(tag)}&page-size=200`)).find((t) => t.name === tag);
      const id = (found || (await call('POST', `${ws()}/tags`, { name: tag })).data).id;
      updateCache((c) => { (c.tagIds ||= {})[tag] = id; });
      return id;
    },
    entries(from, to, { tagId, projectId } = {}) {
      const q = new URLSearchParams({ start: iso(from), end: iso(to), hydrated: 'true' });
      if (tagId) q.set('tags', tagId);
      if (projectId) q.set('project', projectId);
      return pages(`${ws()}/user/${loadConfig().userId}/time-entries?${q}`);
    },
    entry: (id) => get(`${ws()}/time-entries/${encodeURIComponent(id)}`),
    create: async (body) => (await call('POST', `${ws()}/time-entries`, body)).data,
    remove: (id) => call('DELETE', `${ws()}/time-entries/${encodeURIComponent(id)}`),
    /** PUT replaces the whole entry, so everything not being changed is sent back as it was. */
    async update(old, patch) {
      const projectId = patch.projectId ?? old.projectId ?? old.project?.id;
      const oldProject = old.projectId ?? old.project?.id;
      const body = {
        start: patch.start ?? old.timeInterval.start, end: patch.end ?? old.timeInterval.end ?? undefined,
        description: patch.description ?? old.description ?? '', billable: patch.billable ?? old.billable,
        projectId: projectId || undefined, taskId: projectId === oldProject ? old.taskId ?? old.task?.id ?? undefined : undefined,
        tagIds: old.tagIds ?? (old.tags || []).map((t) => t.id), type: old.type || 'REGULAR',
        customFields: (old.customFieldValues || []).map((f) => ({ customFieldId: f.customFieldId, sourceType: f.sourceType, value: f.value })),
      };
      return (await call('PUT', `${ws()}/time-entries/${encodeURIComponent(old.id)}`, body)).data;
    },
  };
  return api;
}

export const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
export const link = (key, value) => updateConfig((c) => { c.links[key] = value; });
