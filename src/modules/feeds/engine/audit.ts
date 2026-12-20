import { runChecks, type Finding, type Totals } from './checks.js';
import { runRules, type RunResult } from './rules.js';
import type { FeedSpec, Row } from './types.js';

export interface AuditReport {
  feed_id: string;
  generated_at: string;
  before_rules: { totals: Totals; findings: Finding[] };
  after_rules: { totals: Totals; findings: Finding[] };
  rules_applied: { order: number; name: string; rows_changed: number; error?: string }[];
}

/** One full run: audit the source, apply the rules, audit the output. */
export function runFeed(feedId: string, source: readonly Row[], spec: FeedSpec, now = new Date()): { audit: AuditReport; output: RunResult } {
  const output = runRules(source, spec.rules, spec.lookups);
  return {
    output,
    audit: {
      feed_id: feedId,
      generated_at: now.toISOString(),
      before_rules: runChecks(source, spec.checks),
      after_rules: runChecks(output.rows, spec.checks),
      rules_applied: output.report,
    },
  };
}
