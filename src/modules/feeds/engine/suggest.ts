import { runChecks } from './checks.js';
import { makeCtx, test } from './conditions.js';
import { GOOGLE_FIELDS } from './mapping.js';
import { runRules } from './rules.js';
import { get, head, norm } from './text.js';
import type { Action, Check, Condition, Leaf, Lookups, Row, Rule } from './types.js';

/**
 * Suggested rules: fixes proposed from what the audit found. Each suggestion is a normal
 * rule (plus any lookup table it needs) that the user can accept into the draft or ignore.
 *
 * A suggestion is only offered when, run after the current draft rules, it fixes at least one
 * product for its check and breaks no product on any other check.
 */
export interface Suggestion {
  /** Stable for the same rule, so the portal can remember dismissed ones. */
  id: string;
  checkId: string;
  check: string;
  field: string;
  severity: 'error' | 'warning';
  title: string;
  why: string;
  confidence: 'high' | 'medium';
  rule: Omit<Rule, 'id' | 'order' | 'status'>;
  lookups: Lookups;
  /** Products this check flags now, and how many the rule fixes. */
  failing: number;
  fixes: number;
  samples: { id: string; field: string; before: string; after: string }[];
}

export interface SuggestInput {
  rows: Row[];
  rules: Rule[];
  lookups: Lookups;
  checks: Check[];
  /** Most suggestions per check (best first). */
  perCheck?: number;
}

export interface SuggestResult {
  suggestions: Suggestion[];
  /** Checks that fail but for which no safe rule could be found (need data or a person). */
  unsolved: { checkId: string; check: string; field: string; failing: number }[];
}

interface Candidate {
  title: string;
  why: string;
  confidence: 'high' | 'medium';
  rule: Omit<Rule, 'id' | 'order' | 'status'>;
  lookups?: Lookups;
}

const isLeaf = (c: Condition): c is Leaf => 'field' in c;
const empty = (field: string): Leaf => ({ field, op: 'is_empty' });
const notEmpty = (field: string): Leaf => ({ field, op: 'is_not_empty' });

/** The plain conditions at the top of a check (itself, or the parts of an "all"). */
function leaves(c: Condition): Leaf[] {
  if (isLeaf(c)) return [c];
  if ('all' in c) return c.all.filter(isLeaf);
  return [];
}

function columnsOf(rows: readonly Row[]): string[] {
  const seen = new Set<string>();
  for (const r of rows.slice(0, 200)) for (const k of Object.keys(r)) if (!k.startsWith('__')) seen.add(k);
  return [...seen];
}

/** Other columns that may hold this field's data: known other names, or names containing it. */
function sourceColumns(field: string, columns: string[]): string[] {
  const def = GOOGLE_FIELDS.find((f) => f.field === field);
  const aliases = new Set(def?.aliases ?? []);
  return columns.filter((c) => c !== field && (aliases.has(c) || `_${c}_`.includes(`_${field}_`)));
}

const AVAILABILITY: Record<string, string> = {
  instock: 'in stock', in_stock: 'in stock', available: 'in stock', yes: 'in stock', y: 'in stock', true: 'in stock', '1': 'in stock',
  limited: 'in stock', limited_stock: 'in stock', low_stock: 'in stock', in_store_only: 'in stock', ships_now: 'in stock',
  outofstock: 'out of stock', out_of_stock: 'out of stock', sold_out: 'out of stock', soldout: 'out of stock', unavailable: 'out of stock',
  no: 'out of stock', n: 'out of stock', false: 'out of stock', '0': 'out of stock', discontinued: 'out of stock', not_available: 'out of stock',
  pre_order: 'preorder', preorder: 'preorder', coming_soon: 'preorder', pre_sale: 'preorder',
  back_order: 'backorder', backorder: 'backorder', backordered: 'backorder', on_backorder: 'backorder', available_for_order: 'backorder',
};
const CONDITION: Record<string, string> = { new: 'new', brand_new: 'new', unused: 'new', used: 'used', second_hand: 'used', pre_owned: 'used', refurbished: 'refurbished', renewed: 'refurbished', reconditioned: 'refurbished' };
const GENDER: Record<string, string> = { m: 'male', men: 'male', mens: 'male', man: 'male', boys: 'male', f: 'female', women: 'female', womens: 'female', woman: 'female', ladies: 'female', girls: 'female', u: 'unisex', unisex: 'unisex', all: 'unisex' };
const SYNONYMS: Record<string, Record<string, string>> = { availability: AVAILABILITY, condition: CONDITION, gender: GENDER };

