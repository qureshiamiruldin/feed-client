import { runFeed, type AuditReport } from './audit.js';
import { previewRules, type PreviewInput, type PreviewResult } from './preview.js';
import { suggestRules, type SuggestInput, type SuggestResult } from './suggest.js';
import type { FeedSpec, Row } from './types.js';

/** Work that runs off the request thread (in a worker), so a slow rule can be stopped. */
export type EngineJob =
  | { kind: 'run'; feedId: string; rows: Row[]; spec: FeedSpec }
  | { kind: 'preview'; input: PreviewInput }
  | { kind: 'suggest'; input: SuggestInput };

export interface RunJobResult { audit: AuditReport; rows: Row[]; sourceIndex: number[] }

export type JobResult<J extends EngineJob> = J extends { kind: 'run' } ? RunJobResult : J extends { kind: 'suggest' } ? SuggestResult : PreviewResult;

export function executeJob(job: EngineJob): RunJobResult | PreviewResult | SuggestResult {
  if (job.kind === 'run') {
    const { audit, output } = runFeed(job.feedId, job.rows, job.spec);
    return { audit, rows: output.rows, sourceIndex: output.sourceIndex };
  }
  if (job.kind === 'suggest') return suggestRules(job.input);
  return previewRules(job.input);
}
