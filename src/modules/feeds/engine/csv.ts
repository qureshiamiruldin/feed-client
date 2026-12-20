import { norm } from './text.js';
import type { Row } from './types.js';

/** RFC 4180-style parser (excel dialect, like Python's csv module): quotes, "" escapes, newlines in quotes. */
export function parseCsv(text: string, delimiter = ','): string[][] {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let i = 0;
  let quoted = false;
  let atFieldStart = true;
  const endField = () => { record.push(field); field = ''; atFieldStart = true; };
  const endRecord = () => {
    endField();
    if (!(record.length === 1 && record[0] === '')) records.push(record); // skip blank lines
    record = [];
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && atFieldStart) { quoted = true; atFieldStart = false; i++; continue; }
    if (ch === delimiter) { endField(); i++; continue; }
    if (ch === '\r' || ch === '\n') {
      endRecord();
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += ch; atFieldStart = false; i++;
  }
  if (field !== '' || record.length) endRecord();
  return records;
}

/** Bytes of a CSV feed -> rows keyed by snake_case column names, values trimmed (feedengine.load_csv). */
export function loadCsv(bytes: Uint8Array): Row[] {
  return parseTable(decodeText(bytes)).rows;
}

/** UTF-8 (invalid bytes -> U+FFFD, like errors="replace"), BOM removed. */
export function decodeText(bytes: Uint8Array): string {
  const text = new TextDecoder('utf-8').decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Detects comma or tab from the header line. */
export function detectDelimiter(text: string): ',' | '\t' {
  const first = text.slice(0, text.search(/\r?\n|$/));
  return (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? '\t' : ',';
}

/** Header (snake_case) and rows. */
export function parseTable(text: string): { columns: string[]; rows: Row[] } {
  const [header, ...records] = parseCsv(text, detectDelimiter(text));
  if (!header) return { columns: [], rows: [] };
  const columns = header.map(norm);
  return { columns, rows: records.map((rec) => Object.fromEntries(columns.map((k, i) => [k, (rec[i] ?? '').trim()]))) };
}
