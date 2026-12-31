import { randomBytes } from 'node:crypto';
import { AppError } from '../../../common/errors.js';
import { parseUpload, UploadProblem, type ParsedUpload } from '../engine/upload.js';
import { DEFAULT_GOOGLE_CHECKS } from '../engine/defaults.js';
import {
  GOOGLE_FIELDS, idColumnOf, mappedColumns, mergeMapping, missingRequired, suggestMapping, validateMapping, type ColumnMap,
} from '../engine/mapping.js';
import { norm } from '../engine/text.js';
import { get } from '../engine/text.js';
import type { Row } from '../engine/types.js';
import { toGoogleXml } from '../engine/xml.js';
import { canEdit, type FeedRecord, type FeedsRepository, type ImportRecord, type Role, type RunRecord } from './ports.js';
import type { ImportRowsCache, RunQueue } from './run-queue.js';

/** Fields the portal shows for each product (portal ProductModel). */
export const PRODUCT_FIELDS = [
  'id', 'title', 'price', 'sale_price', 'availability', 'brand', 'gender', 'age_group', 'color', 'material',
  'product_type', 'google_product_category', 'item_group_id', 'link', 'image_link',
] as const;
export type ProductFields = Record<(typeof PRODUCT_FIELDS)[number], string>;
export interface ProductView { id: string; before: ProductFields; after: ProductFields }

export const CHANNELS = ['google_shopping', 'meta_catalog', 'custom'] as const;
const MAX_ROWS = 100_000;
const MAX_COLUMNS = 300;

const pick = (row: Row): ProductFields => Object.fromEntries(PRODUCT_FIELDS.map((f) => [f, get(row, f)])) as ProductFields;

export const runView = (r: RunRecord) => ({
  id: r.id, status: r.status, trigger: r.trigger, ruleVersion: r.ruleVersion, createdAt: r.createdAt,
  startedAt: r.startedAt, finishedAt: r.finishedAt, error: r.error, counts: r.counts,
});
/** columns: as the rules and checks see them (after the column mapping); fileColumns: as in the file. */
const importView = (i: ImportRecord, map: ColumnMap = {}) => ({
  id: i.id, filename: i.filename, columns: mappedColumns(i.columns, map), fileColumns: i.columns, rowCount: i.rowCount, sizeBytes: i.sizeBytes, createdAt: i.createdAt,
});

export class FeedsService {
  private readonly products = new Map<string, Promise<{ list: ProductView[]; byId: Map<string, ProductView> }>>();

  constructor(
    private readonly repo: FeedsRepository,
    private readonly queue: RunQueue,
    private readonly rowsCache: ImportRowsCache,
  ) {}

  // ---- access ----

  async access(feedId: string, userId: string, edit = false): Promise<{ feed: FeedRecord; role: Role }> {
    const a = await this.repo.access(feedId, userId);
    if (!a) throw AppError.notFound('Feed');
    if (edit && !canEdit(a.role)) throw new AppError(403, 'FORBIDDEN', 'You can view this feed but not change it.');
    return a;
  }

  private async workspaceRole(workspaceId: string, userId: string, edit = false): Promise<Role> {
    const role = await this.repo.workspaceRole(workspaceId, userId);
    if (!role) throw AppError.notFound('Workspace');
    if (edit && !canEdit(role)) throw new AppError(403, 'FORBIDDEN', 'You can view this workspace but not change it.');
    return role;
  }

  // ---- workspaces ----

  listWorkspaces(userId: string) {
    return this.repo.listWorkspaces(userId);
  }

  createWorkspace(userId: string, name: string) {
    return this.repo.createWorkspace(userId, name.trim());
  }

  // ---- feeds ----

  async listFeeds(workspaceId: string, userId: string) {
    const role = await this.workspaceRole(workspaceId, userId);
    const feeds = await this.repo.listFeeds(workspaceId);
    return Promise.all(feeds.map((f) => this.summary(f, role)));
  }

  async createFeed(workspaceId: string, userId: string, input: { name: string; channel: string; country: string }) {
    const role = await this.workspaceRole(workspaceId, userId, true);
    const feed = await this.repo.createFeed({
      id: `feed_${randomBytes(6).toString('hex')}`,
      workspaceId,
      name: input.name.trim(),
      channel: input.channel,
      country: input.country.toUpperCase(),
      checks: DEFAULT_GOOGLE_CHECKS,
      createdBy: userId,
    });
    return this.summary(feed, role);
  }

  async getFeed(feedId: string, userId: string) {
    const { feed, role } = await this.access(feedId, userId);
    return this.summary(feed, role);
  }

  private async summary(f: FeedRecord, role: Role) {
    const [imp, runs, version] = await Promise.all([this.repo.latestImport(f.id), this.repo.listRuns(f.id, 1), this.repo.latestVersion(f.id)]);
    return {
      id: f.id, workspaceId: f.workspaceId, name: f.name, channel: f.channel, country: f.country, createdAt: f.createdAt,
      role, canEdit: canEdit(role),
      source: imp ? importView(imp, f.columnMap) : null,
      lastRun: runs[0] ? runView(runs[0]) : null,
      publishedVersion: version?.version ?? null,
      // Secret URL for Merchant Center; only editors see it.
      exportPath: canEdit(role) ? `/public/feeds/${f.exportToken}` : null,
    };
  }

