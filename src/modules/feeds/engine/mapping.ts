import { norm } from './text.js';
import type { Row } from './types.js';

/**
 * Column mapping: match a client's own column names ("Product Name", "SKU") to the
 * Google Shopping fields the checks and rules use ("title", "id").
 *
 * A mapping is `{ <file column>: <google field> }`, both already normalised the way the
 * upload parser names columns ("Product Name" -> "product_name").
 */
export type ColumnMap = Record<string, string>;

export interface GoogleField {
  field: string;
  label: string;
  required: boolean;
  /** Other names clients use for it, in normalised form. */
  aliases: string[];
}

export const GOOGLE_FIELDS: GoogleField[] = [
  { field: 'id', label: 'ID', required: true, aliases: ['sku', 'product_id', 'item_id', 'offer_id', 'variant_sku', 'article_number', 'product_code', 'item_number', 'unique_id', 'variant_id', 'code'] },
  { field: 'title', label: 'Title', required: true, aliases: ['name', 'product_name', 'product_title', 'item_name', 'item_title', 'heading'] },
  { field: 'description', label: 'Description', required: true, aliases: ['desc', 'product_description', 'long_description', 'body', 'body_html', 'details', 'item_description'] },
  { field: 'link', label: 'Product page link', required: true, aliases: ['url', 'product_url', 'product_link', 'page_url', 'landing_page', 'web_url', 'item_url'] },
  { field: 'image_link', label: 'Image link', required: true, aliases: ['image', 'image_url', 'main_image', 'main_image_url', 'picture', 'photo', 'img', 'img_url', 'primary_image', 'image_src', 'thumbnail'] },
  { field: 'additional_image_link', label: 'More images', required: false, aliases: ['additional_images', 'additional_image_url', 'extra_images', 'other_images', 'images', 'gallery', 'image_2'] },
  { field: 'price', label: 'Price', required: true, aliases: ['regular_price', 'list_price', 'rrp', 'msrp', 'retail_price', 'unit_price', 'cost', 'amount', 'original_price', 'base_price'] },
  { field: 'sale_price', label: 'Sale price', required: false, aliases: ['special_price', 'discount_price', 'offer_price', 'promo_price', 'discounted_price', 'reduced_price'] },
  { field: 'availability', label: 'Availability', required: true, aliases: ['stock', 'stock_status', 'in_stock', 'inventory_status', 'stock_availability', 'available'] },
  { field: 'brand', label: 'Brand', required: false, aliases: ['manufacturer', 'make', 'vendor', 'brand_name', 'designer', 'label'] },
  { field: 'gtin', label: 'GTIN (barcode)', required: false, aliases: ['ean', 'upc', 'barcode', 'isbn', 'ean13', 'upc_code', 'ean_code', 'jan', 'gtin13', 'gtin14', 'gtin12', 'gtin8'] },
  { field: 'mpn', label: 'MPN', required: false, aliases: ['manufacturer_part_number', 'part_number', 'model_number', 'model', 'mfr_part_number', 'style_number'] },
  { field: 'condition', label: 'Condition', required: false, aliases: ['item_condition', 'product_condition', 'state'] },
  { field: 'google_product_category', label: 'Google category', required: false, aliases: ['google_category', 'gpc', 'google_taxonomy', 'google_product_category_id', 'taxonomy'] },
  { field: 'product_type', label: 'Product type', required: false, aliases: ['category', 'categories', 'product_category', 'type', 'department', 'category_path', 'breadcrumb', 'collection'] },
  { field: 'item_group_id', label: 'Variant group', required: false, aliases: ['parent_id', 'parent_sku', 'group_id', 'master_id', 'style_id', 'product_group', 'parent'] },
  { field: 'color', label: 'Colour', required: false, aliases: ['colour', 'colours', 'colors', 'color_name', 'colour_name'] },
  { field: 'size', label: 'Size', required: false, aliases: ['sizes', 'size_name', 'dimension'] },
  { field: 'gender', label: 'Gender', required: false, aliases: ['sex', 'target_gender'] },
  { field: 'age_group', label: 'Age group', required: false, aliases: ['age', 'target_age', 'age_range'] },
  { field: 'material', label: 'Material', required: false, aliases: ['fabric', 'materials', 'composition', 'metal'] },
  { field: 'pattern', label: 'Pattern', required: false, aliases: ['print', 'design'] },
  { field: 'shipping', label: 'Shipping', required: false, aliases: ['shipping_cost', 'delivery', 'delivery_cost', 'shipping_price', 'postage'] },
  { field: 'shipping_weight', label: 'Shipping weight', required: false, aliases: ['weight', 'product_weight', 'item_weight'] },
  { field: 'identifier_exists', label: 'Identifier exists', required: false, aliases: [] },
  { field: 'mobile_link', label: 'Mobile link', required: false, aliases: ['mobile_url'] },
  { field: 'custom_label_0', label: 'Custom label 0', required: false, aliases: ['label_0', 'custom_0'] },
  { field: 'custom_label_1', label: 'Custom label 1', required: false, aliases: ['label_1', 'custom_1'] },
  { field: 'custom_label_2', label: 'Custom label 2', required: false, aliases: ['label_2', 'custom_2'] },
  { field: 'custom_label_3', label: 'Custom label 3', required: false, aliases: ['label_3', 'custom_3'] },
  { field: 'custom_label_4', label: 'Custom label 4', required: false, aliases: ['label_4', 'custom_4'] },
];

