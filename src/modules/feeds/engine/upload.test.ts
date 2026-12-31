import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadCsv } from './csv.js';
import { parseUpload, UploadProblem } from './upload.js';

const LIMITS = { maxRows: 100_000, maxColumns: 300 };
const enc = (s: string) => new TextEncoder().encode(s);
const parse = (s: string | Uint8Array) => parseUpload(typeof s === 'string' ? enc(s) : s, LIMITS);
const problems = (s: string | Uint8Array) => {
  try { parse(s); } catch (e) { if (e instanceof UploadProblem) return e.problems.join(' '); throw e; }
  throw new Error('expected a problem');
};

describe('parseUpload', () => {
  it('reads the Lenora feed exactly like the engine loader', () => {
    const bytes = readFileSync(new URL('../../../../data/feeds/feed_lenora_gs_uk/products.csv', import.meta.url));
    const r = parse(bytes);
    expect(r.rows).toEqual(loadCsv(bytes));
    expect(r.rows).toHaveLength(1794);
    expect(r.encoding).toBe('utf-8');
  });

  it('handles BOM, CRLF, quoted commas, quotes and newlines inside quotes', () => {
    const r = parse('\uFEFFid,title,price\r\n1,"Ring, gold","10 GBP"\r\n2,"He said ""hi""","line\nbreak"\r\n');
    expect(r.columns).toEqual(['id', 'title', 'price']);
    expect(r.rows).toEqual([{ id: '1', title: 'Ring, gold', price: '10 GBP' }, { id: '2', title: 'He said "hi"', price: 'line\nbreak' }]);
    expect(r.warnings).toEqual([]);
  });

  it('detects tab, semicolon and pipe separators', () => {
    expect(parse('id\ttitle\n1\tA').rows[0]).toEqual({ id: '1', title: 'A' });
    expect(parse('id;title;price\n1;A;"1,50 EUR"').rows[0]).toEqual({ id: '1', title: 'A', price: '1,50 EUR' });
    expect(parse('id|title\n1|A').delimiter).toBe('|');
  });

  it('normalises headers: case, spaces and Google "g:" prefixes', () => {
    expect(parse('g:id,Title,Image Link,g:google_product_category\n1,a,b,c').columns).toEqual(['id', 'title', 'image_link', 'google_product_category']);
  });

  it('reads Windows-1252 (Excel "CSV") and UTF-16 ("Unicode text") files', () => {
    const cp1252 = Uint8Array.from([...enc('id,title\n1,'), 0xa3, 0x35, 0x20, 0x63, 0x61, 0x66, 0xe9]); // "£5 café"
    const r = parse(cp1252);
    expect(r.encoding).toBe('windows-1252');
    expect(r.rows[0]!['title']).toBe('£5 café');
    expect(r.warnings.join(' ')).toMatch(/Windows/);

    const text = 'id\ttitle\n1\t£5 café';
    const u16 = new Uint8Array(2 + text.length * 2);
    u16.set([0xff, 0xfe]);
    for (let i = 0; i < text.length; i++) { u16[2 + i * 2] = text.charCodeAt(i) & 0xff; u16[3 + i * 2] = text.charCodeAt(i) >> 8; }
    expect(parse(u16).rows[0]).toEqual({ id: '1', title: '£5 café' });
  });

  it('drops empty trailing header columns from Excel but rejects unnamed columns with data', () => {
    expect(parse('id,title,,\n1,a,,\n2,b,,').columns).toEqual(['id', 'title']);
    expect(problems('id,,title\n1,x,a')).toMatch(/Column 2 has no name/);
  });

  it('warns about ragged rows, missing and repeated ids, and Excel scientific notation', () => {
    const r = parse('id,title,gtin\n1,a,1.23E+12\n2,b,c,d\n3\n,x,1\n1,dup,2');
    const w = r.warnings.join(' | ');
    expect(w).toMatch(/1 row had more values .*line 3/);
    expect(w).toMatch(/1 row had fewer values/);
    expect(w).toMatch(/1 product has no id/);
    expect(w).toMatch(/reuses an id/);
    expect(w).toMatch(/1 value in gtin looks like Excel scientific notation/);
    expect(r.rows[2]).toEqual({ id: '3', title: '', gtin: '' });
  });

  it('rejects files it cannot read reliably, with a reason', () => {
    expect(problems('')).toMatch(/empty/);
    expect(problems('id,title\n')).toMatch(/no products/);
    expect(problems('sku,title\n1,a')).toMatch(/product id column is required.*\(found: sku, title\)/);
    const viaSku = parseUpload(enc('sku,title\nA1,a\nA1,b\n,c'), { ...LIMITS, idColumn: (c) => (c.includes('sku') ? 'sku' : null) });
    expect(viaSku.warnings.join(' ')).toMatch(/1 product has no id.*1 product reuses an id/);
    expect(problems('id,title,id\n1,a,2')).toMatch(/appear twice: id/);
    expect(problems('id,title\n1,"never closed\n2,b')).toMatch(/never closed/);
    expect(problems(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2]))).toMatch(/Excel \(\.xlsx\)/);
    expect(problems(Uint8Array.from([0x69, 0x64, 0x00, 0x0a]))).toMatch(/not look like a text file/);
    expect(() => parseUpload(enc('id\n1\n2\n3'), { maxRows: 2, maxColumns: 300 })).toThrow(/at most 2/);
  });

  it('keeps a quote inside an unquoted value (5" ring)', () => {
    expect(parse('id,title\n1,5" ring').rows[0]).toEqual({ id: '1', title: '5" ring' });
  });
});