  // ---- source (CSV upload) ----

  /**
   * Columns missing from the file that a check tests with a plain "is empty", so that check would flag every
   * product (unless a published rule fills the field). Other checks are left alone to avoid false alarms.
   */
  private async missingFieldWarnings(feed: FeedRecord, columns: string[]): Promise<string[]> {
    const version = await this.repo.latestVersion(feed.id);
    const produced = new Set(columns);
    for (const r of version?.rules ?? []) for (const a of r.actions) if ('target' in a && typeof a.target === 'string') produced.add(a.target);
    const missing = [...new Set(feed.checks.flatMap((c) => {
      const w = c.fail_when as { field?: unknown; op?: unknown };
      return typeof w.field === 'string' && w.op === 'is_empty' && !produced.has(w.field) ? [w.field] : [];
    }))];
    if (!missing.length) return [];
    return [`No column for ${missing.join(', ')}. Every product will be flagged for ${missing.length === 1 ? 'it' : 'these'} until the column is added or a rule fills it.`];
  }

  async importCsv(feedId: string, userId: string, bytes: Buffer, filename: string | null) {
    const { feed } = await this.access(feedId, userId, true);
    let parsed: ParsedUpload;
    try {
      parsed = parseUpload(bytes, { maxRows: MAX_ROWS, maxColumns: MAX_COLUMNS, idColumn: (cols) => idColumnOf(cols, mergeMapping(feed.columnMap, cols).map) });
    } catch (e) {
      if (e instanceof UploadProblem) throw AppError.unprocessable(e.message, e.problems.map((message) => ({ path: '/file', message })));
      throw e;
    }
    const { columns, rows } = parsed;
    // Match the file's own column names to Google fields: keep the saved mapping, add clear matches.
    const { map, added } = mergeMapping(feed.columnMap, columns, rows.slice(0, 50));
    if (JSON.stringify(map) !== JSON.stringify(feed.columnMap)) await this.repo.saveColumnMap(feed.id, map);
    parsed.warnings.push(...(await this.missingFieldWarnings(feed, mappedColumns(columns, map))));

    const imp = await this.repo.insertImport({ feedId: feed.id, filename: filename?.slice(0, 200) ?? null, columns, rows, sizeBytes: bytes.length, createdBy: userId });
    const run = await this.queue.enqueue(feed.id, 'import', userId);
    return {
      source: importView(imp, map),
      mapping: { map, added: added.map((a) => ({ column: a.column, field: a.field })), missingRequired: missingRequired(columns, map).map((f) => f.field) },
      sample: rows.slice(0, 10),
      run: run ? runView(run) : null,
      file: { encoding: parsed.encoding, delimiter: parsed.delimiter, warnings: parsed.warnings },
    };
  }

  // ---- column mapping ----

  async getMapping(feedId: string, userId: string) {
    const { feed, role } = await this.access(feedId, userId);
    return this.mappingView(feed, role);
  }

  private async mappingView(feed: FeedRecord, role: Role) {
    const imp = await this.repo.latestImport(feed.id);
    const fields = GOOGLE_FIELDS.map(({ field, label, required }) => ({ field, label, required }));
    if (!imp) return { hasSource: false, filename: null, columns: [], fields, missingRequired: [], canEdit: canEdit(role) };
    const rows = await this.rowsCache.get(imp.id);
    const suggested = new Map(suggestMapping(imp.columns, rows.slice(0, 50)).map((s) => [s.column, s]));
    const columns = imp.columns.map((name) => {
      const samples = [...new Set(rows.map((r) => get(r, name).trim()).filter(Boolean))].slice(0, 3);
      const s = suggested.get(name);
      return {
        name,
        samples: samples.map((v) => (v.length > 80 ? `${v.slice(0, 79)}…` : v)),
        filled: rows.filter((r) => get(r, name).trim() !== '').length,
        field: feed.columnMap[name] ?? (GOOGLE_FIELDS.some((f) => f.field === name) ? name : null),
        suggested: s && s.match !== 'exact' ? s.field : null,
      };
    });
    return {
      hasSource: true, filename: imp.filename, rowCount: imp.rowCount, columns, fields,
      missingRequired: missingRequired(imp.columns, feed.columnMap).map((f) => f.field), canEdit: canEdit(role),
    };
  }