const FIELD_NAMES = new Set(GOOGLE_FIELDS.map((f) => f.field));

export interface MappingSuggestion {
  column: string;
  field: string;
  /** exact: already the Google name. alias: a known other name. partial: name contains one. */
  match: 'exact' | 'alias' | 'partial';
}

const strip = (s: string) => norm(s.replace(/^\s*g:/i, ''));

/**
 * Suggest a Google field for each file column. A field is suggested for one column at most:
 * exact names win over aliases, aliases over partial matches, and earlier columns win ties.
 * Columns already named like a Google field map to themselves and are never re-targeted.
 */
export function suggestMapping(columns: string[], sampleRows: Row[] = []): MappingSuggestion[] {
  const cols = columns.map(strip);
  const taken = new Set<string>();
  const used = new Set<number>();
  const out: MappingSuggestion[] = [];
  const claim = (i: number, field: string, match: MappingSuggestion['match']) => {
    taken.add(field);
    used.add(i);
    out.push({ column: columns[i]!, field, match });
  };

  // 1. exact Google names
  cols.forEach((c, i) => { if (FIELD_NAMES.has(c) && !taken.has(c)) claim(i, c, 'exact'); });

  // 2. known aliases
  for (const f of GOOGLE_FIELDS) {
    if (taken.has(f.field)) continue;
    const i = cols.findIndex((c, idx) => !used.has(idx) && f.aliases.includes(c));
    if (i >= 0) claim(i, f.field, 'alias');
  }

  // 3. partial: the column name contains the field or an alias as whole words
  // ("main_product_image_url"). The longest matching name wins, so image_link beats link.
  const candidates: { i: number; field: string; len: number }[] = [];
  cols.forEach((c, i) => {
    if (used.has(i)) return;
    for (const f of GOOGLE_FIELDS) {
      for (const n of [f.field, ...f.aliases]) {
        if (n.length >= 3 && `_${c}_`.includes(`_${n}_`) && looksLike(f.field, columns[i]!, sampleRows)) candidates.push({ i, field: f.field, len: n.length });
      }
    }
  });
  candidates.sort((x, y) => y.len - x.len || x.i - y.i);
  for (const c of candidates) if (!used.has(c.i) && !taken.has(c.field)) claim(c.i, c.field, 'partial');

  return out.sort((a, b) => columns.indexOf(a.column) - columns.indexOf(b.column));
}

