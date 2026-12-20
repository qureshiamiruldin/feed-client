import { makeCtx, test } from './conditions.js';
import { get, head, pyRound1 } from './text.js';
import type { Check, Row } from './types.js';

export interface Finding {
  id: string;
  check: string;
  field: string;
  severity: 'error' | 'warning';
  rows: number;
  share: number;
  samples: { id: string; value: string }[];
}

export interface Totals {
  products: number;
  with_errors: number;
  warnings_only: number;
  clean: number;
  clean_share: number;
}

/** Runs every check on every row: findings (errors first, then by rows affected) and per-product totals. */
export function runChecks(rows: readonly Row[], checks: readonly Check[], samples = 6): { findings: Finding[]; totals: Totals } {
  const ctx = makeCtx(rows);
  const hasError = new Array<boolean>(rows.length).fill(false);
  const hasWarning = new Array<boolean>(rows.length).fill(false);
  const findings: Finding[] = [];

  checks.forEach((chk, ci) => {
    const bad: number[] = [];
    rows.forEach((r, i) => {
      if (test(chk.fail_when, r, ctx)) bad.push(i);
    });
    if (!bad.length) return;
    for (const i of bad) (chk.severity === 'error' ? hasError : hasWarning)[i] = true;
    findings.push({
      id: chk.id ?? `chk_${ci + 1}`,
      check: chk.message,
      field: chk.field,
      severity: chk.severity,
      rows: bad.length,
      share: pyRound1((100 * bad.length) / rows.length),
      samples: bad.slice(0, samples).map((i) => ({ id: get(rows[i]!, 'id'), value: head(get(rows[i]!, chk.field), 80) })),
    });
  });
  findings.sort((a, b) => Number(a.severity !== 'error') - Number(b.severity !== 'error') || b.rows - a.rows);

  const withErrors = hasError.filter(Boolean).length;
  const warningsOnly = hasWarning.filter((w, i) => w && !hasError[i]).length;
  const clean = rows.length - withErrors - warningsOnly;
  return {
    findings,
    totals: {
      products: rows.length,
      with_errors: withErrors,
      warnings_only: warningsOnly,
      clean,
      clean_share: rows.length ? pyRound1((100 * clean) / rows.length) : 0,
    },
  };
}
