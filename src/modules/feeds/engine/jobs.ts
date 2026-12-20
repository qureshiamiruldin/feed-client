import { runFeed, type AuditReport } from './audit.js';
import type { FeedSpec, Row } from './types.js';

/** Work that runs off the request thread (in a worker), so a slow rule can be stopped. */
export type EngineJob = { kind: 'run'; feedId: string; rows: Row[]; spec: FeedSpec };

export interface RunJobResult { audit: AuditReport; rows: Row[]; sourceIndex: number[] }

export type JobResult<J extends EngineJob> = J extends { kind: 'run' } ? RunJobResult : never;

export function executeJob(job: EngineJob): RunJobResult {
  const { audit, output } = runFeed(job.feedId, job.rows, job.spec);
  return { audit, rows: output.rows, sourceIndex: output.sourceIndex };
}
