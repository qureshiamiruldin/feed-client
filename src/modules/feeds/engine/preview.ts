import { runChecks, type Finding, type Totals } from './checks.js';
import { runRules, type RuleReport } from './rules.js';
import { get } from './text.js';
import type { Check, Lookups, Row, Rule } from './types.js';

export interface FieldChange { field: string; before: string; after: string }
export interface SampleRow { id: string; changed: boolean; changes: FieldChange[] }

export interface PreviewResult {
  rules: (RuleReport & { warnings: string[] })[];
  after: { totals: Totals; findings: Finding[] };
  rowCount: number;
  focus: null | {
    ruleId: string;
    rowsChanged: number;
    warnings: string[];
    samples: SampleRow[];
    lookup: SampleRow | null;
  };
}

export interface PreviewInput {
  rows: Row[];
  rules: Rule[];
  lookups: Lookups;
  checks: Check[];
  /** Rule to show before/after samples for. */
  focusRuleId?: string;
  /** Also return this row id's before/after for the focus rule. */
  lookupId?: string;
  onlyChanged?: boolean;
}

const enabled = (r: Rule) => (r.status ?? 'published') !== 'disabled';

function diff(before: Row | undefined, after: Row | undefined): FieldChange[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const out: FieldChange[] = [];
  for (const k of keys) {
    const b = before ? get(before, k) : '';
    const a = after ? get(after, k) : '';
    if (a !== b) out.push({ field: k, before: b, after: a });
  }
  return out;
}

function ruleWarnings(r: RuleReport, rule: Rule | undefined, total: number): string[] {
  const w: string[] = [];
  if (r.error) w.push(`Could not run: ${r.error}`);
  else if (r.rows_changed === 0) w.push('Changes no rows. Check the condition, or whether a rule above already did this.');
  else if (r.rows_changed === total && rule?.condition) w.push('Changes every row. Is the condition too broad?');
  if (rule?.expected_count !== undefined && !r.error && r.rows_changed !== rule.expected_count) {
    w.push(`Expected ${rule.expected_count} rows, changes ${r.rows_changed}.`);
  }
  return w;
}

/** Runs a draft rule set: per-rule counts and warnings, the audit after, and before/after samples for one rule. */
export function previewRules(input: PreviewInput): PreviewResult {
  const rules = input.rules.map((r) => ({ ...r, status: enabled(r) ? ('published' as const) : ('disabled' as const) }));
  const full = runRules(input.rows, rules, input.lookups);
  const byId = new Map(rules.map((r) => [r.id, r]));
  const result: PreviewResult = {
    rules: full.report.map((r) => ({ ...r, warnings: ruleWarnings(r, r.id ? byId.get(r.id) : undefined, input.rows.length) })),
    after: runChecks(full.rows, input.checks),
    rowCount: input.rows.length,
    focus: null,
  };

  const focus = input.focusRuleId ? rules.find((r) => r.id === input.focusRuleId) : undefined;
  if (focus) {
    // Rows exactly as the focus rule sees them: after every enabled rule above it.
    const above = rules.filter((r) => r !== focus && r.status === 'published' && r.order < focus.order);
    const mid = runRules(input.rows, above, input.lookups);
    const once = runRules(mid.rows, [{ ...focus, status: 'published' }], input.lookups);
    const twice = runRules(once.rows, [{ ...focus, status: 'published' }], input.lookups);
    const samples: SampleRow[] = [];
    let lookup: SampleRow | null = null;
    once.rows.forEach((after, i) => {
      const before = mid.rows[once.sourceIndex[i]!];
      const changes = diff(before, after);
      const sample = { id: get(before ?? after, 'id'), changed: changes.length > 0, changes };
      if (input.lookupId && (get(after, 'id') === input.lookupId || get(before ?? {}, 'id') === input.lookupId)) lookup = sample;
      if (samples.length < 20 && (!input.onlyChanged || sample.changed)) samples.push(sample);
    });
    const report = once.report[0]!;
    const warnings = ruleWarnings(report, focus, mid.rows.length);
    const again = twice.report[0]?.rows_changed ?? 0;
    if (again > 0 && !report.error) {
      warnings.push(`Running twice changes ${again} rows again. Add a condition that skips rows already changed.`);
    }
    const tooLong = once.rows.filter((r) => get(r, 'title').length > 150).length;
    if (tooLong) warnings.push(`${tooLong} titles are over 150 characters after this rule.`);
    result.focus = { ruleId: focus.id ?? '', rowsChanged: report.rows_changed, warnings, samples, lookup };
  }
  return result;
}
