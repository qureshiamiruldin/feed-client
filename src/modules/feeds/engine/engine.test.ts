import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runFeed } from './audit.js';
import { runChecks } from './checks.js';
import { loadCsv, parseCsv } from './csv.js';
import { runRules } from './rules.js';
import { pyRound1, pyTitle } from './text.js';
import type { FeedSpec, Rule } from './types.js';

const DIR = 'data/feeds/feed_lenora_gs_uk';
const spec = JSON.parse(readFileSync(`${DIR}/spec.json`, 'utf8')) as FeedSpec;
const source = loadCsv(readFileSync(`${DIR}/products.csv`));

// Expected numbers come from running feedengine.py on the same files (test/lenora_run_output.txt).
const EXPECTED_RULES: [number, string, number][] = [
  [1, 'Metal label', 1609], [2, 'Broken id', 3], [3, 'Second-source rows', 185],
  [4, 'Spelling in title', 248], [4.1, 'Spelling in description', 250], [5, 'Wrong metal in title', 1049],
  [6, 'No metal in title', 166], [7, 'Same value two ways (label 2)', 2], [7.1, 'Same value two ways (label 4)', 3],
  [8, 'Variant link', 302], [9, 'Logo in extra images', 183], [10, 'Missing gender (default assumed: female)', 153],
  [11, 'Weight unit (grams assumed)', 1609], [12, 'No identifiers', 1609], [13, 'Invalid fields + helpers', 1794],
];

describe('feed engine on the Lenora feed (parity with feedengine.py)', () => {
  it('loads 1,794 rows with 38 snake_case fields', () => {
    expect(source).toHaveLength(1794);
    expect(Object.keys(source[0]!)).toHaveLength(38);
    expect(source[0]).toHaveProperty('item_group_id');
    expect(source[0]).toHaveProperty('shipping_country');
  });

  it('audits the source like the reference engine', () => {
    const { findings } = runChecks(source, spec.checks);
    expect(findings.map((f) => [f.severity, f.rows, f.check])).toEqual([
      ['error', 1609, 'shipping_weight has no unit'],
      ['error', 185, 'item_group_id is empty'],
      ['error', 183, 'extra images include the shop logo'],
      ['error', 153, 'gender is empty'],
      ['error', 3, 'id shorter than 4 characters'],
      ['warning', 1524, 'custom_label_5 filled (not a Google field)'],
      ['warning', 302, 'variant link has no mtl= parameter'],
      ['warning', 250, "description contains 'Engagment'"],
      ['warning', 248, "title contains 'Engagment'"],
      ['warning', 181, 'google_product_category is empty'],
      ['warning', 181, 'product_type is empty'],
    ]);
    expect(findings[0]!.samples[0]).toEqual({ id: 'SHETR0012_W', value: '3.75' });
  });

  it('changes the same number of rows per rule', () => {
    const { report } = runRules(source, spec.rules, spec.lookups);
    expect(report.map((r) => [r.order, r.name, r.rows_changed])).toEqual(EXPECTED_RULES);
  });

  it('leaves 0 errors and 2 warnings after rules, matching the portal numbers', () => {
    const { audit } = runFeed('feed_lenora_gs_uk', source, spec);
    expect(audit.after_rules.findings.map((f) => [f.severity, f.rows, f.check])).toEqual([
      ['warning', 181, 'product_type is empty'],
      ['warning', 4, 'google_product_category is empty'],
    ]);
    expect(audit.after_rules.totals).toEqual({ products: 1794, with_errors: 0, warnings_only: 181, clean: 1613, clean_share: 89.9 });
    expect(audit.before_rules.totals.with_errors).toBe(1794);
  });

  it('is idempotent and never changes the source', () => {
    const snapshot = JSON.stringify(source);
    const first = runRules(source, spec.rules, spec.lookups);
    const second = runRules(first.rows, spec.rules, spec.lookups);
    expect(second.rows).toEqual(first.rows);
    expect(JSON.stringify(source)).toBe(snapshot);
  });

  it('fixes variant links and broken ids', () => {
    const { rows, sourceIndex } = runRules(source, spec.rules, spec.lookups);
    const shrg = rows.find((r) => r['id'] === 'SHRG0153_W')!;
    expect(source.find((r) => r['id'] === 'SHRG0153_W')!['link']).toMatch(/-shrg0153#&metal=GL_9K_W$/);
    expect(shrg['link']).toMatch(/-shrg0153\?mtl=GL_9K_W$/);
    const i = rows.findIndex((r) => r['id'] === 'sersolrd0002h');
    expect(source[sourceIndex[i]!]!['id']).toBe('h');
    expect(rows[i]!['gender']).toBe('female');
    expect(rows[i]).not.toHaveProperty('custom_label_5');
  });

  it('reports an invalid regex as a rule error instead of crashing', () => {
    const bad: Rule = { order: 1, name: 'Bad', condition: { field: 'title', op: 'matches_regex', value: '(' }, actions: [{ type: 'tidy', target: 'title' }] };
    const { report, rows } = runRules(source.slice(0, 5), [bad], {});
    expect(report[0]!.error).toBeDefined();
    expect(rows).toHaveLength(5);
  });
});

describe('Python helpers', () => {
  it('title-cases like str.title()', () => {
    expect(pyTitle('lab grown diamond')).toBe('Lab Grown Diamond');
    expect(pyTitle("o'neil 9k")).toBe("O'Neil 9K");
  });
  it('rounds half to even like round(x, 1)', () => {
    expect(pyRound1(0.25)).toBe(0.2);
    expect(pyRound1(0.35)).toBe(0.3); // 0.35 is below .35 in binary
    expect(pyRound1(89.9108)).toBe(89.9);
  });
  it('parses quoted CSV with commas and newlines', () => {
    expect(parseCsv('a,b\r\n"x, y","line1\nline2 ""q"""\r\n\r\n')).toEqual([['a', 'b'], ['x, y', 'line1\nline2 "q"']]);
  });
});
