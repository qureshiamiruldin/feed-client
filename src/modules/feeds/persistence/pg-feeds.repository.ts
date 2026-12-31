import type { Db } from '../../../infrastructure/database/pool.js';
import { inTransaction } from '../../../infrastructure/database/pool.js';
import type { AuditReport } from '../engine/audit.js';
import type { Check, Lookups, Row, Rule } from '../engine/types.js';
import type {
  FeedRecord, FeedsRepository, ImportRecord, Role, RuleVersionRecord, RunCounts, RunRecord, RunTrigger, WorkspaceView,
} from '../application/ports.js';

const FEED_COLS = `f.id, f.workspace_id, f.name, f.channel, f.country, f.export_token, f.checks, f.draft_rules,
  f.draft_lookups, f.draft_updated_at, f.column_map, f.created_at`;
const RUN_COLS = 'id, feed_id, import_id, rule_version, status, trigger, created_at, started_at, finished_at, error, counts, column_map';
const IMPORT_COLS = 'id, feed_id, filename, columns, row_count, size_bytes, created_at';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* eslint-disable @typescript-eslint/no-explicit-any */
const feed = (r: any): FeedRecord => ({
  id: r.id, workspaceId: r.workspace_id, name: r.name, channel: r.channel, country: r.country, exportToken: r.export_token,
  checks: r.checks as Check[], draftRules: r.draft_rules as Rule[], draftLookups: r.draft_lookups as Lookups,
  draftUpdatedAt: r.draft_updated_at, columnMap: (r.column_map ?? {}) as Record<string, string>, createdAt: r.created_at,
});
const run = (r: any): RunRecord => ({
  id: r.id, feedId: r.feed_id, importId: r.import_id, ruleVersion: r.rule_version, status: r.status, trigger: r.trigger,
  createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at, error: r.error, counts: r.counts as RunCounts | null,
  columnMap: (r.column_map ?? {}) as Record<string, string>,
});
const imp = (r: any): ImportRecord => ({
  id: r.id, feedId: r.feed_id, filename: r.filename, columns: r.columns, rowCount: r.row_count, sizeBytes: r.size_bytes, createdAt: r.created_at,
});
const version = (r: any): RuleVersionRecord => ({
  feedId: r.feed_id, version: r.version, rules: r.rules, lookups: r.lookups, note: r.note,
  publishedBy: r.published_by, publishedByName: r.published_by_name ?? null, publishedAt: r.published_at,
});

export class PgFeedsRepository implements FeedsRepository {
  constructor(private readonly db: Db) {}

  async listWorkspaces(userId: string): Promise<WorkspaceView[]> {
    const { rows } = await this.db.query(
      `SELECT w.id, w.name, m.role FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = $1 ORDER BY m.created_at, w.name`, [userId]);
    return rows.map((r) => ({ id: r.id, name: r.name, role: r.role as Role }));
  }

