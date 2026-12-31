import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { AuthService } from '../src/modules/auth/application/auth.service.js';
import { TokenService } from '../src/modules/auth/application/token.service.js';
import type { PasswordHasher } from '../src/modules/auth/domain/ports.js';
import { PgRefreshTokensRepository } from '../src/modules/auth/persistence/pg-refresh-tokens.repository.js';
import { PgUsersRepository } from '../src/modules/auth/persistence/pg-users.repository.js';
import { FeedsService } from '../src/modules/feeds/application/feeds.service.js';
import { RulesService } from '../src/modules/feeds/application/rules.service.js';
import { ImportRowsCache, RunQueue } from '../src/modules/feeds/application/run-queue.js';
import { inlineRunner } from '../src/modules/feeds/engine/runner.js';
import type { FeedSpec, Rule } from '../src/modules/feeds/engine/types.js';
import { PgFeedsRepository } from '../src/modules/feeds/persistence/pg-feeds.repository.js';
import { freshTestDatabase } from './test-db.js';

/** Fast stand-in for argon2 in tests. */
const plainHasher: PasswordHasher = { hash: async (p) => `plain:${p}`, verify: async (h, p) => h === `plain:${p}` };
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwtCfg = { privateKeyPath: '', issuer: 'test-issuer', audience: 'test-aud', accessTtlS: 900 };
const LENORA = 'data/feeds/feed_lenora_gs_uk';
const csv = readFileSync(`${LENORA}/products.csv`);
const spec = JSON.parse(readFileSync(`${LENORA}/spec.json`, 'utf8')) as FeedSpec;
const lenoraRules: Rule[] = spec.rules.map((r, i) => ({ ...r, id: `r${i + 1}` }));

let app: FastifyInstance;
let pool: pg.Pool;
let queue: RunQueue;

