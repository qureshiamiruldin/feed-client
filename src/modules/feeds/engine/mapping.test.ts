import { describe, expect, it } from 'vitest';
import { applyMapping, mappedColumns, missingRequired, suggestMapping, validateMapping } from './mapping.js';

const fields = (cols: string[], rows = []) => Object.fromEntries(suggestMapping(cols, rows).map((s) => [s.column, s.field]));

describe('suggestMapping', () => {
  it('maps common client column names to Google fields', () => {
    expect(fields(['sku', 'product_name', 'long_description', 'product_url', 'main_image', 'rrp', 'special_price', 'stock_status', 'manufacturer', 'ean', 'colour', 'category'])).toEqual({
      sku: 'id', product_name: 'title', long_description: 'description', product_url: 'link', main_image: 'image_link', rrp: 'price',
      special_price: 'sale_price', stock_status: 'availability', manufacturer: 'brand', ean: 'gtin', colour: 'color', category: 'product_type',
    });
  });

  it('keeps Google names as they are and never maps two columns to one field', () => {
    const s = suggestMapping(['id', 'sku', 'title', 'name']);
    expect(s).toEqual([{ column: 'id', field: 'id', match: 'exact' }, { column: 'title', field: 'title', match: 'exact' }]);
  });

  it('accepts g: prefixes and partial names, checking values where the shape is clear', () => {
    const rows = [{ g_id: '1', primary_product_image_link: 'https://x/1.jpg', barcode_value: 'n/a' }];
    expect(fields(['g:id', 'primary_product_image_link', 'barcode_value'], rows as never)).toEqual({ 'g:id': 'id', primary_product_image_link: 'image_link' });
  });

  it('suggests nothing for unrelated columns', () => {
    expect(suggestMapping(['warehouse_bin', 'internal_notes'])).toEqual([]);
  });
});

describe('applyMapping', () => {
  it('renames mapped columns and keeps the rest', () => {
    const rows = [{ sku: 'A1', product_name: 'Ring', notes: 'x' }];
    expect(applyMapping(rows, { sku: 'id', product_name: 'title' })).toEqual([{ id: 'A1', title: 'Ring', notes: 'x' }]);
  });

  it('never blanks a value the file already had in the target column', () => {
    const rows = [{ title: 'Old', product_name: '' }, { title: 'Old', product_name: 'New' }];
    expect(applyMapping(rows, { product_name: 'title' })).toEqual([{ title: 'Old' }, { title: 'New' }]);
  });

  it('returns the same rows when nothing changes', () => {
    const rows = [{ id: '1' }];
    expect(applyMapping(rows, { id: 'id' })).toBe(rows);
  });
});

describe('validateMapping and helpers', () => {
  it('reports unknown columns and two columns on one field', () => {
    const p = validateMapping({ sku: 'id', code: 'id', ghost: 'title' }, ['sku', 'code']);
    expect(p.map((x) => x.message)).toEqual(['"sku" and "code" are both mapped to id. Map only one of them.', '"ghost" is not a column in the uploaded file.']);
  });

  it('lists the mapped columns and the required fields still missing', () => {
    expect(mappedColumns(['sku', 'title', 'x'], { sku: 'id' })).toEqual(['id', 'title', 'x']);
    expect(missingRequired(['sku', 'title'], { sku: 'id' }).map((f) => f.field)).toEqual(['description', 'link', 'image_link', 'price', 'availability']);
  });
});
