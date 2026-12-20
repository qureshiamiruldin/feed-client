import type { ErrorDetail } from '../../../common/errors.js';
import type { Action, Condition, Lookups, Rule } from './types.js';

const OPS = new Set([
  'is_empty', 'is_not_empty', 'equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with',
  'matches_regex', 'not_matches_regex', 'in_list', 'not_in_list', 'longer_than', 'shorter_than',
  'greater_than', 'less_than', 'is_duplicate', 'differs_from',
]);
const NUMERIC_OPS = new Set(['longer_than', 'shorter_than', 'greater_than', 'less_than']);
const LIST_OPS = new Set(['in_list', 'not_in_list']);
const NO_VALUE_OPS = new Set(['is_empty', 'is_not_empty', 'is_duplicate', 'differs_from']);
const FIELD = /^[a-z0-9_]{1,64}$/;

/** Required string inputs per action type (besides `target`). */
const ACTION_FIELDS: Record<Action['type'], string[]> = {
  set_value: ['value'], copy_field: ['source'], replace_text: ['find', 'with'], add_start: ['text'], add_end: ['text'],
  remove_text: ['find'], tidy: [], change_case: ['mode'], extract: ['source', 'pattern'], lookup: ['table'],
  first_match: ['source'], list_edit: [], url_edit: [], number_format: [], calculate: [], exclude_row: [], drop_field: [],
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkRegex(pattern: unknown, path: string, out: ErrorDetail[]) {
  if (typeof pattern !== 'string' || pattern.length > 500) return out.push({ path, message: 'must be a pattern of at most 500 characters' });
  try { new RegExp(pattern); } catch { out.push({ path, message: 'is not a valid regular expression' }); }
  return undefined;
}

function checkCondition(c: unknown, path: string, out: ErrorDetail[], depth = 0): void {
  if (depth > 4) { out.push({ path, message: 'is nested too deeply (max 4 levels)' }); return; }
  if (!isObj(c)) { out.push({ path, message: 'must be a condition object' }); return; }
  for (const key of ['all', 'any'] as const) {
    if (key in c) {
      const list = c[key];
      if (!Array.isArray(list) || list.length === 0 || list.length > 50) out.push({ path: `${path}/${key}`, message: 'must list 1 to 50 conditions' });
      else list.forEach((x, i) => checkCondition(x, `${path}/${key}/${i}`, out, depth + 1));
      return;
    }
  }
  if ('not' in c) { checkCondition(c['not'], `${path}/not`, out, depth + 1); return; }
  if (typeof c['field'] !== 'string' || !FIELD.test(c['field'])) out.push({ path: `${path}/field`, message: 'must be a field name (a-z, 0-9, _)' });
  const op = c['op'];
  if (typeof op !== 'string' || !OPS.has(op)) { out.push({ path: `${path}/op`, message: 'is not a known operator' }); return; }
  const v = c['value'];
  if (NUMERIC_OPS.has(op) && !(typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))))) {
    out.push({ path: `${path}/value`, message: 'must be a number' });
  } else if (LIST_OPS.has(op) && !(Array.isArray(v) && v.every((x) => typeof x === 'string') && v.length <= 500)) {
    out.push({ path: `${path}/value`, message: 'must be a list of words' });
  } else if (op === 'differs_from' && (typeof c['other'] !== 'string' || !FIELD.test(c['other']))) {
    out.push({ path: `${path}/other`, message: 'must name the other field' });
  } else if (!NO_VALUE_OPS.has(op) && !NUMERIC_OPS.has(op) && !LIST_OPS.has(op) && typeof v !== 'string') {
    out.push({ path: `${path}/value`, message: 'must be text' });
  }
  if ((op === 'matches_regex' || op === 'not_matches_regex') && typeof v === 'string' && !v.includes('{')) checkRegex(v, `${path}/value`, out);
  if (c['ignore_case'] !== undefined && typeof c['ignore_case'] !== 'boolean') out.push({ path: `${path}/ignore_case`, message: 'must be true or false' });
}