beforeAll(async () => {
  pool = await freshTestDatabase();
  const tokens = new TokenService(privateKey, jwtCfg);
  const auth = new AuthService(new PgUsersRepository(pool), new PgRefreshTokensRepository(pool), plainHasher, tokens, {
    refresh: { rememberDays: 30, sessionHours: 12 },
    login: { maxFailures: 3, lockMinutes: 15 },
  });
  const repo = new PgFeedsRepository(pool);
  const cache = new ImportRowsCache(repo);
  queue = new RunQueue(repo, inlineRunner, cache, { info: () => undefined, error: () => undefined });
  const feeds = new FeedsService(repo, queue, cache);
  app = await buildApp({ auth, tokens, feeds, rules: new RulesService(repo, feeds, queue, inlineRunner, cache), logLevel: 'silent' });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

type Headers = Record<string, string>;
const bearer = (t?: string): Headers => (t ? { authorization: `Bearer ${t}` } : {});
const post = (url: string, payload?: object, t?: string) => app.inject({ method: 'POST', url, payload: payload ?? {}, headers: bearer(t) });
const put = (url: string, payload: object, t?: string) => app.inject({ method: 'PUT', url, payload, headers: bearer(t) });
const get = (url: string, t?: string) => app.inject({ method: 'GET', url, headers: bearer(t) });
const signup = async (email: string, company = 'Acme') =>
  (await post('/auth/signup', { name: 'Test User', email, company, password: 'Secret123' })).json() as { user: { id: string }; session: { accessToken: string; refreshToken: string } };

describe('auth', () => {
  let session: { accessToken: string; refreshToken: string };

  it('signs up, normalising the email, and returns a session', async () => {
    const res = await post('/auth/signup', { name: 'Ada Lovelace', email: 'Ada@Example.com ', company: 'Lenora Diamonds', password: 'Secret123' });
    expect(res.statusCode).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json().user).toMatchObject({ name: 'Ada Lovelace', email: 'ada@example.com', company: 'Lenora Diamonds' });
    session = res.json().session;
  });

  it('issues RS256 tokens with the claims the gateway checks', () => {
    expect(decodeProtectedHeader(session.accessToken).alg).toBe('RS256');
    const claims = decodeJwt(session.accessToken);
    expect(claims).toMatchObject({ iss: 'test-issuer', aud: 'test-aud', scope: 'portal feeds:read' });
    expect(claims.exp! - claims.iat!).toBe(900);
  });

  it('rejects a duplicate email, weak passwords and unknown fields', async () => {
    expect((await post('/auth/signup', { name: 'A', email: 'ada@example.com', company: 'X', password: 'Secret123' })).statusCode).toBe(409);
    const weak = await post('/auth/signup', { name: 'A', email: 'b@example.com', company: 'X', password: 'short' });
    expect(weak.statusCode).toBe(422);
    expect((await post('/auth/signup', { name: 'A', email: 'c@example.com', company: 'X', password: 'Secret123', extra: 1 })).statusCode).toBe(400);
  });

  it('logs in with the right password only, with one generic message', async () => {
    expect((await post('/auth/login', { email: 'ADA@example.com', password: 'Secret123', remember: true })).statusCode).toBe(200);
    const wrong = await post('/auth/login', { email: 'ada@example.com', password: 'nope' });
    const unknown = await post('/auth/login', { email: 'who@example.com', password: 'nope' });
    expect([wrong.statusCode, unknown.statusCode]).toEqual([401, 401]);
    expect(wrong.json().message).toBe(unknown.json().message);
  });

  it('returns the user from /auth/me with a valid token only', async () => {
    expect((await get('/auth/me', session.accessToken)).json().user.email).toBe('ada@example.com');
    expect((await get('/auth/me')).statusCode).toBe(401);
    const foreign = new TokenService(generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey, jwtCfg);
    expect((await get('/auth/me', await foreign.issueAccessToken('x'))).statusCode).toBe(401);
  });

  it('rotates refresh tokens and revokes the family when an old one is replayed', async () => {
    const first = await post('/auth/refresh', { refreshToken: session.refreshToken });
    expect(first.statusCode).toBe(200);
    const rotated = first.json().session;
    await pool.query("UPDATE refresh_tokens SET used_at = now() - interval '1 minute' WHERE used_at IS NOT NULL");
    expect((await post('/auth/refresh', { refreshToken: session.refreshToken })).statusCode).toBe(401);
    expect((await post('/auth/refresh', { refreshToken: rotated.refreshToken })).statusCode).toBe(401);
  });

  it('logout revokes the session; repeated failures lock the account', async () => {
    const login = (await post('/auth/login', { email: 'ada@example.com', password: 'Secret123' })).json();
    expect((await post('/auth/logout', { refreshToken: login.session.refreshToken })).statusCode).toBe(204);
    expect((await post('/auth/refresh', { refreshToken: login.session.refreshToken })).statusCode).toBe(401);
    await signup('lock@example.com');
    for (let i = 0; i < 3; i++) await post('/auth/login', { email: 'lock@example.com', password: 'bad' });
    expect((await post('/auth/login', { email: 'lock@example.com', password: 'Secret123' })).statusCode).toBe(429);
  });
});

describe('workspaces, feeds, rules and export', () => {
  let owner: string;
  let workspaceId: string;
  let feedId: string;

  it('lists and creates workspaces', async () => {
    const s = await signup('owner@example.com', 'Lenora Diamonds');
    owner = s.session.accessToken;
    const list = (await get('/workspaces', owner)).json();
    expect(list).toEqual([expect.objectContaining({ name: 'Lenora Diamonds', role: 'client_admin' })]);
    workspaceId = list[0].id;
    expect((await post('/workspaces', { name: 'Second Shop' }, owner)).statusCode).toBe(201);
    expect((await get('/workspaces', owner)).json()).toHaveLength(2);
  });

  it('creates a feed and imports a CSV, which queues a background run', async () => {
    const created = await post(`/workspaces/${workspaceId}/feeds`, { name: 'Google Shopping · UK', channel: 'google_shopping', country: 'gb' }, owner);
    expect(created.statusCode).toBe(201);
    feedId = created.json().id;
    expect(created.json()).toMatchObject({ country: 'GB', source: null, canEdit: true });
    expect((await get(`/feeds/${feedId}/audit`, owner)).json().code).toBe('NO_RUN');

    const upload = await app.inject({ method: 'PUT', url: `/feeds/${feedId}/source?filename=lenora.csv`, payload: csv, headers: { ...bearer(owner), 'content-type': 'text/csv' } });
    expect(upload.statusCode).toBe(201);
    expect(upload.json().source).toMatchObject({ rowCount: 1794, filename: 'lenora.csv' });
    expect(upload.json().source.columns).toContain('item_group_id');
    expect(upload.json().sample).toHaveLength(10);
    expect(upload.json().run.status).toBe('queued');
    await queue.drained();
    const runs = (await get(`/feeds/${feedId}/runs`, owner)).json();
    expect(runs[0]).toMatchObject({ status: 'done', trigger: 'import', ruleVersion: null });
    expect((await get(`/runs/${runs[0].id}`, owner)).json().counts.rows).toBe(1794);
    const audit = (await get(`/feeds/${feedId}/audit`, owner)).json();
    expect(audit.rules_applied).toEqual([]);
    expect(audit.before_rules.totals.products).toBe(1794);
    expect(audit.source_file).toMatchObject({ filename: 'lenora.csv', rows: 1794 });
    expect(audit.newer_run).toBeNull();
    expect(runs[0].counts).toMatchObject({ rows: 1794, errors: audit.after_rules.totals.with_errors, warnings: audit.after_rules.totals.warnings_only });
  });

  it('rejects a CSV without an id column', async () => {
    const bad = await app.inject({ method: 'PUT', url: `/feeds/${feedId}/source`, payload: 'title,price\nRing,10 GBP\n', headers: { ...bearer(owner), 'content-type': 'text/csv' } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().message).toContain('"id"');
  });

  it('reads a semicolon, Windows-1252 file with Excel quirks and reports what to check', async () => {
    const other = (await post(`/workspaces/${workspaceId}/feeds`, { name: 'Messy', channel: 'google_shopping', country: 'GB' }, owner)).json().id;
    const text = 'g:ID;Title;Price;;\r\n1;Bague \u00e9l\u00e9gante;\u00a35;;\r\n2;Ring;1,50;;;extra\r\n';
    const bytes = Buffer.from(text, 'latin1');
    const res = await app.inject({ method: 'PUT', url: `/feeds/${other}/source?filename=messy.csv`, payload: bytes, headers: { ...bearer(owner), 'content-type': 'text/csv' } });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.source.columns).toEqual(['id', 'title', 'price']);
    expect(body.sample[0]).toEqual({ id: '1', title: 'Bague \u00e9l\u00e9gante', price: '\u00a35' });
    expect(body.file).toMatchObject({ encoding: 'windows-1252', delimiter: ';' });
    const warnings = body.file.warnings.join(' | ');
    expect(warnings).toMatch(/1 row had more values/);
    expect(warnings).toMatch(/Windows/);
    expect(warnings).toMatch(/No column for .*description/);
    await queue.drained();
  });

  it('matches a client file\'s own column names, audits with them, and lets the mapping be changed', async () => {
    const fid = (await post(`/workspaces/${workspaceId}/feeds`, { name: 'Client names', channel: 'google_shopping', country: 'GB' }, owner)).json().id;
    const text = 'SKU,Product Name,Long Description,Product URL,Main Image,RRP,Stock Status,Manufacturer,Notes\n'
      + 'A1,Gold ring,A ring,https://s.example/a1,https://s.example/a1.jpg,10 GBP,in stock,Acme,x\n'
      + 'A2,Silver ring,A ring,https://s.example/a2,https://s.example/a2.jpg,12 GBP,in stock,Acme,y\n';
    const up = await app.inject({ method: 'PUT', url: `/feeds/${fid}/source?filename=client.csv`, payload: text, headers: { ...bearer(owner), 'content-type': 'text/csv' } });
    expect(up.statusCode).toBe(201);
    const body = up.json();
    expect(body.mapping.map).toEqual({ sku: 'id', product_name: 'title', long_description: 'description', product_url: 'link', main_image: 'image_link', rrp: 'price', stock_status: 'availability', manufacturer: 'brand' });
    expect(body.mapping.missingRequired).toEqual([]);
    expect(body.source.columns).toEqual(['id', 'title', 'description', 'link', 'image_link', 'price', 'availability', 'brand', 'notes']);
    expect(body.source.fileColumns[0]).toBe('sku');
    expect(body.file.warnings.join(' ')).toMatch(/^No column for google_product_category, product_type\./);
    await queue.drained();
    const audit = (await get(`/feeds/${fid}/audit`, owner)).json();
    expect(audit.after_rules.totals.with_errors).toBe(0);
    expect((await get(`/feeds/${fid}/products/A1`, owner)).json().before.title).toBe('Gold ring');

    const view = (await get(`/feeds/${fid}/mapping`, owner)).json();
    expect(view.columns.find((c: { name: string }) => c.name === 'rrp')).toMatchObject({ field: 'price', suggested: 'price', samples: ['10 GBP', '12 GBP'], filled: 2 });
    expect(view.columns.find((c: { name: string }) => c.name === 'notes').field).toBeNull();

    const put = (map: object) => app.inject({ method: 'PUT', url: `/feeds/${fid}/mapping`, payload: { map }, headers: bearer(owner) });
    expect((await put({ ...body.mapping.map, notes: 'title' })).json().message).toMatch(/both mapped to title/);
    expect((await put({ product_name: 'title' })).json().message).toMatch(/product id/);
    const saved = await put({ ...body.mapping.map, product_name: '', notes: 'title' });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().run.status).toBe('queued');
    await queue.drained();
    expect((await get(`/feeds/${fid}/products/A1`, owner)).json().after.title).toBe('x');

    // The next upload keeps the saved mapping.
    const again = await app.inject({ method: 'PUT', url: `/feeds/${fid}/source`, payload: text, headers: { ...bearer(owner), 'content-type': 'text/csv' } });
    expect(again.json().mapping.map.notes).toBe('title');
    expect(again.json().mapping.added).toEqual([]);
    await queue.drained();
  });

  it('validates draft rules', async () => {
    const res = await put(`/feeds/${feedId}/rules/draft`, { rules: [{ name: '', order: 1, condition: { field: 'title', op: 'nope' }, actions: [] }], lookups: {} }, owner);
    expect(res.statusCode).toBe(422);
    expect(res.json().details.map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(['/rules/0/name', '/rules/0/condition/op', '/rules/0/actions']));
  });

  it('suggests rules from the audit and drops the ones the draft already covers', async () => {
    const none = await post(`/feeds/${feedId}/rules/suggestions`, { rules: [], lookups: {} }, owner);
    expect(none.statusCode).toBe(200);
    const raw = none.json() as { suggestions: { title: string; fixes: number; rule: object }[]; unsolved: unknown[] };
    expect(raw.suggestions.length).toBeGreaterThan(0);
    expect(raw.suggestions.every((x) => x.fixes > 0)).toBe(true);
    const withRules = (await post(`/feeds/${feedId}/rules/suggestions`, { rules: lenoraRules, lookups: spec.lookups }, owner)).json();
    expect(withRules.suggestions.length).toBeLessThan(raw.suggestions.length);
    expect((await post(`/feeds/${feedId}/rules/suggestions`, { rules: [{ name: 'x' }], lookups: {} }, owner)).statusCode).toBe(422);
  });

  it('previews a draft with per-rule counts, samples and idempotency warnings', async () => {
    const preview = await post(`/feeds/${feedId}/rules/preview`, { rules: lenoraRules, lookups: spec.lookups, focusRuleId: 'r10', lookupId: 'SHRG0153_W' }, owner);
    expect(preview.statusCode).toBe(200);
    const body = preview.json();
    expect(body.rules.map((r: { rows_changed: number }) => r.rows_changed)).toEqual([1609, 3, 185, 248, 250, 1049, 166, 2, 3, 302, 183, 153, 1609, 1609, 1794]);
    expect(body.focus).toMatchObject({ ruleId: 'r10', rowsChanged: 302 });
    expect(body.focus.lookup.changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'link', after: expect.stringMatching(/\?mtl=GL_9K_W$/) })]));

    // Rule 6 without "title has no metal word": adds the metal again on every run.
    const unsafe = lenoraRules.map((r) => (r.id === 'r7' ? { ...r, condition: { field: 'metal_label', op: 'is_not_empty' as const } } : r));
    const warn = (await post(`/feeds/${feedId}/rules/preview`, { rules: unsafe, lookups: spec.lookups, focusRuleId: 'r7' }, owner)).json();
    expect(warn.focus.warnings.join(' ')).toMatch(/Running twice/);
  });

  it('publishes numbered versions, runs them, and restores old ones into the draft', async () => {
    expect((await put(`/feeds/${feedId}/rules/draft`, { rules: lenoraRules, lookups: spec.lookups }, owner)).json().hasUnpublishedChanges).toBe(true);
    const pub = await post(`/feeds/${feedId}/rules/publish`, { note: 'First rules' }, owner);
    expect(pub.statusCode).toBe(201);
    expect(pub.json().version).toMatchObject({ version: 1, note: 'First rules', ruleCount: 15 });
    expect((await post(`/feeds/${feedId}/rules/publish`, {}, owner)).statusCode).toBe(409);
    await queue.drained();

    const audit = (await get(`/feeds/${feedId}/audit`, owner)).json();
    expect(audit.rule_version).toBe(1);
    expect(audit.rules_applied[0]).toMatchObject({ name: 'Metal label', rows_changed: 1609 });
    const h = (await get(`/feeds/${feedId}/products/sersolrd0002h`, owner)).json();
    expect(h.before.id).toBe('h');
    expect(h.after.gender).toBe('female');

    await put(`/feeds/${feedId}/rules/draft`, { rules: lenoraRules.slice(0, 3), lookups: spec.lookups }, owner);
    expect((await post(`/feeds/${feedId}/rules/publish`, { note: 'Trimmed' }, owner)).json().version.version).toBe(2);
    await queue.drained();
    expect((await get(`/feeds/${feedId}/rules/versions`, owner)).json().map((v: { version: number }) => v.version)).toEqual([2, 1]);
    const restored = (await post(`/feeds/${feedId}/rules/versions/1/restore`, {}, owner)).json();
    expect(restored.draft.rules).toHaveLength(15);
    expect(restored.published.version).toBe(2);
    expect(restored.hasUnpublishedChanges).toBe(true);
    const discarded = (await post(`/feeds/${feedId}/rules/draft/discard`, {}, owner)).json();
    expect(discarded.draft.rules).toHaveLength(3);
  });

  it('exports Google XML, privately and through the secret URL', async () => {
    const xml = await get(`/feeds/${feedId}/export.xml`, owner);
    expect(xml.statusCode).toBe(200);
    expect(xml.headers['content-type']).toContain('application/xml');
    expect(xml.body).toContain('xmlns:g="http://base.google.com/ns/1.0"');
    expect(xml.body).toContain('<g:id>SHETR0012_W</g:id>');
    expect(xml.body).not.toContain('unpaid_clicks');
    const { exportPath } = (await get(`/feeds/${feedId}`, owner)).json();
    const pub = await get(exportPath);
    expect(pub.statusCode).toBe(200);
    expect(pub.body).toBe(xml.body);
    expect((await get(`/public/feeds/${'0'.repeat(64)}`)).statusCode).toBe(404);
  });

  it('lets viewers read but not change, and hides feeds from non-members', async () => {
    const viewer = await signup('viewer@example.com', 'Viewer Co');
    await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'viewer')", [workspaceId, viewer.user.id]);
    const v = viewer.session.accessToken;
    expect((await get(`/feeds/${feedId}/audit`, v)).statusCode).toBe(200);
    expect((await get(`/feeds/${feedId}`, v)).json()).toMatchObject({ canEdit: false, exportPath: null });
    expect((await put(`/feeds/${feedId}/rules/draft`, { rules: [], lookups: {} }, v)).statusCode).toBe(403);
    expect((await post(`/workspaces/${workspaceId}/feeds`, { name: 'X', channel: 'custom', country: 'GB' }, v)).statusCode).toBe(403);

    const stranger = (await signup('stranger@example.com', 'Other')).session.accessToken;
    expect((await get(`/feeds/${feedId}/audit`, stranger)).statusCode).toBe(404);
    expect((await get(`/workspaces/${workspaceId}/feeds`, stranger)).statusCode).toBe(404);
    expect((await get(`/feeds/${feedId}/audit`)).statusCode).toBe(401);
  });
});