  /** Saves the mapping and runs the audit again with it. Columns mapped to nothing are left as they are. */
  async saveMapping(feedId: string, userId: string, body: { map: Record<string, string> }) {
    const { feed, role } = await this.access(feedId, userId, true);
    const imp = await this.repo.latestImport(feed.id);
    if (!imp) throw new AppError(409, 'NO_DATA', 'Upload the feed file first.');
    const map: ColumnMap = {};
    for (const [c, f] of Object.entries(body.map)) {
      const field = norm(f ?? '');
      if (field && field !== c) map[c] = field;
    }
    const problems = validateMapping(map, imp.columns);
    if (!idColumnOf(imp.columns, map)) problems.push({ field: 'id', message: 'Choose the column that holds the product id.' });
    if (problems.length) throw AppError.unprocessable(problems[0]!.message, problems.map((p) => ({ path: p.column ? `/map/${p.column}` : '/map', message: p.message })));
    await this.repo.saveColumnMap(feed.id, map);
    const updated = { ...feed, columnMap: map };
    const run = await this.queue.enqueue(feed.id, 'manual', userId);
    return { ...(await this.mappingView(updated, role)), run: run ? runView(run) : null };
  }

  // ---- runs ----

  async startRun(feedId: string, userId: string) {
    const { feed } = await this.access(feedId, userId, true);
    const run = await this.queue.enqueue(feed.id, 'manual', userId);
    if (!run) throw new AppError(409, 'NO_DATA', 'Upload the feed file first.');
    return runView(run);
  }

  async listRuns(feedId: string, userId: string) {
    const { feed } = await this.access(feedId, userId);
    return (await this.repo.listRuns(feed.id, 20)).map(runView);
  }

  async getRun(runId: string, userId: string) {
    const run = await this.repo.getRun(runId);
    if (!run || !(await this.repo.access(run.feedId, userId))) throw AppError.notFound('Run');
    return runView(run);
  }

  // ---- results of the latest finished run ----

  private async latestRun(feedId: string): Promise<RunRecord> {
    const run = await this.repo.latestDoneRun(feedId);
    if (!run) throw new AppError(404, 'NO_RUN', 'No results yet. Upload the feed file and wait for the first run.');
    return run;
  }

  async getAudit(feedId: string, userId: string) {
    const { feed } = await this.access(feedId, userId);
    const run = await this.latestRun(feed.id);
    const [audit, source, latest] = await Promise.all([this.repo.runAudit(run.id), this.repo.getImport(run.importId), this.repo.listRuns(feed.id, 1)]);
    if (!audit) throw new AppError(404, 'NO_RUN', 'No results yet.');
    const newest = latest[0];
    return {
      ...audit,
      run_id: run.id,
      rule_version: run.ruleVersion,
      source_file: source ? { filename: source.filename, rows: source.rowCount, uploaded_at: source.createdAt } : null,
      // Set when a newer run is still going or failed, so the page can say these results are not the latest.
      newer_run: newest && newest.id !== run.id ? { status: newest.status, error: newest.error } : null,
    };
  }

  async getProducts(feedId: string, userId: string) {
    const { feed } = await this.access(feedId, userId);
    return (await this.productsOf(await this.latestRun(feed.id))).list;
  }

  async getProduct(feedId: string, productId: string, userId: string) {
    const { feed } = await this.access(feedId, userId);
    const p = (await this.productsOf(await this.latestRun(feed.id))).byId.get(productId);
    if (!p) throw AppError.notFound('Product');
    return p;
  }

  private productsOf(run: RunRecord) {
    let entry = this.products.get(run.id);
    if (!entry) {
      entry = (async () => {
        const [source, output] = await Promise.all([this.rowsCache.get(run.importId, run.columnMap), this.repo.runOutput(run.id)]);
        if (!output) throw new AppError(404, 'NO_RUN', 'No results yet.');
        const list = output.rows.map((after, i) => ({ id: get(after, 'id'), before: pick(source[output.sourceIndex[i]!] ?? {}), after: pick(after) }));
        const byId = new Map<string, ProductView>();
        for (const p of list) if (!byId.has(p.id)) byId.set(p.id, p);
        return { list, byId };
      })();
      entry.catch(() => this.products.delete(run.id));
      this.products.set(run.id, entry);
      while (this.products.size > 4) this.products.delete(this.products.keys().next().value!);
    }
    return entry;
  }

  // ---- export ----

  async exportXml(feedId: string, userId: string) {
    const { feed } = await this.access(feedId, userId);
    return this.xmlFor(feed);
  }

  async publicXml(token: string) {
    if (!/^[0-9a-f]{64}$/.test(token)) throw AppError.notFound('Feed');
    const feed = await this.repo.findByExportToken(token);
    if (!feed) throw AppError.notFound('Feed');
    return this.xmlFor(feed);
  }

  private async xmlFor(feed: FeedRecord) {
    const run = await this.latestRun(feed.id);
    const output = await this.repo.runOutput(run.id);
    if (!output) throw new AppError(404, 'NO_RUN', 'No results yet.');
    let link = '';
    try { link = new URL(get(output.rows[0] ?? {}, 'link')).origin; } catch { /* no usable product link */ }
    const xml = toGoogleXml(output.rows, { title: feed.name, link, description: `${feed.name} product feed` });
    return { xml, filename: `${feed.id}.xml`, generatedAt: run.finishedAt };
  }
}