function checkAction(a: unknown, path: string, lookups: Lookups, out: ErrorDetail[]): void {
  if (!isObj(a) || typeof a['type'] !== 'string' || !(a['type'] in ACTION_FIELDS)) { out.push({ path: `${path}/type`, message: 'is not a known action' }); return; }
  const type = a['type'] as Action['type'];
  if (type !== 'exclude_row' && (typeof a['target'] !== 'string' || !FIELD.test(a['target']))) out.push({ path: `${path}/target`, message: 'must be a field name (a-z, 0-9, _)' });
  for (const f of ACTION_FIELDS[type]) {
    if (typeof a[f] !== 'string') out.push({ path: `${path}/${f}`, message: 'is required' });
  }
  if (type === 'copy_field' || type === 'extract' || type === 'first_match') {
    if (typeof a['source'] === 'string' && !FIELD.test(a['source'])) out.push({ path: `${path}/source`, message: 'must be a field name' });
  }
  if (type === 'change_case' && !['title', 'upper', 'lower'].includes(String(a['mode']))) out.push({ path: `${path}/mode`, message: 'must be title, upper or lower' });
  if (type === 'replace_text' && a['regex'] === true) checkRegex(a['find'], `${path}/find`, out);
  if (type === 'extract') checkRegex(a['pattern'], `${path}/pattern`, out);
  if (type === 'lookup' && typeof a['table'] === 'string' && !(a['table'] in lookups)) out.push({ path: `${path}/table`, message: `lookup table "${a['table']}" does not exist` });
  if (type === 'first_match' && !(Array.isArray(a['list']) && a['list'].every((p) => Array.isArray(p) && p.length === 2 && p.every((s) => typeof s === 'string')))) {
    out.push({ path: `${path}/list`, message: 'must be a list of [word, value] pairs' });
  }
  if (type === 'list_edit') checkCondition(a['keep_when'], `${path}/keep_when`, out);
  if (type === 'url_edit' && a['set_params'] !== undefined && !(isObj(a['set_params']) && Object.values(a['set_params']).every((v) => typeof v === 'string'))) {
    out.push({ path: `${path}/set_params`, message: 'must map parameter names to text' });
  }
  for (const n of ['decimals', 'multiply', 'add'] as const) {
    if (a[n] !== undefined && typeof a[n] !== 'number') out.push({ path: `${path}/${n}`, message: 'must be a number' });
  }
}

/** Structural check of a rule set before it is saved or run. Returns problems; empty means valid. */
export function validateRuleSet(rules: unknown, lookups: unknown): ErrorDetail[] {
  const out: ErrorDetail[] = [];
  if (!isObj(lookups) || Object.keys(lookups).length > 50) out.push({ path: '/lookups', message: 'must map table names to tables (max 50)' });
  else {
    for (const [name, table] of Object.entries(lookups)) {
      if (!FIELD.test(name)) out.push({ path: `/lookups/${name}`, message: 'table name must use a-z, 0-9, _' });
      if (!isObj(table) || Object.keys(table).length > 5000 || !Object.values(table).every((v) => typeof v === 'string')) {
        out.push({ path: `/lookups/${name}`, message: 'must map text to text (max 5,000 rows)' });
      }
    }
  }
  const tables = isObj(lookups) ? (lookups as Lookups) : {};
  if (!Array.isArray(rules) || rules.length > 200) { out.push({ path: '/rules', message: 'must be a list of at most 200 rules' }); return out; }
  rules.forEach((r: unknown, i) => {
    const p = `/rules/${i}`;
    if (!isObj(r)) { out.push({ path: p, message: 'must be a rule object' }); return; }
    if (typeof r['name'] !== 'string' || !r['name'].trim() || r['name'].length > 150) out.push({ path: `${p}/name`, message: 'must be 1 to 150 characters' });
    if (typeof r['order'] !== 'number' || !Number.isFinite(r['order'])) out.push({ path: `${p}/order`, message: 'must be a number' });
    if (r['status'] !== undefined && !['draft', 'published', 'disabled'].includes(String(r['status']))) out.push({ path: `${p}/status`, message: 'must be published or disabled' });
    if (r['condition'] !== null && r['condition'] !== undefined) checkCondition(r['condition'], `${p}/condition`, out);
    if (!Array.isArray(r['actions']) || r['actions'].length === 0 || r['actions'].length > 50) out.push({ path: `${p}/actions`, message: 'must list 1 to 50 actions' });
    else (r['actions'] as unknown[]).forEach((a, j) => checkAction(a, `${p}/actions/${j}`, tables, out));
    if (r['expected_count'] !== undefined && r['expected_count'] !== null && typeof r['expected_count'] !== 'number') out.push({ path: `${p}/expected_count`, message: 'must be a number' });
  });
  return out.slice(0, 50);
}

/** Copies only known keys so stored rules stay clean. Call after validateRuleSet passed. */
export function normalizeRules(rules: Rule[]): Rule[] {
  return rules.map((r, i) => ({
    ...(r.id ? { id: r.id } : { id: `r_${Date.now().toString(36)}_${i}` }),
    name: r.name.trim(),
    order: r.order,
    status: r.status === 'disabled' ? 'disabled' : 'published',
    condition: (r.condition ?? null) as Condition | null,
    actions: r.actions,
    ...(typeof r.expected_count === 'number' ? { expected_count: r.expected_count } : {}),
  }));
}
