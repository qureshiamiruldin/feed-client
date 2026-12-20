import { get, regex, tpl, num } from './text.js';
import { EngineError, type Condition, type Leaf, type Row } from './types.js';

/** Per-rule context: value counts per field (for is_duplicate), computed lazily from the rows as they were before the rule. */
export interface Ctx {
  count(field: string, value: string): number;
}

export function makeCtx(rows: readonly Row[]): Ctx {
  const counts = new Map<string, Map<string, number>>();
  return {
    count(field, value) {
      let c = counts.get(field);
      if (!c) {
        c = new Map();
        for (const r of rows) {
          const v = get(r, field);
          c.set(v, (c.get(v) ?? 0) + 1);
        }
        counts.set(field, c);
      }
      return c.get(value) ?? 0;
    },
  };
}

export const EMPTY_CTX: Ctx = { count: () => 0 };

function leaf(c: Leaf, row: Row, ctx: Ctx): boolean {
  const v = get(row, c.field);
  const raw = c.value;
  const x = typeof raw === 'string' ? tpl(raw, row) : raw;
  const ic = c.ignore_case ?? true;
  const lower = ic && typeof x === 'string';
  const a = lower ? v.toLowerCase() : v;
  const b = lower ? (x as string).toLowerCase() : x;
  const xs = () => String(x ?? '');
  switch (c.op) {
    case 'is_empty': return v.trim() === '';
    case 'is_not_empty': return v.trim() !== '';
    case 'equals': return a === b;
    case 'not_equals': return a !== b;
    case 'contains': return a.includes(String(b ?? ''));
    case 'not_contains': return !a.includes(String(b ?? ''));
    case 'starts_with': return a.startsWith(String(b ?? ''));
    case 'ends_with': return a.endsWith(String(b ?? ''));
    case 'matches_regex': return regex(xs(), ic ? 'i' : '').test(v);
    case 'not_matches_regex': return !regex(xs(), ic ? 'i' : '').test(v);
    case 'in_list':
    case 'not_in_list': {
      const list = Array.isArray(x) ? x : Array.from(xs());
      const hit = list.some((i) => String(i).toLowerCase() === v.toLowerCase());
      return c.op === 'in_list' ? hit : !hit;
    }
    case 'longer_than': return Array.from(v).length > Math.trunc(Number(x));
    case 'shorter_than': return Array.from(v).length < Math.trunc(Number(x));
    case 'greater_than':
    case 'less_than': {
      const n = num(v);
      return n !== null && (c.op === 'greater_than' ? n > Number(x) : n < Number(x));
    }
    case 'is_duplicate': return v !== '' && ctx.count(c.field, v) > 1;
    case 'differs_from': return a !== get(row, c.other ?? '').toLowerCase();
    default: throw new EngineError(`unknown op ${(c as { op: string }).op}`);
  }
}

/** True when the row matches. A null condition matches every row ("Always"). */
export function test(cond: Condition | null | undefined, row: Row, ctx: Ctx): boolean {
  if (!cond) return true;
  if ('all' in cond) return cond.all.every((c) => test(c, row, ctx));
  if ('any' in cond) return cond.any.some((c) => test(c, row, ctx));
  if ('not' in cond) return !test(cond.not, row, ctx);
  return leaf(cond, row, ctx);
}
