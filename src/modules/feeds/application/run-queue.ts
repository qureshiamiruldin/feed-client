import { applyMapping, type ColumnMap } from '../engine/mapping.js';
import type { EngineRunner } from '../engine/runner.js';
import type { Row } from '../engine/types.js';
import type { FeedsRepository, RunRecord, RunTrigger } from './ports.js';

const RUN_TIMEOUT_MS = 120_000;

/**
 * Small LRU of import rows with a column mapping applied. Imports never change and the key
 * includes the mapping, so this is always safe.
 */
export class ImportRowsCache {
  private readonly map = new Map<string, Promise<Row[]>>();
  constructor(private readonly repo: FeedsRepository, private readonly max = 4) {}
  get(importId: string, columnMap: ColumnMap = {}): Promise<Row[]> {
    const key = `${importId}\u0000${JSON.stringify(columnMap)}`;
    let rows = this.map.get(key);
    if (rows) {
      this.map.delete(key);
    } else {
      rows = this.repo.importRows(importId).then((r) => applyMapping(r, columnMap));
      rows.catch(() => this.map.delete(key));
    }
    this.map.set(key, rows);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
    return rows;
  }
}

/**
 * Background runs. The database is the queue (status 'queued'); this process works through it
 * one run at a time in a worker thread. A run left 'running' by a crash is marked failed at start.
 */
export class RunQueue {
  private busy = false;
  private stopped = false;
  private idle: Promise<void> = Promise.resolve();

  constructor(
    private readonly repo: FeedsRepository,
    private readonly runner: EngineRunner,
    private readonly rowsCache: ImportRowsCache,
    private readonly log: { info(o: object, m: string): void; error(o: object, m: string): void } = console as never,
  ) {}

  async start(): Promise<void> {
    const n = await this.repo.failInterruptedRuns();
    if (n) this.log.info({ runs: n }, 'Marked interrupted runs as failed');
    this.kick();
  }

  stop(): Promise<void> {
    this.stopped = true;
    return this.idle;
  }

  /** Queues a run of the feed's latest import with its latest published rules. */
  async enqueue(feedId: string, trigger: RunTrigger, userId: string | null): Promise<RunRecord | null> {
    const imp = await this.repo.latestImport(feedId);
    if (!imp) return null;
    const version = await this.repo.latestVersion(feedId);
    const run = await this.repo.createRun({ feedId, importId: imp.id, ruleVersion: version?.version ?? null, trigger, createdBy: userId });
    this.kick();
    return run;
  }

  /** Resolves when the queue is empty (tests). */
  drained(): Promise<void> {
    return this.idle;
  }

  private kick(): void {
    if (this.busy || this.stopped) return;
    this.busy = true;
    this.idle = this.loop().finally(() => { this.busy = false; });
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const run = await this.repo.claimNextRun().catch((error: unknown) => {
        this.log.error({ err: error }, 'Could not claim a run');
        return null;
      });
      if (!run) return;
      const started = Date.now();
      try {
        const [rows, version, feed] = await Promise.all([
          this.rowsCache.get(run.importId, run.columnMap),
          run.ruleVersion ? this.repo.getVersion(run.feedId, run.ruleVersion) : Promise.resolve(null),
          this.repo.findById(run.feedId),
        ]);
        if (!feed) throw new Error('Feed was deleted');
        const result = await this.runner.run(
          { kind: 'run', feedId: run.feedId, rows, spec: { rules: version?.rules ?? [], lookups: version?.lookups ?? {}, checks: feed.checks } },
          RUN_TIMEOUT_MS,
        );
        const t = result.audit.after_rules.totals;
        await this.repo.finishRun(run.id, {
          audit: result.audit,
          // Products, not checks: errors = products with an error, warnings = products with warnings only.
          counts: { rows: t.products, errors: t.with_errors, warnings: t.warnings_only, clean: t.clean, clean_share: t.clean_share },
          rows: result.rows,
          sourceIndex: result.sourceIndex,
        });
        this.log.info({ runId: run.id, feedId: run.feedId, ms: Date.now() - started }, 'Run done');
      } catch (error) {
        this.log.error({ runId: run.id, err: error }, 'Run failed');
        await this.repo.failRun(run.id, (error as Error).message ?? 'Run failed').catch(() => undefined);
      }
    }
  }
}