  async createWorkspace(userId: string, name: string): Promise<WorkspaceView> {
    return inTransaction(this.db, async (tx) => {
      const w = await tx.query<{ id: string }>('INSERT INTO workspaces (name) VALUES ($1) RETURNING id', [name]);
      await tx.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'client_admin')", [w.rows[0]!.id, userId]);
      return { id: w.rows[0]!.id, name, role: 'client_admin' as Role };
    });
  }

  async workspaceRole(workspaceId: string, userId: string): Promise<Role | null> {
    if (!UUID.test(workspaceId)) return null;
    const { rows } = await this.db.query('SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', [workspaceId, userId]);
    return (rows[0]?.role as Role) ?? null;
  }

  async listFeeds(workspaceId: string): Promise<FeedRecord[]> {
    const { rows } = await this.db.query(`SELECT ${FEED_COLS} FROM feeds f WHERE f.workspace_id = $1 ORDER BY f.created_at`, [workspaceId]);
    return rows.map(feed);
  }

  async createFeed(f: { id: string; workspaceId: string; name: string; channel: string; country: string; checks: Check[]; createdBy: string }) {
    const { rows } = await this.db.query(
      `INSERT INTO feeds AS f (id, workspace_id, name, channel, country, checks, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${FEED_COLS}`,
      [f.id, f.workspaceId, f.name, f.channel, f.country, JSON.stringify(f.checks), f.createdBy]);
    return feed(rows[0]);
  }

  async access(feedId: string, userId: string) {
    const { rows } = await this.db.query(
      `SELECT ${FEED_COLS}, m.role FROM feeds f
       JOIN workspace_members m ON m.workspace_id = f.workspace_id AND m.user_id = $2 WHERE f.id = $1`, [feedId, userId]);
    return rows[0] ? { feed: feed(rows[0]), role: rows[0].role as Role } : null;
  }

  async findByExportToken(token: string) {
    const { rows } = await this.db.query(`SELECT ${FEED_COLS} FROM feeds f WHERE f.export_token = $1`, [token]);
    return rows[0] ? feed(rows[0]) : null;
  }

  async findById(feedId: string) {
    const { rows } = await this.db.query(`SELECT ${FEED_COLS} FROM feeds f WHERE f.id = $1`, [feedId]);
    return rows[0] ? feed(rows[0]) : null;
  }

  async saveDraft(feedId: string, rules: Rule[], lookups: Lookups) {
    await this.db.query('UPDATE feeds SET draft_rules = $2, draft_lookups = $3, draft_updated_at = now() WHERE id = $1',
      [feedId, JSON.stringify(rules), JSON.stringify(lookups)]);
  }

  async saveColumnMap(feedId: string, map: Record<string, string>) {
    await this.db.query('UPDATE feeds SET column_map = $2 WHERE id = $1', [feedId, JSON.stringify(map)]);
  }

  async insertImport(i: { feedId: string; filename: string | null; columns: string[]; rows: Row[]; sizeBytes: number; createdBy: string }) {
    return inTransaction(this.db, async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO feed_imports (feed_id, filename, columns, row_count, size_bytes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${IMPORT_COLS}`,
        [i.feedId, i.filename, i.columns, i.rows.length, i.sizeBytes, i.createdBy]);
      await tx.query('INSERT INTO feed_import_rows (import_id, rows) VALUES ($1, $2)', [rows[0].id, JSON.stringify(i.rows)]);
      return imp(rows[0]);
    });
  }

  async latestImport(feedId: string) {
    const { rows } = await this.db.query(`SELECT ${IMPORT_COLS} FROM feed_imports WHERE feed_id = $1 ORDER BY created_at DESC LIMIT 1`, [feedId]);
    return rows[0] ? imp(rows[0]) : null;
  }

  async getImport(importId: string) {
    const { rows } = await this.db.query(`SELECT ${IMPORT_COLS} FROM feed_imports WHERE id = $1`, [importId]);
    return rows[0] ? imp(rows[0]) : null;
  }

  async importRows(importId: string): Promise<Row[]> {
    const { rows } = await this.db.query('SELECT rows FROM feed_import_rows WHERE import_id = $1', [importId]);
    return (rows[0]?.rows as Row[]) ?? [];
  }

  private readonly versionSelect = `SELECT v.*, u.name AS published_by_name FROM rule_versions v LEFT JOIN users u ON u.id = v.published_by`;

  async latestVersion(feedId: string) {
    const { rows } = await this.db.query(`${this.versionSelect} WHERE v.feed_id = $1 ORDER BY v.version DESC LIMIT 1`, [feedId]);
    return rows[0] ? version(rows[0]) : null;
  }

  async getVersion(feedId: string, v: number) {
    const { rows } = await this.db.query(`${this.versionSelect} WHERE v.feed_id = $1 AND v.version = $2`, [feedId, v]);
    return rows[0] ? version(rows[0]) : null;
  }

  async listVersions(feedId: string) {
    const { rows } = await this.db.query(`${this.versionSelect} WHERE v.feed_id = $1 ORDER BY v.version DESC LIMIT 100`, [feedId]);
    return rows.map(version);
  }

  async publishVersion(feedId: string, rules: Rule[], lookups: Lookups, note: string | null, userId: string | null) {
    return inTransaction(this.db, async (tx) => {
      await tx.query('SELECT id FROM feeds WHERE id = $1 FOR UPDATE', [feedId]); // serialise version numbers per feed
      const { rows } = await tx.query(
        `INSERT INTO rule_versions (feed_id, version, rules, lookups, note, published_by)
         SELECT $1, COALESCE(MAX(version), 0) + 1, $2, $3, $4, $5 FROM rule_versions WHERE feed_id = $1
         RETURNING *`,
        [feedId, JSON.stringify(rules), JSON.stringify(lookups), note, userId]);
      return version(rows[0]);
    });
  }

  async createRun(r: { feedId: string; importId: string; ruleVersion: number | null; trigger: RunTrigger; createdBy: string | null }) {
    const { rows } = await this.db.query(
      `INSERT INTO runs (feed_id, import_id, rule_version, status, trigger, created_by, column_map)
       VALUES ($1, $2, $3, 'queued', $4, $5, (SELECT column_map FROM feeds WHERE id = $1)) RETURNING ${RUN_COLS}`,
      [r.feedId, r.importId, r.ruleVersion, r.trigger, r.createdBy]);
    return run(rows[0]);
  }

  async getRun(runId: string) {
    if (!UUID.test(runId)) return null;
    const { rows } = await this.db.query(`SELECT ${RUN_COLS} FROM runs WHERE id = $1`, [runId]);
    return rows[0] ? run(rows[0]) : null;
  }

  async listRuns(feedId: string, limit: number) {
    const { rows } = await this.db.query(`SELECT ${RUN_COLS} FROM runs WHERE feed_id = $1 ORDER BY created_at DESC LIMIT $2`, [feedId, limit]);
    return rows.map(run);
  }

  async latestDoneRun(feedId: string) {
    const { rows } = await this.db.query(
      `SELECT ${RUN_COLS} FROM runs WHERE feed_id = $1 AND status = 'done' ORDER BY finished_at DESC LIMIT 1`, [feedId]);
    return rows[0] ? run(rows[0]) : null;
  }

  async claimNextRun() {
    const { rows } = await this.db.query(
      `UPDATE runs SET status = 'running', started_at = now()
       WHERE id = (SELECT id FROM runs WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING ${RUN_COLS}`);
    return rows[0] ? run(rows[0]) : null;
  }

  async finishRun(runId: string, r: { audit: AuditReport; counts: RunCounts; rows: Row[]; sourceIndex: number[] }) {
    await inTransaction(this.db, async (tx) => {
      await tx.query('INSERT INTO run_outputs (run_id, rows, source_index) VALUES ($1, $2, $3)', [runId, JSON.stringify(r.rows), r.sourceIndex]);
      await tx.query(
        "UPDATE runs SET status = 'done', finished_at = now(), audit = $2, counts = $3 WHERE id = $1",
        [runId, JSON.stringify(r.audit), JSON.stringify(r.counts)]);
    });
  }

  async failRun(runId: string, error: string) {
    await this.db.query("UPDATE runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [runId, error.slice(0, 500)]);
  }

  async failInterruptedRuns() {
    const { rowCount } = await this.db.query(
      "UPDATE runs SET status = 'failed', finished_at = now(), error = 'Interrupted by a restart' WHERE status = 'running'");
    return rowCount ?? 0;
  }

  async runAudit(runId: string) {
    const { rows } = await this.db.query('SELECT audit FROM runs WHERE id = $1', [runId]);
    return (rows[0]?.audit as AuditReport) ?? null;
  }

  async runOutput(runId: string) {
    const { rows } = await this.db.query('SELECT rows, source_index FROM run_outputs WHERE run_id = $1', [runId]);
    return rows[0] ? { rows: rows[0].rows as Row[], sourceIndex: rows[0].source_index as number[] } : null;
  }
}
