import { act, EXCLUDED } from './actions.js';
import { makeCtx, test } from './conditions.js';
import type { Lookups, Row, Rule } from './types.js';

export interface RuleReport {
  id?: string;
  order: number;
  name: string;
  rows_changed: number;
  /** Set when the rule could not run (e.g. an invalid regex); its changes are discarded. */
  error?: string;
}

export interface RunResult {
  /** Output rows without excluded rows and internal "__" fields. */
  rows: Row[];
  /** For each output row, the index of its source row. */
  sourceIndex: number[];
  report: RuleReport[];
}

function sameRow(a: Row, b: Row): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

/**
 * Runs rules top to bottom on a copy of the rows; each rule sees the result of the rules above.
 * Only published rules run unless `includeDrafts` (preview). Source rows are never changed.
 */
export function runRules(source: readonly Row[], rules: readonly Rule[], lookups: Lookups, opts: { includeDrafts?: boolean } = {}): RunResult {
  let rows: Row[] = source.map((r) => ({ ...r }));
  const report: RuleReport[] = [];
  const active = rules
    .filter((r) => {
      const status = r.status ?? 'published';
      return status === 'published' || (opts.includeDrafts === true && status === 'draft');
    })
    .sort((a, b) => a.order - b.order);

  for (const rule of active) {
    const ctx = makeCtx(rows);
    // Copy-on-write: only rows the rule matches are copied, so a failing rule leaves `rows` untouched.
    const working = rows.slice();
    let changed = 0;
    try {
      for (let i = 0; i < working.length; i++) {
        const before = working[i]!;
        if (before[EXCLUDED] || !test(rule.condition, before, ctx)) continue;
        const row = { ...before };
        for (const a of rule.actions) act(a, row, lookups);
        if (!sameRow(before, row)) { changed++; working[i] = row; }
      }
      rows = working;
      report.push({ ...(rule.id ? { id: rule.id } : {}), order: rule.order, name: rule.name, rows_changed: changed });
    } catch (error) {
      report.push({ ...(rule.id ? { id: rule.id } : {}), order: rule.order, name: rule.name, rows_changed: 0, error: (error as Error).message });
    }
  }

  const out: Row[] = [];
  const sourceIndex: number[] = [];
  rows.forEach((r, i) => {
    if (r[EXCLUDED]) return;
    out.push(Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('__'))));
    sourceIndex.push(i);
  });
  return { rows: out, sourceIndex, report };
}
