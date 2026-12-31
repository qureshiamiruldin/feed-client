import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadCsv } from './csv.js';
import { DEFAULT_GOOGLE_CHECKS } from './defaults.js';
import { runRules } from './rules.js';
import { suggestRules, totalsWithAll } from './suggest.js';
import type { FeedSpec, Row } from './types.js';
import { validateRuleSet } from './validate.js';

const longTitle = 'Solid gold ring with a very long name '.repeat(5).trim();
const rows: Row[] = Array.from({ length: 20 }, (_, i) => ({
  id: String(i + 1),
  title: i === 0 ? longTitle : `Ring ${i + 1}`,
  description: 'A ring',
  link: `https://shop.example/p/${i + 1}`,
  image_link: i < 3 ? '' : `https://shop.example/i/${i + 1}.jpg`,
  additional_image_link: `https://shop.example/x/${i + 1}a.jpg,https://shop.example/x/logo.png`,
  price: '10 GBP',
  availability: i < 5 ? 'InStock' : i < 7 ? 'sold out' : 'in stock',
  brand: i < 4 ? '' : 'Lenora',
  manufacturer: i < 2 ? 'Lenora Ltd' : '',
  gtin: '', mpn: '',
  google_product_category: '', product_type: 'Rings',
}));

const run = () => suggestRules({ rows, rules: [], lookups: {}, checks: DEFAULT_GOOGLE_CHECKS });

describe('suggestRules', () => {
  it('proposes fixes for the checks that fail, each one valid and verified', () => {
    const { suggestions } = run();
    const byTitle = Object.fromEntries(suggestions.map((s) => [s.title, s]));
    expect(byTitle['Use the first extra image as the main image']?.fixes).toBe(3);
    expect(byTitle["Translate availability values to Google's words"]?.lookups).toEqual({ availability_values: { instock: 'in stock', 'sold out': 'out of stock' } });
    expect(byTitle["Translate availability values to Google's words"]?.fixes).toBe(7);
    expect(byTitle['Shorten title to 150 characters']?.fixes).toBe(1);
    expect(byTitle['Fill brand from manufacturer']?.fixes).toBe(2);
    expect(byTitle['Set empty brand to "Lenora"']?.fixes).toBe(4);
    for (const s of suggestions) {
      expect(validateRuleSet([{ ...s.rule, order: 1 }], s.lookups)).toEqual([]);
      expect(s.samples.length).toBeGreaterThan(0);
    }
  });

  it('cuts long titles at a whole word within the limit', () => {
    const s = run().suggestions.find((x) => x.title.startsWith('Shorten title'))!;
    const after = String(runRules(rows, [{ ...s.rule, order: 1 }], {}).rows[0]!.title);
    expect(after.length).toBeLessThanOrEqual(150);
    expect(longTitle.startsWith(after)).toBe(true);
    expect(after.endsWith(' ')).toBe(false);
  });

  it('marks checks it cannot fix, and leaves out fixes the draft already has', () => {
    const first = run();
    expect(first.unsolved.map((u) => u.check)).toContain('google_product_category is empty');
    const image = first.suggestions.find((s) => s.field === 'image_link')!;
    const again = suggestRules({ rows, rules: [{ ...image.rule, id: 'r1', order: 1 }], lookups: {}, checks: DEFAULT_GOOGLE_CHECKS });
    expect(again.suggestions.some((s) => s.field === 'image_link')).toBe(false);
  });

  it('improves the clean share when all are accepted', () => {
    const input = { rows, rules: [], lookups: {}, checks: DEFAULT_GOOGLE_CHECKS };
    const { suggestions } = suggestRules(input);
    const best = [...new Map(suggestions.map((s) => [s.checkId, s])).values()];
    const after = totalsWithAll(input, best);
    expect(after.with_errors).toBe(0);
  });

  it('runs on the Lenora feed after its published rules in reasonable time', () => {
    const LENORA = 'data/feeds/feed_lenora_gs_uk';
    const spec = JSON.parse(readFileSync(`${LENORA}/spec.json`, 'utf8')) as FeedSpec;
    const source = loadCsv(readFileSync(`${LENORA}/products.csv`));
    const t = Date.now();
    const r = suggestRules({ rows: source, rules: spec.rules.map((x, i) => ({ ...x, id: `r${i}` })), lookups: spec.lookups, checks: spec.checks });
    expect(Date.now() - t).toBeLessThan(10_000);
    for (const s of r.suggestions) expect(validateRuleSet([{ ...s.rule, order: 1 }], s.lookups)).toEqual([]);
    console.log('lenora', r.suggestions.map((s) => `${s.title} (${s.fixes}/${s.failing})`), r.unsolved.map((u) => `${u.check} (${u.failing})`));
  });
});