/** Map a value the check rejects to one of the allowed values, if the match is clear. */
function matchAllowed(value: string, allowed: string[], field: string): string | undefined {
  const key = norm(value);
  const squash = (s: string) => norm(s).replace(/_/g, '');
  const direct = allowed.find((a) => squash(a) === squash(value));
  if (direct) return direct;
  const syn = SYNONYMS[field]?.[key] ?? SYNONYMS[field]?.[key.replace(/_/g, '')];
  return syn && allowed.includes(syn) ? syn : undefined;
}

function candidatesFor(check: Check, failing: Row[], all: Row[], columns: string[]): Candidate[] {
  const out: Candidate[] = [];
  const ls = leaves(check.fail_when);
  const main = ls.find((l) => l.field === check.field) ?? ls[0];
  if (!main) return out;
  const f = main.field;

  if (main.op === 'is_empty') {
    // a. copy from a column that holds the same data under another name
    for (const src of sourceColumns(f, columns)) {
      const filled = failing.filter((r) => get(r, src).trim() !== '').length;
      if (!filled) continue;
      out.push({
        title: `Fill ${f} from ${src}`,
        why: `${filled} of the products with no ${f} have a value in "${src}".`,
        confidence: 'high',
        rule: { name: `Fill ${f} from ${src}`, condition: { all: [empty(f), notEmpty(src)] }, actions: [{ type: 'copy_field', target: f, source: src }] },
      });
    }
    // b. the first image of the extra images, when the main image is missing
    if (f === 'image_link' && columns.includes('additional_image_link')) {
      out.push({
        title: 'Use the first extra image as the main image',
        why: 'Products with no image_link but with extra images can use the first one.',
        confidence: 'high',
        rule: {
          name: 'Main image from extra images',
          condition: { all: [empty('image_link'), notEmpty('additional_image_link')] },
          actions: [{ type: 'extract', target: 'image_link', source: 'additional_image_link', pattern: '^\\s*([^,\\s]+)' }],
        },
      });
    }
    // c. one value nearly every other product uses (one brand shop, all items new, ...)
    const counts = new Map<string, number>();
    let filledRows = 0;
    for (const r of all) {
      const v = get(r, f).trim();
      if (!v) continue;
      filledRows++;
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top && filledRows >= 5 && top[1] / filledRows >= 0.9 && !['id', 'title', 'description', 'link', 'image_link', 'price', 'gtin', 'mpn'].includes(f)) {
      out.push({
        title: `Set empty ${f} to "${head(top[0], 40)}"`,
        why: `${Math.round((100 * top[1]) / filledRows)}% of the products that have a ${f} use "${head(top[0], 40)}".`,
        confidence: 'medium',
        rule: { name: `Default ${f}`, condition: empty(f), actions: [{ type: 'set_value', target: f, value: top[0] }] },
      });
    } else if (f === 'condition') {
      out.push({
        title: 'Set empty condition to "new"',
        why: 'Google treats products without a condition as unclear. Most shops sell new items.',
        confidence: 'medium',
        rule: { name: 'Default condition', condition: empty('condition'), actions: [{ type: 'set_value', target: 'condition', value: 'new' }] },
      });
    }
  }

  // d. "no gtin or mpn": mark products that truly have no barcode, as Google asks
  const escape = ls.find((l) => l.op === 'not_equals' && typeof l.value === 'string' && l !== main);
  if (escape && ls.length > 1) {
    const rest = ls.filter((l) => l !== escape);
    out.push({
      title: `Set ${escape.field} to "${String(escape.value)}" where ${rest.map((l) => l.field).join(' and ')} are empty`,
      why: escape.field === 'identifier_exists'
        ? 'Google accepts identifier_exists = no for products that have no barcode (own-brand or handmade items). Only accept this if that is true for these products.'
        : `The check passes when ${escape.field} is "${String(escape.value)}".`,
      confidence: 'medium',
      rule: { name: `Set ${escape.field}`, condition: rest.length === 1 ? rest[0]! : { all: rest }, actions: [{ type: 'set_value', target: escape.field, value: String(escape.value) }] },
    });
  }

  if (main.op === 'longer_than' && typeof main.value === 'number' && main.value > 10) {
    const n = main.value;
    out.push({
      title: `Shorten ${f} to ${n} characters`,
      why: `Cuts ${f} at the last whole word before ${n} characters. Words at the end are lost, so check the samples.`,
      confidence: 'medium',
      rule: {
        name: `Shorten ${f}`,
        condition: { field: f, op: 'longer_than', value: n },
        actions: [
          { type: 'replace_text', target: f, regex: true, find: `^([\\s\\S]{1,${n}})\\s[\\s\\S]*$`, with: '\\1' },
          { type: 'replace_text', target: f, regex: true, find: `^([\\s\\S]{${n}})[\\s\\S]+$`, with: '\\1' },
          { type: 'replace_text', target: f, regex: true, find: '[\\s,;:\\-–]+$', with: '' },
        ],
      },
    });
  }

  if (main.op === 'not_in_list' && Array.isArray(main.value)) {
    const allowed = main.value.map(String);
    const table: Record<string, string> = {};
    const unknown = new Set<string>();
    for (const r of failing) {
      const v = get(r, f).trim();
      if (!v) continue;
      const hit = matchAllowed(v, allowed, f);
      if (hit) table[v.toLowerCase()] = hit; else unknown.add(v);
    }
    const keys = Object.keys(table);
    if (keys.length) {
      const name = `${f}_values`;
      out.push({
        title: `Translate ${f} values to Google's words`,
        why: `${keys.slice(0, 4).map((k) => `"${k}" → "${table[k]}"`).join(', ')}${keys.length > 4 ? ` and ${keys.length - 4} more` : ''}.${unknown.size ? ` Not sure about: ${[...unknown].slice(0, 3).map((u) => `"${head(u, 20)}"`).join(', ')}.` : ''}`,
        confidence: 'high',
        rule: { name: `Google ${f} values`, condition: { field: f, op: 'not_in_list', value: allowed }, actions: [{ type: 'lookup', target: f, table: name }] },
        lookups: { [name]: table },
      });
    }
  }

  if (main.op === 'contains' && typeof main.value === 'string' && main.value) {
    // Lists of links (extra images): drop only the entries with the text.
    const listLike = failing.filter((r) => get(r, f).split(',').every((item) => /^\s*https?:\/\//i.test(item) || !item.trim())).length >= failing.length * 0.8;
    if (listLike) {
      out.push({
        title: `Remove ${f} entries containing "${main.value}"`,
        why: `Keeps the other entries in the list and drops only those with "${main.value}".`,
        confidence: 'high',
        rule: {
          name: `Remove "${main.value}" from ${f}`,
          condition: { field: f, op: 'contains', value: main.value, ...(main.ignore_case ? { ignore_case: true } : {}) },
          actions: [{ type: 'list_edit', target: f, keep_when: { field: 'item', op: 'not_contains', value: main.value, ...(main.ignore_case ? { ignore_case: true } : {}) } }],
        },
      });
    }
  }

  // A misspelling: the right spelling is usually elsewhere in the same feed.
  if (main.op === 'contains' && typeof main.value === 'string' && main.value.length >= 4 && /^[\p{L}]+$/u.test(main.value)) {
    const fix = spellingIn(all, f, main.value);
    if (fix) {
      out.push({
        title: `Correct "${main.value}" to "${fix.word}" in ${f}`,
        why: `"${fix.word}" is used ${fix.count} times in this feed, so "${main.value}" looks like a typo.`,
        confidence: 'high',
        rule: { name: `Spelling in ${f}`, condition: { field: f, op: 'contains', value: main.value, ...(main.ignore_case ? { ignore_case: true } : {}) }, actions: [{ type: 'replace_text', target: f, find: main.value, with: fix.word }] },
      });
    }
  }

  // A field Google does not know: remove it from the output.
  if (main.op === 'is_not_empty' && ls.length === 1 && !GOOGLE_FIELDS.some((g) => g.field === f) && !/^custom_label_[0-4]$/.test(f)) {
    out.push({
      title: `Remove ${f} from the output`,
      why: `${f} is not a Google Shopping field, so Merchant Center ignores or rejects it.`,
      confidence: 'high',
      rule: { name: `Drop ${f}`, condition: { field: f, op: 'is_not_empty' }, actions: [{ type: 'drop_field', target: f }] },
    });
  }

  // A plain number where a unit is needed ("500" -> "500 g").
  if (main.op === 'matches_regex' && typeof main.value === 'string' && /^\^\\d/.test(main.value)) {
    const unit = unitIn(all, f);
    if (unit) {
      out.push({
        title: `Add "${unit.unit}" to ${f}`,
        why: unit.learned ? `Other products write ${f} with "${unit.unit}".` : `No product shows a unit, so ${unit.unit === 'g' ? 'grams' : unit.unit} are assumed. Check this is right.`,
        confidence: unit.learned ? 'high' : 'medium',
        rule: { name: `Unit for ${f}`, condition: { field: f, op: 'matches_regex', value: main.value }, actions: [{ type: 'add_end', target: f, text: ` ${unit.unit}` }] },
      });
    }
  }

  return out;
}

function edits(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length]![b.length]!;
}

/** The most used word in the feed within two letters of the misspelling, in its usual casing. */
function spellingIn(rows: readonly Row[], field: string, bad: string): { word: string; count: number } | undefined {
  const counts = new Map<string, Map<string, number>>();
  for (const r of rows) {
    for (const w of get(r, field).match(/[\p{L}]{3,}/gu) ?? []) {
      const key = w.toLowerCase();
      const forms = counts.get(key) ?? new Map<string, number>();
      forms.set(w, (forms.get(w) ?? 0) + 1);
      counts.set(key, forms);
    }
  }
  const b = bad.toLowerCase();
  let best: { word: string; count: number } | undefined;
  for (const [key, forms] of counts) {
    if (key === b || key.includes(b) || edits(key, b) > 2) continue;
    const total = [...forms.values()].reduce((x, y) => x + y, 0);
    if (total < 3 || (best && total <= best.count)) continue;
    const form = [...forms.entries()].sort((x, y) => y[1] - x[1])[0]![0];
    best = { word: form, count: total };
  }
  return best;
}

/** The unit other rows use for a number field, or grams for a weight when none shows one. */
function unitIn(rows: readonly Row[], field: string): { unit: string; learned: boolean } | undefined {
  const units = new Map<string, number>();
  for (const r of rows) {
    const m = /^\s*\d+(?:[.,]\d+)?\s*([a-z]{1,3})\s*$/i.exec(get(r, field));
    if (m) units.set(m[1]!.toLowerCase(), (units.get(m[1]!.toLowerCase()) ?? 0) + 1);
  }
  const top = [...units.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top) return { unit: top[0], learned: true };
  return /weight/.test(field) ? { unit: 'g', learned: false } : undefined;
}

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** Proposes rules for the checks that still fail after the current (draft) rules. */
export function suggestRules(input: SuggestInput): SuggestResult {
  const perCheck = input.perCheck ?? 2;
  const enabled = input.rules.filter((r) => (r.status ?? 'published') !== 'disabled').map((r) => ({ ...r, status: 'published' as const }));
  const base = runRules(input.rows, enabled, input.lookups).rows;
  const columns = columnsOf(base);
  const ctx = makeCtx(base);
  const baseFailures = input.checks.map((c) => base.map((r) => test(c.fail_when, r, ctx)));

  const suggestions: Suggestion[] = [];
  const unsolved: SuggestResult['unsolved'] = [];

  input.checks.forEach((check, ci) => {
    const failingIdx = baseFailures[ci]!.flatMap((bad, i) => (bad ? [i] : []));
    if (!failingIdx.length) return;
    const checkId = check.id ?? `chk_${ci + 1}`;
    const failing = failingIdx.map((i) => base[i]!);
    const kept: Suggestion[] = [];

    for (const cand of candidatesFor(check, failing, base, columns)) {
      const lookups = { ...input.lookups, ...(cand.lookups ?? {}) };
      let after: Row[];
      try {
        after = runRules(base, [{ ...cand.rule, order: 1, status: 'published' }], lookups).rows;
      } catch {
        continue;
      }
      if (after.length !== base.length) continue; // suggestions never exclude products
      const actx = makeCtx(after);
      let fixes = 0;
      let breaks = 0;
      input.checks.forEach((c, cj) => {
        after.forEach((r, i) => {
          const was = baseFailures[cj]![i]!;
          const now = test(c.fail_when, r, actx);
          if (cj === ci && was && !now) fixes++;
          if (!was && now) breaks++;
        });
      });
      if (!fixes || breaks) continue;

      const samples: Suggestion['samples'] = [];
      for (const i of failingIdx) {
        if (samples.length >= 3) break;
        const b = base[i]!;
        const a = after[i]!;
        const field = cand.rule.actions.map((x: Action) => ('target' in x ? x.target : '')).find((t) => t && get(a, t) !== get(b, t));
        if (field) samples.push({ id: get(b, 'id'), field, before: head(get(b, field), 120), after: head(get(a, field), 120) });
      }
      const extra = cand.lookups ?? {};
      kept.push({
        id: hash(JSON.stringify([checkId, cand.rule, extra])),
        checkId, check: check.message, field: check.field, severity: check.severity,
        title: cand.title, why: cand.why, confidence: cand.confidence,
        rule: cand.rule, lookups: extra, failing: failingIdx.length, fixes, samples,
      });
    }

    kept.sort((a, b) => Number(a.confidence !== 'high') - Number(b.confidence !== 'high') || b.fixes - a.fixes);
    if (kept.length) suggestions.push(...kept.slice(0, perCheck));
    else unsolved.push({ checkId, check: check.message, field: check.field, failing: failingIdx.length });
  });

  suggestions.sort((a, b) => Number(a.severity !== 'error') - Number(b.severity !== 'error') || b.fixes - a.fixes);
  return { suggestions, unsolved };
}

/** Totals if every suggestion were accepted, for the "what this would do" headline. */
export function totalsWithAll(input: SuggestInput, picked: Suggestion[]) {
  const rules: Rule[] = [...input.rules, ...picked.map((s, i) => ({ ...s.rule, order: 10_000 + i, status: 'published' as const }))];
  const lookups = Object.assign({}, input.lookups, ...picked.map((s) => s.lookups)) as Lookups;
  const rows = runRules(input.rows, rules.filter((r) => (r.status ?? 'published') !== 'disabled').map((r) => ({ ...r, status: 'published' as const })), lookups).rows;
  return runChecks(rows, input.checks).totals;
}
