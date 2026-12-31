// Registers this service and its public routes in the API gateway's route registry.
// Idempotent: creates what is missing, updates what differs. Needs GATEWAY_URL and
// GATEWAY_ADMIN_API_KEY (the plain key whose SHA-256 is the gateway's ADMIN_API_KEY_SHA256).
import { readEnvironment } from '../src/config/env.js';

const env = readEnvironment();
const gateway = (env['GATEWAY_URL'] ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const key = env['GATEWAY_ADMIN_API_KEY'];
const serviceUrl = env['PORTAL_BACKEND_URL'] ?? `http://127.0.0.1:${env['PORT'] ?? '4000'}`;
if (!key) throw new Error('Set GATEWAY_ADMIN_API_KEY');

type Param = { name: string; location: 'path' | 'query'; dataType: 'string' | 'integer'; required: boolean };
const pathParam = (name: string, dataType: Param['dataType'] = 'string'): Param => ({ name, location: 'path', dataType, required: true });
const queryParam = (name: string): Param => ({ name, location: 'query', dataType: 'string', required: false });

interface RouteSpec {
  name: string; method: 'GET' | 'POST' | 'PUT'; path: string;
  authMode: 'jwt' | 'none'; requiredScopes: string[]; params: Param[];
}

const ROUTES: RouteSpec[] = [
  { name: 'auth-signup', method: 'POST', path: '/auth/signup', authMode: 'none', requiredScopes: [], params: [] },
  { name: 'auth-login', method: 'POST', path: '/auth/login', authMode: 'none', requiredScopes: [], params: [] },
  { name: 'auth-refresh', method: 'POST', path: '/auth/refresh', authMode: 'none', requiredScopes: [], params: [] },
  { name: 'auth-logout', method: 'POST', path: '/auth/logout', authMode: 'none', requiredScopes: [], params: [] },
  { name: 'auth-me', method: 'GET', path: '/auth/me', authMode: 'jwt', requiredScopes: [], params: [] },
  { name: 'feed-audit', method: 'GET', path: '/feeds/{feedId}/audit', authMode: 'jwt', requiredScopes: ['feeds:read'], params: [pathParam('feedId')] },
  { name: 'feed-products', method: 'GET', path: '/feeds/{feedId}/products', authMode: 'jwt', requiredScopes: ['feeds:read'], params: [pathParam('feedId')] },
  {
    name: 'feed-product', method: 'GET', path: '/feeds/{feedId}/products/{productId}', authMode: 'jwt',
    requiredScopes: ['feeds:read'], params: [pathParam('feedId'), pathParam('productId')],
  },
  // Phase 3: workspaces, feeds, uploads, runs, rules, export.
  feed('workspaces-list', 'GET', '/workspaces'),
  feed('workspaces-create', 'POST', '/workspaces'),
  feed('workspace-feeds-list', 'GET', '/workspaces/{workspaceId}/feeds', [pathParam('workspaceId')]),
  feed('workspace-feeds-create', 'POST', '/workspaces/{workspaceId}/feeds', [pathParam('workspaceId')]),
  feed('feed-get', 'GET', '/feeds/{feedId}', [pathParam('feedId')]),
  feed('feed-source-upload', 'PUT', '/feeds/{feedId}/source', [pathParam('feedId'), queryParam('filename')]),
  feed('feed-runs-list', 'GET', '/feeds/{feedId}/runs', [pathParam('feedId')]),
  feed('feed-runs-start', 'POST', '/feeds/{feedId}/runs', [pathParam('feedId')]),
  feed('run-get', 'GET', '/runs/{runId}', [pathParam('runId')]),
  feed('rules-get', 'GET', '/feeds/{feedId}/rules', [pathParam('feedId')]),
  feed('rules-draft-save', 'PUT', '/feeds/{feedId}/rules/draft', [pathParam('feedId')]),
  feed('rules-draft-discard', 'POST', '/feeds/{feedId}/rules/draft/discard', [pathParam('feedId')]),
  feed('feed-mapping-get', 'GET', '/feeds/{feedId}/mapping', [pathParam('feedId')]),
  feed('feed-mapping-save', 'PUT', '/feeds/{feedId}/mapping', [pathParam('feedId')]),
  feed('rules-preview', 'POST', '/feeds/{feedId}/rules/preview', [pathParam('feedId')]),
  feed('rules-suggestions', 'POST', '/feeds/{feedId}/rules/suggestions', [pathParam('feedId')]),
  feed('rules-publish', 'POST', '/feeds/{feedId}/rules/publish', [pathParam('feedId')]),
  feed('rules-versions', 'GET', '/feeds/{feedId}/rules/versions', [pathParam('feedId')]),
  feed('rules-restore', 'POST', '/feeds/{feedId}/rules/versions/{version}/restore', [pathParam('feedId'), pathParam('version', 'integer')]),
  feed('feed-export-xml', 'GET', '/feeds/{feedId}/export.xml', [pathParam('feedId')]),
  // Secret-URL feed for channels' scheduled fetch: the token is the credential.
  { name: 'public-feed-xml', method: 'GET', path: '/public/feeds/{token}', authMode: 'none', requiredScopes: [], params: [pathParam('token')] },
];

function feed(name: string, method: RouteSpec['method'], path: string, params: Param[] = []): RouteSpec {
  return { name, method, path, authMode: 'jwt', requiredScopes: ['feeds:read'], params };
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${gateway}${path}`, {
    method,
    headers: { 'x-admin-api-key': key!, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function listAll<T>(path: string): Promise<T[]> {
  const items: T[] = [];
  let after: string | null = null;
  do {
    const page: { items: T[]; nextCursor: string | null } = await call('GET', `${path}${path.includes('?') ? '&' : '?'}limit=100${after ? `&after=${after}` : ''}`);
    items.push(...page.items);
    after = page.nextCursor;
  } while (after);
  return items;
}

interface Service { id: string; name: string; baseUrl: string; status: string }
interface Route extends RouteSpec { id: string; serviceId: string; status: string; upstreamPath: string | null }

const services = await listAll<Service>('/admin/v1/services');
let service = services.find((s) => s.name === 'portal-backend');
const serviceBody = { name: 'portal-backend', baseUrl: serviceUrl, status: 'active' };
if (!service) {
  service = await call<Service>('POST', '/admin/v1/services', serviceBody);
  console.log(`created service portal-backend -> ${serviceUrl}`);
} else if (service.baseUrl !== serviceUrl || service.status !== 'active') {
  service = await call<Service>('PUT', `/admin/v1/services/${service.id}`, serviceBody);
  console.log(`updated service portal-backend -> ${serviceUrl}`);
}

const existing = await listAll<Route>(`/admin/v1/routes?serviceId=${service.id}`);
for (const r of ROUTES) {
  const body = { ...r, serviceId: service.id, upstreamPath: null, status: 'active' };
  const found = existing.find((e) => e.method === r.method && e.path === r.path);
  if (!found) {
    await call('POST', '/admin/v1/routes', body);
    console.log(`created ${r.method} ${r.path}`);
  } else {
    await call('PUT', `/admin/v1/routes/${found.id}`, body);
    console.log(`updated ${r.method} ${r.path}`);
  }
}
console.log('gateway routes are registered');
