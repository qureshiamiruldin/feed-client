/** Rule and check formats: the contract in FRONTEND_SPEC.md section 5 (same as feedengine.py). */
export type Op =
  | 'is_empty' | 'is_not_empty' | 'equals' | 'not_equals' | 'contains' | 'not_contains'
  | 'starts_with' | 'ends_with' | 'matches_regex' | 'not_matches_regex' | 'in_list' | 'not_in_list'
  | 'longer_than' | 'shorter_than' | 'greater_than' | 'less_than' | 'is_duplicate' | 'differs_from';

export interface Leaf {
  field: string;
  op: Op;
  value?: string | number | string[];
  other?: string;
  ignore_case?: boolean;
}
export type Condition = { all: Condition[] } | { any: Condition[] } | { not: Condition } | Leaf;

export type Action =
  | { type: 'set_value'; target: string; value: string }
  | { type: 'copy_field'; target: string; source: string }
  | { type: 'replace_text'; target: string; find: string; with: string; regex?: boolean }
  | { type: 'add_start' | 'add_end'; target: string; text: string }
  | { type: 'remove_text'; target: string; find: string }
  | { type: 'tidy'; target: string }
  | { type: 'change_case'; target: string; mode: 'title' | 'upper' | 'lower' }
  | { type: 'extract'; target: string; source: string; pattern: string; default?: string }
  | { type: 'lookup'; target: string; source?: string; table: string; default?: string }
  | { type: 'first_match'; target: string; source: string; list: [string, string][]; default?: string }
  | { type: 'list_edit'; target: string; sep?: string; keep_when: Condition }
  | { type: 'url_edit'; target: string; remove_fragment?: boolean; set_params?: Record<string, string>; remove_params?: string[] }
  | { type: 'number_format'; target: string; decimals?: number; unit?: string }
  | { type: 'calculate'; target: string; multiply?: number; add?: number; decimals?: number }
  | { type: 'exclude_row' }
  | { type: 'drop_field'; target: string };

export interface Rule {
  id?: string;
  name: string;
  order: number;
  status?: 'draft' | 'published' | 'disabled';
  condition: Condition | null;
  actions: Action[];
  expected_count?: number;
}

export interface Check {
  id?: string;
  field: string;
  severity: 'error' | 'warning';
  message: string;
  fail_when: Condition;
}

export type Lookups = Record<string, Record<string, string>>;

export interface FeedSpec {
  lookups: Lookups;
  checks: Check[];
  rules: Rule[];
}

/** A feed row: field -> string value, plus internal "__" markers while rules run. */
export type Row = Record<string, unknown>;

export class EngineError extends Error {
  override name = 'EngineError';
}
