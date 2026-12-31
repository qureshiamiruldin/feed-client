import type { AuditReport } from '../engine/audit.js';
import type { Check, Lookups, Row, Rule } from '../engine/types.js';

export type Role = 'platform_owner' | 'agency_admin' | 'client_admin' | 'analyst' | 'viewer';
/** Viewers only read. Everyone else in a workspace may change its feeds and rules. */
export const canEdit = (role: Role) => role !== 'viewer';

export interface WorkspaceView { id: string; name: string; role: Role }

export interface FeedRecord {
  id: string;
  workspaceId: string;
  name: string;
  channel: string;
  country: string;
  exportToken: string;
  checks: Check[];
  draftRules: Rule[];
  draftLookups: Lookups;
  draftUpdatedAt: Date | null;
  /** File column -> Google field, applied when the feed runs. */
  columnMap: Record<string, string>;
  createdAt: Date;
}

export interface ImportRecord { id: string; feedId: string; filename: string | null; columns: string[]; rowCount: number; sizeBytes: number; createdAt: Date }

export type RunStatus = 'queued' | 'running' | 'done' | 'failed';
export type RunTrigger = 'import' | 'publish' | 'manual' | 'restore' | 'seed';
export interface RunCounts { rows: number; errors: number; warnings: number; clean: number; clean_share: number }
export interface RunRecord {
  id: string; feedId: string; importId: string; ruleVersion: number | null; status: RunStatus; trigger: RunTrigger;
  createdAt: Date; startedAt: Date | null; finishedAt: Date | null; error: string | null; counts: RunCounts | null;
  /** The column mapping the run used (copied from the feed when queued). */
  columnMap: Record<string, string>;
}

export interface RuleVersionRecord {
  feedId: string; version: number; rules: Rule[]; lookups: Lookups; note: string | null;
  publishedBy: string | null; publishedByName: string | null; publishedAt: Date;
}

export interface FeedsRepository {
  listWorkspaces(userId: string): Promise<WorkspaceView[]>;
  createWorkspace(userId: string, name: string): Promise<WorkspaceView>;
  workspaceRole(workspaceId: string, userId: string): Promise<Role | null>;

  listFeeds(workspaceId: string): Promise<FeedRecord[]>;
  createFeed(f: { id: string; workspaceId: string; name: string; channel: string; country: string; checks: Check[]; createdBy: string }): Promise<FeedRecord>;
  /** Feed plus the user's role in its workspace; null if missing or not a member. */
  access(feedId: string, userId: string): Promise<{ feed: FeedRecord; role: Role } | null>;
  findByExportToken(token: string): Promise<FeedRecord | null>;
  findById(feedId: string): Promise<FeedRecord | null>;
  saveDraft(feedId: string, rules: Rule[], lookups: Lookups): Promise<void>;
  saveColumnMap(feedId: string, map: Record<string, string>): Promise<void>;

  insertImport(i: { feedId: string; filename: string | null; columns: string[]; rows: Row[]; sizeBytes: number; createdBy: string }): Promise<ImportRecord>;
  latestImport(feedId: string): Promise<ImportRecord | null>;
  getImport(importId: string): Promise<ImportRecord | null>;
  importRows(importId: string): Promise<Row[]>;

  latestVersion(feedId: string): Promise<RuleVersionRecord | null>;
  getVersion(feedId: string, version: number): Promise<RuleVersionRecord | null>;
  listVersions(feedId: string): Promise<RuleVersionRecord[]>;
  /** Next number, atomically. */
  publishVersion(feedId: string, rules: Rule[], lookups: Lookups, note: string | null, userId: string | null): Promise<RuleVersionRecord>;

  createRun(r: { feedId: string; importId: string; ruleVersion: number | null; trigger: RunTrigger; createdBy: string | null }): Promise<RunRecord>;
  getRun(runId: string): Promise<RunRecord | null>;
  listRuns(feedId: string, limit: number): Promise<RunRecord[]>;
  latestDoneRun(feedId: string): Promise<RunRecord | null>;
  /** Claims the oldest queued run (status -> running), or null. */
  claimNextRun(): Promise<RunRecord | null>;
  finishRun(runId: string, result: { audit: AuditReport; counts: RunCounts; rows: Row[]; sourceIndex: number[] }): Promise<void>;
  failRun(runId: string, error: string): Promise<void>;
  /** Marks runs left 'running' by a crash as failed. */
  failInterruptedRuns(): Promise<number>;
  runAudit(runId: string): Promise<AuditReport | null>;
  runOutput(runId: string): Promise<{ rows: Row[]; sourceIndex: number[] } | null>;
}
