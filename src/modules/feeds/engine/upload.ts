import { parseCsv } from './csv.js';
import { norm } from './text.js';
import type { Row } from './types.js';

/** What a client's uploaded product file turned into, plus anything they should know about it. */
export interface ParsedUpload {
  columns: string[];
  rows: Row[];
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';
  delimiter: ',' | '\t' | ';' | '|';
  /** Non-blocking notes shown after upload (e.g. rows with extra cells). */
  warnings: string[];
}

export class UploadProblem extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join(' '));
  }
}

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v);

/**
 * Decodes the bytes the way spreadsheet tools save CSV: UTF-8 (with or without BOM), UTF-16 with BOM
 * ("Unicode text" in Excel), and Windows-1252 (Excel's default "CSV" on Windows) when the bytes are not valid UTF-8.
 */
export function decodeUpload(bytes: Uint8Array): { text: string; encoding: ParsedUpload['encoding'] } {
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) throw new UploadProblem(['This looks like an Excel (.xlsx) file. In Excel choose File > Save As > CSV UTF-8, then upload that file.']);
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) throw new UploadProblem(['This looks like an old Excel (.xls) file. Save it as CSV UTF-8, then upload that file.']);
  if (startsWith(bytes, [0xff, 0xfe])) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
  if (startsWith(bytes, [0xfe, 0xff])) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' };
  const body = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? bytes.subarray(3) : bytes;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(body), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(body), encoding: 'windows-1252' };
  }
}

/** Picks the delimiter that splits the header line (outside quotes) into the most columns. */
export function detectUploadDelimiter(text: string): ParsedUpload['delimiter'] {
  const counts = { ',': 0, '\t': 0, ';': 0, '|': 0 };
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in counts) counts[ch as keyof typeof counts]++;
  }
  const best = (Object.entries(counts) as [ParsedUpload['delimiter'], number][]).sort((a, b) => b[1] - a[1])[0]!;
  return best[1] > 0 ? best[0] : ',';
}

/** "g:id", "ID", "Image Link" -> "id", "id", "image_link". */
export const headerName = (h: string) => norm(h.replace(/^\s*g:/i, ''));

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const SCIENTIFIC = /^\d+(\.\d+)?E\+\d+$/i;

/**
 * `idColumn` picks the column that holds the product id (default: the one named id). With a
 * column mapping, a file can use its own name for it, such as sku.
 */
export function parseUpload(
  bytes: Uint8Array,
  limits: { maxRows: number; maxColumns: number; idColumn?: (columns: string[]) => string | null },
): ParsedUpload {
  if (!bytes.length) throw new UploadProblem(['The file is empty.']);
  const { text, encoding } = decodeUpload(bytes);
  if (text.includes('\u0000')) throw new UploadProblem(['This does not look like a text file. Upload a CSV or tab-separated file.']);
  const delimiter = detectUploadDelimiter(text);
  if (unclosedQuote(text, delimiter)) throw new UploadProblem(['A quoted value is never closed, so the file cannot be read reliably. Check for a stray " character.']);
  const [rawHeader, ...records] = parseCsv(text, delimiter);
  if (!rawHeader) throw new UploadProblem(['The file needs a header row and at least one product row.']);

  // Excel often leaves empty columns at the end of the header; drop them when they hold no data.
  let width = rawHeader.length;
  while (width > 0 && !rawHeader[width - 1]!.trim() && records.every((r) => !(r[width - 1] ?? '').trim())) width--;
  const columns = rawHeader.slice(0, width).map(headerName);

  const problems: string[] = [];
  if (!records.length) problems.push('The file has a header row but no products.');
  if (columns.length > limits.maxColumns) problems.push(`The file has ${columns.length} columns; at most ${limits.maxColumns} are supported.`);
  if (records.length > limits.maxRows) problems.push(`The file has ${records.length.toLocaleString('en-GB')} products; at most ${limits.maxRows.toLocaleString('en-GB')} are supported.`);
  const unnamed = columns.flatMap((c, i) => (c ? [] : [i + 1]));
  if (unnamed.length) problems.push(`Column ${unnamed.join(', ')} has no name in the header row.`);
  const dupes = [...new Set(columns.filter((c, i) => c && columns.indexOf(c) !== i))];
  if (dupes.length) problems.push(`These columns appear twice: ${dupes.join(', ')}.`);
  const idCol = columns.length ? (limits.idColumn ? limits.idColumn(columns) : columns.includes('id') ? 'id' : null) : null;
  if (columns.length && !idCol) {
    problems.push(`A product id column is required, named "id" or a usual name for it such as sku or product_id (found: ${columns.slice(0, 8).join(', ')}${columns.length > 8 ? ', …' : ''}).${delimiter === ',' && columns.length === 1 ? ' The file may use a separator we could not detect.' : ''}`);
  }
  if (problems.length) throw new UploadProblem(problems);

  const warnings: string[] = [];
  let longer = 0;
  let shorter = 0;
  let firstLonger = 0;
  const rows: Row[] = records.map((rec, i) => {
    if (rec.length > width && rec.slice(width).some((v) => v.trim())) { longer++; firstLonger ||= i + 2; }
    else if (rec.length < width) shorter++;
    const row: Row = {};
    columns.forEach((k, j) => { row[k] = (rec[j] ?? '').trim(); });
    return row;
  });
  if (longer) warnings.push(`${plural(longer, 'row')} had more values than there are columns (first on line ${firstLonger}); the extra values were ignored. A value with an unquoted ${delimiter === '\t' ? 'tab' : `"${delimiter}"`} is the usual cause.`);
  if (shorter) warnings.push(`${plural(shorter, 'row')} had fewer values than there are columns; the missing values were left empty.`);
  const idKey = idCol ?? 'id';
  const noId = rows.filter((r) => !r[idKey]).length;
  if (noId) warnings.push(`${plural(noId, 'product')} ${noId === 1 ? 'has' : 'have'} no id.`);
  const ids = new Set<string>();
  let dupIds = 0;
  for (const r of rows) { const id = String(r[idKey] ?? ''); if (id && ids.has(id)) dupIds++; ids.add(id); }
  if (dupIds) warnings.push(`${plural(dupIds, 'product')} ${dupIds === 1 ? 'reuses' : 'reuse'} an id that appears earlier in the file.`);
  for (const col of [...new Set([idKey, 'gtin', 'mpn'])]) {
    if (!columns.includes(col)) continue;
    const n = rows.filter((r) => SCIENTIFIC.test(String(r[col] ?? ''))).length;
    if (n) warnings.push(`${plural(n, 'value')} in ${col} ${n === 1 ? 'looks' : 'look'} like Excel scientific notation (e.g. 1.23E+12), which loses digits. Re-export with ${col} formatted as text.`);
  }
  if (encoding === 'windows-1252') warnings.push('The file was not UTF-8, so it was read as Windows (Western European) text. Check that symbols like £ and accented letters look right in the sample.');
  return { columns, rows, encoding, delimiter, warnings };
}

/** True when a quote opened at the start of a field is never closed. */
function unclosedQuote(text: string, delimiter: string): boolean {
  let quoted = false;
  let atStart = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') i++; else quoted = false; }
      continue;
    }
    if (ch === '"' && atStart) { quoted = true; atStart = false; continue; }
    atStart = ch === delimiter || ch === '\n' || ch === '\r';
  }
  return quoted;
}