/** Guards the loose partial matches with a look at the values, where a field has a clear shape. */
function looksLike(field: string, column: string, rows: Row[]): boolean {
  const values = rows.map((r) => String(r[strip(column)] ?? r[column] ?? '')).filter((v) => v !== '').slice(0, 20);
  if (values.length === 0) return true;
  const share = (test: (v: string) => boolean) => values.filter(test).length / values.length >= 0.6;
  switch (field) {
    case 'link':
    case 'image_link':
    case 'mobile_link':
      return share((v) => /^https?:\/\//i.test(v));
    case 'price':
    case 'sale_price':
      return share((v) => /\d/.test(v));
    case 'gtin':
      return share((v) => /^\d{8,14}$/.test(v.replace(/\s/g, '')));
    default:
      return true;
  }
}

export interface MappingProblem { column?: string; field?: string; message: string }

/** Checks a mapping against the file's columns before it is saved. */
export function validateMapping(map: ColumnMap, columns: string[]): MappingProblem[] {
  const problems: MappingProblem[] = [];
  const cols = new Set(columns);
  const targets = new Map<string, string>();
  for (const [column, field] of Object.entries(map)) {
    if (!cols.has(column)) problems.push({ column, message: `"${column}" is not a column in the uploaded file.` });
    const f = norm(field);
    if (!f) { problems.push({ column, message: `Choose a field for "${column}".` }); continue; }
    const other = targets.get(f);
    if (other) problems.push({ column, field: f, message: `"${other}" and "${column}" are both mapped to ${f}. Map only one of them.` });
    targets.set(f, column);
  }
  return problems;
}

/**
 * Renames columns on every row. Unmapped columns are kept as they are. When a mapped
 * column's target already exists in the file, the mapped value wins only where it is not
 * empty, so mapping never blanks out data the file already had.
 */
export function applyMapping(rows: Row[], map: ColumnMap): Row[] {
  const pairs = Object.entries(map).map(([column, field]) => [column, norm(field)] as const).filter(([c, f]) => f && c !== f);
  if (pairs.length === 0) return rows;
  const sources = new Set(pairs.map(([c]) => c));
  return rows.map((row) => {
    const out: Row = {};
    for (const [k, v] of Object.entries(row)) if (!sources.has(k)) out[k] = v;
    for (const [column, field] of pairs) {
      const v = row[column];
      if (v === undefined) continue;
      if (v !== '' || out[field] === undefined) out[field] = v;
    }
    return out;
  });
}

/** The columns a mapped file will have: what the audit and the rule editor should offer. */
export function mappedColumns(columns: string[], map: ColumnMap): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of columns) {
    const name = map[c] ? norm(map[c]!) || c : c;
    if (!seen.has(name)) { seen.add(name); out.push(name); }
  }
  return out;
}

/** Google fields the checks need that no column provides, after mapping. */
export function missingRequired(columns: string[], map: ColumnMap): GoogleField[] {
  const have = new Set(mappedColumns(columns, map));
  return GOOGLE_FIELDS.filter((f) => f.required && !have.has(f.field));
}

/**
 * The mapping to use for a newly uploaded file: the saved one (for columns the file still has),
 * plus suggestions for columns and fields it does not cover yet.
 */
export function mergeMapping(saved: ColumnMap, columns: string[], sampleRows: Row[] = []): { map: ColumnMap; added: MappingSuggestion[] } {
  const map: ColumnMap = {};
  for (const [c, f] of Object.entries(saved)) if (columns.includes(c) && f) map[c] = f;
  const taken = new Set([...Object.values(map), ...columns.filter((c) => FIELD_NAMES.has(c) && !map[c])]);
  const added: MappingSuggestion[] = [];
  for (const s of suggestMapping(columns, sampleRows)) {
    if (s.match === 'exact' || map[s.column] || taken.has(s.field)) continue;
    map[s.column] = s.field;
    taken.add(s.field);
    added.push(s);
  }
  return { map, added };
}

/** The column that will become id under this mapping, if any. */
export function idColumnOf(columns: string[], map: ColumnMap): string | null {
  const mapped = Object.entries(map).find(([c, f]) => norm(f) === 'id' && columns.includes(c));
  if (mapped) return mapped[0];
  return columns.includes('id') && !map['id'] ? 'id' : null;
}
