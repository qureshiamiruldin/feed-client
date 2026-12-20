import { EMPTY_CTX, test } from './conditions.js';
import { escapeRegex, get, num, pyReplacement, pyTitle, regex, tpl } from './text.js';
import { EngineError, type Action, type Lookups, type Row } from './types.js';
import { encodeQs, joinUrl, parseQs, splitUrl } from './url.js';

export const DROPPED = '__dropped';
export const EXCLUDED = '__excluded';

/** Applies one action to the row in place. */
export function act(a: Action, row: Row, lookups: Lookups): void {
  const tgt = 'target' in a ? a.target : undefined;
  const v = tgt ? get(row, tgt) : '';
  switch (a.type) {
    case 'set_value': row[a.target] = tpl(a.value, row); return;
    case 'copy_field': row[a.target] = get(row, a.source); return;
    case 'replace_text': {
      const pat = a.regex ? a.find : escapeRegex(tpl(a.find, row));
      row[a.target] = v.replace(regex(pat, 'gi'), pyReplacement(tpl(a.with, row)));
      return;
    }
    case 'add_start': row[a.target] = tpl(a.text, row) + v; return;
    case 'add_end': row[a.target] = v + tpl(a.text, row); return;
    case 'remove_text':
      row[a.target] = v.replace(regex(escapeRegex(a.find), 'gi'), '').replace(/\s{2,}/g, ' ').trim();
      return;
    case 'tidy':
      row[a.target] = v.replace(/\s{2,}/g, ' ').replace(/\s*,\s*/g, ', ').replace(/^[ ,]+|[ ,]+$/g, '');
      return;
    case 'change_case':
      row[a.target] = a.mode === 'title' ? pyTitle(v) : a.mode === 'upper' ? v.toUpperCase() : v.toLowerCase();
      return;
    case 'extract': {
      const m = regex(a.pattern, 'i').exec(get(row, a.source));
      row[a.target] = m ? (m[1] ?? '') : (a.default ?? '');
      return;
    }
    case 'lookup': {
      const table = lookups[a.table];
      if (!table) throw new EngineError(`unknown lookup table ${a.table}`);
      const key = get(row, a.source ?? a.target).trim().toLowerCase();
      const hit = Object.entries(table).findLast(([k]) => k.toLowerCase() === key);
      row[a.target] = hit ? hit[1] : (a.default ?? v);
      return;
    }
    case 'first_match': {
      const text = get(row, a.source).toLowerCase();
      const hit = a.list.find(([word]) => text.includes(word.toLowerCase()));
      row[a.target] = hit ? hit[1] : (a.default ?? v);
      return;
    }
    case 'list_edit': {
      const sep = a.sep ?? ',';
      const items = v.split(sep).map((i) => i.trim()).filter(Boolean);
      row[a.target] = items.filter((item) => test(a.keep_when, { item, ...row }, EMPTY_CTX)).join(sep);
      return;
    }
    case 'url_edit': {
      const u = splitUrl(v);
      const q = parseQs(u.query);
      if (a.remove_fragment) u.fragment = '';
      for (const [k, val] of Object.entries(a.set_params ?? {})) q.set(k, tpl(val, row));
      for (const k of a.remove_params ?? []) q.delete(k);
      row[a.target] = joinUrl({ ...u, query: encodeQs(q) });
      return;
    }
    case 'number_format': {
      const n = num(v);
      if (n !== null) row[a.target] = n.toFixed(a.decimals ?? 2) + (a.unit ?? '');
      return;
    }
    case 'calculate': {
      const n = num(v);
      if (n !== null) row[a.target] = (n * (a.multiply ?? 1) + (a.add ?? 0)).toFixed(a.decimals ?? 2);
      return;
    }
    case 'drop_field': {
      delete row[a.target];
      let dropped = row[DROPPED] as Set<string> | undefined;
      if (!dropped) row[DROPPED] = dropped = new Set<string>();
      dropped.add(a.target);
      return;
    }
    case 'exclude_row': row[EXCLUDED] = true; return;
    default: throw new EngineError(`unknown action ${(a as { type: string }).type}`);
  }
}
