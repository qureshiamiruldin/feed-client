import type { Row } from './types.js';

/** Python `str(row.get(k, "") or "")`. */
export const get = (row: Row, key: string): string => {
  const v = row[key];
  return v === undefined || v === null || v === '' || v === false ? '' : String(v);
};

/** "{brand} {title}" -> values from row. */
export const tpl = (text: unknown, row: Row): string =>
  String(text).replace(/\{([a-z0-9_]+)\}/g, (_m, name: string) => get(row, name));

/** Leading number of a value ("3.75 kg" -> 3.75), else null. */
export const num = (v: unknown): number | null => {
  const m = /^\s*(-?\d+(?:\.\d+)?)/.exec(v === undefined || v === null ? '' : String(v));
  return m ? Number(m[1]) : null;
};

/** "item group id" -> "item_group_id". */
export const norm = (name: string): string =>
  name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

export const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

const regexCache = new Map<string, RegExp>();
/** Compiled (and cached) regex; throws EngineError-friendly SyntaxError on bad patterns. */
export function regex(pattern: string, flags: string): RegExp {
  const key = `${flags}/${pattern}`;
  let re = regexCache.get(key);
  if (!re) {
    re = new RegExp(pattern, flags);
    if (regexCache.size > 500) regexCache.clear();
    regexCache.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}

/** Python re.sub replacement-string semantics: \1, \g<1>, \g<name>, \\ and \n escapes. */
export function pyReplacement(template: string) {
  return (match: string, ...args: unknown[]): string => {
    const hasNamed = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
    const groups = args.slice(0, hasNamed ? -3 : -2) as (string | undefined)[];
    const named = (hasNamed ? args[args.length - 1] : {}) as Record<string, string | undefined>;
    const group = (ref: string) => (ref === '0' ? match : /^\d+$/.test(ref) ? groups[Number(ref) - 1] : named[ref]) ?? '';
    return template.replace(/\\(g<([^>]+)>|\d{1,2}|.)/g, (_m, esc: string, gname?: string) => {
      if (gname !== undefined) return group(gname);
      if (/^\d+$/.test(esc)) return group(esc);
      switch (esc) {
        case 'n': return '\n';
        case 't': return '\t';
        case 'r': return '\r';
        case '\\': return '\\';
        default: return `\\${esc}`;
      }
    });
  };
}

/** Python str.title(): upper-case the first cased letter of each run of letters. */
export function pyTitle(s: string): string {
  let out = '';
  let prevCased = false;
  for (const ch of s) {
    const cased = ch.toLowerCase() !== ch.toUpperCase();
    out += cased ? (prevCased ? ch.toLowerCase() : ch.toUpperCase()) : ch;
    prevCased = cased;
  }
  return out;
}

/** Python round(x, 1), including round-half-to-even on exact ties. */
export function pyRound1(x: number): number {
  // toFixed rounds the exact binary value correctly but breaks exact ties upwards; Python breaks them to even.
  if (/^-?\d+\.\d50{23}$/.test(x.toFixed(25))) {
    const t = Math.floor(Math.abs(x) * 10);
    return (Math.sign(x) * (t % 2 === 0 ? t : t + 1)) / 10;
  }
  return Number(x.toFixed(1));
}

/** First n code points (Python slicing, not UTF-16 units). */
export const head = (s: string, n: number): string => Array.from(s).slice(0, n).join('');
