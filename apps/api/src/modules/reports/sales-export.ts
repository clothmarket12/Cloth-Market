// E13 / FR-RPT-002 + E9 / FR-RPT-003: CSV + PDF export for reports.
//
// Self-contained dependency-free minimal PDF writer (ISO 32000) using the
// same technique as orders/invoice-pdf.ts (objects, exact xref offsets,
// Helvetica/WinAnsi, latin1 content streams) but deliberately duplicated so
// the reports module stays decoupled from the orders module.
//
// E9: generalized into a small column-based exporter (buildCsv / buildTablePdf)
// so the sales export (E13) and payment statements (E9) share one writer.
import { formatPaisa, PKT_OFFSET_MS } from '@clothmarket/shared';

export interface SalesReportRow {
  number: string;
  source: string;
  status: string;
  total_paisa: number;
  paid_paisa: number;
  created_at: string;
}

/** E9 payment statement row — the JSON contract of GET /reports/statements. */
export interface StatementRow {
  order_number: string;
  /** PKT `YYYY-MM-DD HH:mm` (already formatted by the service). */
  date: string;
  source: string;
  payment_method: string;
  gross_paisa: number;
  refunds_paisa: number;
  commission_paisa: number;
  net_paisa: number;
}

/** Generic exporter column descriptor (CSV header label + PDF placement). */
export interface ExportColumn {
  key: string;
  /** CSV header cell (lowercase as authored). */
  label: string;
  /** Left text anchor for left-aligned PDF columns (default page margin). */
  x?: number;
  /** Right text anchor for right-aligned PDF columns (money). */
  right?: number;
  /** Render values with formatPaisa in the PDF. */
  money?: boolean;
  /** Truncate cell text to this many characters in the PDF. */
  max?: number;
  /** PDF font size (default 8). */
  size?: number;
}

export type ExportRow = Record<string, string | number>;

/** PKT (UTC+5, no DST) `YYYY-MM-DD HH:mm` for CSV/PDF created_at cells. */
export function formatPktYmdHm(iso: Date | string | number): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = new Date(d.getTime() + PKT_OFFSET_MS);
  const two = (n: number) => String(n).padStart(2, '0');
  return (
    `${p.getUTCFullYear()}-${two(p.getUTCMonth() + 1)}-${two(p.getUTCDate())} ` +
    `${two(p.getUTCHours())}:${two(p.getUTCMinutes())}`
  );
}

// ---- CSV (RFC 4180) ----

// CSV formula-injection guard: cells whose first character can be interpreted
// as a formula in spreadsheet apps are prefixed so they stay inert text.
function csvField(value: string): string {
  let safe = value;
  if (safe.length > 0 && /^[=+\-@\t\r]/.test(safe)) {
    safe = "'" + safe;
  }
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

/** RFC-4180 CSV from a column spec (header from labels, CRLF endings). */
export function buildCsv<T extends object>(columns: ExportColumn[], rows: T[]): string {
  const lines = [columns.map((c) => c.label).join(',')];
  for (const r of rows) {
    const record = r as ExportRow;
    lines.push(columns.map((c) => csvField(String(record[c.key] ?? ''))).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

// ---- PERF-003/PERF-020: export row cap (pure, Nest-free so the PDF worker
// stays dependency-light). The service maps ExportCapError to a 400
// REPORT_TOO_LARGE HttpException; the controller does the same for COD CSV. ----

export class ExportCapError extends Error {
  constructor(
    readonly count: number,
    readonly limit: number
  ) {
    super(`Report has ${count} rows; the export limit is ${limit}. Narrow the date range.`);
    this.name = 'ExportCapError';
  }
}

/** Row cap for CSV/PDF exports (REPORT_MAX_EXPORT_ROWS, default 20000). */
export function exportRowCap(): number {
  const cap = Number(process.env.REPORT_MAX_EXPORT_ROWS ?? 20000);
  return Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 20000;
}

export function assertExportUnderCap(count: number, cap?: number): void {
  const limit = cap ?? exportRowCap();
  if (count > limit) throw new ExportCapError(count, limit);
}

// ---- PERF-003: streaming CSV. Same rules as buildCsv (csvField = formula
// guard + RFC 4180), one row at a time, backpressured by Readable.from. ----

/** Lazily maps an async iterable (3-line helper for the csv line streams). */
export async function* mapAsync<T, U>(rows: AsyncIterable<T>, fn: (row: T) => U): AsyncIterable<U> {
  for await (const r of rows) yield fn(r);
}

/** Streaming RFC-4180 CSV: header line, then one CRLF-terminated row per read. */
export async function* csvLines<T extends object>(
  columns: ExportColumn[],
  rows: AsyncIterable<T> | Iterable<T>
): AsyncIterable<string> {
  yield columns.map((c) => c.label).join(',') + '\r\n';
  for await (const r of rows) {
    const record = r as ExportRow;
    yield columns.map((c) => csvField(String(record[c.key] ?? ''))).join(',') + '\r\n';
  }
}

/** Streaming E13 sales CSV (six-column layout, PKT formatted created_at). */
export function salesCsvLines(rows: AsyncIterable<SalesReportRow>): AsyncIterable<string> {
  return csvLines(
    SALES_COLUMNS,
    mapAsync(rows, (r) => ({ ...r, created_at: formatPktYmdHm(r.created_at) }))
  );
}

/** Streaming E9 statement CSV (eight-column layout). */
export function statementsCsvLines(rows: AsyncIterable<StatementRow>): AsyncIterable<string> {
  return csvLines(STATEMENT_COLUMNS, rows);
}

// ---- Minimal hand-rolled PDF scaffolding (see orders/invoice-pdf.ts) ----

const pdfNum = (n: number): string => String(Math.round(n * 100) / 100);

/** Latin-1-safe PDF text string with `(`, `)`, `\` escaped. */
function pdfTextEscape(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code > 255) out += ' ';
    else if (ch === '\\' || ch === '(' || ch === ')') out += '\\' + ch;
    else out += ch;
  }
  return out;
}

// Helvetica widths (AFM, per 1000 units). Unknown glyphs fall back to 556 so
// right-aligned columns stay sane.
const HELVETICA_WIDTHS: Record<string, number> = {
  ' ': 278, '!': 278, '"': 355, '#': 556, '$': 556, '%': 889, '&': 667, "'": 191,
  '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
  '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556,
  ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500,
  K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611,
  U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  '[': 278, '\\': 278, ']': 278, '^': 469, _: 556, '`': 333,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222,
  k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278,
  u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
  '{': 334, '|': 260, '}': 334, '~': 584
};

function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of s) w += HELVETICA_WIDTHS[ch] ?? 556;
  return (w * size) / 1000;
}

function truncate(s: string, max: number): string {
  const clean = s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 3) + '...' : clean;
}

function pdfText(s: string, x: number, y: number, size: number, gray?: number): string {
  const color = gray !== undefined ? `${pdfNum(gray)} ${pdfNum(gray)} ${pdfNum(gray)} rg ` : '0 0 0 rg ';
  return `BT /F1 ${size} Tf ${color}${pdfNum(x)} ${pdfNum(y)} Td (${pdfTextEscape(s)}) Tj ET`;
}

function pdfTextRight(s: string, rightX: number, y: number, size: number, gray?: number): string {
  return pdfText(s, rightX - textWidth(s, size), y, size, gray);
}

function pdfLine(x1: number, y1: number, x2: number, y2: number, width: number): string {
  return `0 0 0 RG ${pdfNum(width)} w ${pdfNum(x1)} ${pdfNum(y1)} m ${pdfNum(x2)} ${pdfNum(y2)} l S`;
}

function pdfRect(x: number, y: number, w: number, h: number, gray: number): string {
  return `${pdfNum(gray)} ${pdfNum(gray)} ${pdfNum(gray)} rg ${pdfNum(x)} ${pdfNum(y)} ${pdfNum(w)} ${pdfNum(h)} re f`;
}

// ---- Layout constants (A4 portrait, 595 x 842 pt) ----

export const SALES_PAGE_W = 595;
export const SALES_PAGE_H = 842;

const M = 42; // page margin
const RIGHT = SALES_PAGE_W - M;
const ROW_H = 14;
const HEADER_BAND_BOTTOM = 778; // band occupies 778..792 (14pt tall)
const FIRST_ROW_Y = 766;
const ROW_BOTTOM_LIMIT = 78; // rows stop when the next baseline would fall below
const TITLE_Y = 805;

// E13 sales table: six columns with the original fixed anchors.
const SALES_COLUMNS: ExportColumn[] = [
  { key: 'number', label: 'number', x: M, max: 16 },
  { key: 'source', label: 'source', x: M + 83, max: 12 },
  { key: 'status', label: 'status', x: M + 143, max: 12 },
  { key: 'total_paisa', label: 'total_paisa', right: M + 308, money: true },
  { key: 'paid_paisa', label: 'paid_paisa', right: M + 413, money: true },
  { key: 'created_at', label: 'created_at', x: M + 421 }
];

// E9 statement table: eight compact columns, money right-aligned at 7pt.
const STATEMENT_COLUMNS: ExportColumn[] = [
  { key: 'order_number', label: 'order_number', x: M, max: 16 },
  { key: 'date', label: 'date', x: M + 78 },
  { key: 'source', label: 'source', x: M + 156, max: 9 },
  { key: 'payment_method', label: 'payment_method', x: M + 202, max: 9 },
  { key: 'gross_paisa', label: 'gross_paisa', right: M + 290, money: true, size: 7 },
  { key: 'refunds_paisa', label: 'refunds_paisa', right: M + 336, money: true, size: 7 },
  { key: 'commission_paisa', label: 'commission_paisa', right: M + 382, money: true, size: 7 },
  { key: 'net_paisa', label: 'net_paisa', right: RIGHT, money: true, size: 7 }
];

function cellText(column: ExportColumn, value: string | number): string {
  let text = String(value ?? '');
  if (column.money) text = formatPaisa(Number(value) || 0);
  if (column.max !== undefined) text = truncate(text, column.max);
  return text;
}

function columnHeaderParts(columns: ExportColumn[]): string[] {
  const hy = HEADER_BAND_BOTTOM + 4;
  const parts = [pdfRect(M, HEADER_BAND_BOTTOM, RIGHT - M, 14, 0.92)];
  for (const c of columns) {
    const label = c.label.toUpperCase();
    const size = c.size ?? 8;
    if (c.right !== undefined) parts.push(pdfTextRight(label, c.right, hy, size));
    else parts.push(pdfText(label, c.x ?? M, hy, size));
  }
  return parts;
}

function rowParts(columns: ExportColumn[], row: ExportRow, y: number): string[] {
  const parts: string[] = [];
  for (const c of columns) {
    const text = cellText(c, row[c.key]);
    const size = c.size ?? 8;
    if (c.right !== undefined) parts.push(pdfTextRight(text, c.right, y, size));
    else parts.push(pdfText(text, c.x ?? M, y, size));
  }
  return parts;
}

interface TablePdfOptions<T extends object = ExportRow> {
  title: string;
  columns: ExportColumn[];
  rows: T[];
  emptyText: string;
  /** Values rendered in the footer totals row (only columns present here). */
  totals?: ExportRow;
  /** Font size for the footer totals cells (default 8; sales uses 10). */
  totalsSize?: number;
}

function buildContentStreams<T extends object>(opts: TablePdfOptions<T>): string[] {
  const streams: string[] = [];
  let parts: string[] = [];
  const startPage = () => parts.push(...columnHeaderParts(opts.columns));
  const closePage = () => {
    parts.push(
      pdfText('Powered by ClothMarket', (SALES_PAGE_W - textWidth('Powered by ClothMarket', 8)) / 2, 30, 8, 0.4)
    );
    streams.push(parts.join('\n'));
    parts = [];
  };

  startPage();
  parts.push(pdfText(opts.title, M, TITLE_Y, 13));

  let y = FIRST_ROW_Y;
  if (opts.rows.length === 0) {
    parts.push(pdfText(opts.emptyText, M, y, 10, 0.4));
    y -= ROW_H * 2;
  } else {
    for (const row of opts.rows) {
      if (y < ROW_BOTTOM_LIMIT) {
        closePage();
        startPage();
        y = FIRST_ROW_Y;
      }
      parts.push(...rowParts(opts.columns, row as ExportRow, y));
      y -= ROW_H;
    }
  }

  // Footer totals row on the final page.
  if (opts.totals) {
    const totalsSize = opts.totalsSize ?? 8;
    const lastRowY = y + ROW_H;
    parts.push(pdfLine(M, lastRowY - 16, RIGHT, lastRowY - 16, 1));
    parts.push(pdfText('TOTAL', M, lastRowY - 30, 10));
    for (const c of opts.columns) {
      if (!(c.key in opts.totals)) continue;
      const text = cellText(c, opts.totals[c.key]);
      if (c.right !== undefined) parts.push(pdfTextRight(text, c.right, lastRowY - 30, totalsSize));
      else parts.push(pdfText(text, c.x ?? M, lastRowY - 30, totalsSize));
    }
  }
  closePage();
  return streams;
}

/**
 * A4 portrait table PDF: title, column header band, one row per record,
 * optional footer totals row. Object layout: 1 Catalog, 2 Pages, then per
 * page a Page/Contents pair, then the shared Helvetica font object.
 */
export function buildTablePdf<T extends object>(opts: TablePdfOptions<T>): Buffer {
  const streams = buildContentStreams(opts);
  const pageCount = streams.length;
  const fontObj = 3 + pageCount * 2;
  const objects: Buffer[] = [Buffer.alloc(0)];
  objects[1] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  const kids = Array.from({ length: pageCount }, (_, i) => `${3 + i * 2} 0 R`).join(' ');
  objects[2] = Buffer.from(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`, 'latin1');
  for (let i = 0; i < pageCount; i++) {
    const pageObj = 3 + i * 2;
    const contentObj = 4 + i * 2;
    objects[pageObj] = Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${SALES_PAGE_W} ${SALES_PAGE_H}] ` +
        `/Resources << /Font << /F1 ${fontObj} 0 R >> >> /Contents ${contentObj} 0 R >>`,
      'latin1'
    );
    const contentBuf = Buffer.from(streams[i], 'latin1');
    objects[contentObj] = Buffer.concat([
      Buffer.from(`<< /Length ${contentBuf.length} >>\nstream\n`, 'latin1'),
      contentBuf,
      Buffer.from('\nendstream', 'latin1')
    ]);
  }
  objects[fontObj] = Buffer.from(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    'latin1'
  );

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const offsets: number[] = new Array<number>(objects.length).fill(0);
  let running = chunks[0].length;
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = running;
    const header = Buffer.from(`${n} 0 obj\n`, 'latin1');
    const footer = Buffer.from('\nendobj\n', 'latin1');
    chunks.push(header, objects[n], footer);
    running += header.length + objects[n].length + footer.length;
  }
  const xrefOffset = running;
  const size = objects.length;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) {
    xref += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));

  return Buffer.concat(chunks);
}

/** E13: A4 portrait sales report CSV (six-column RFC-4180 layout). */
export function buildSalesCsv(rows: SalesReportRow[]): string {
  return buildCsv(
    SALES_COLUMNS,
    rows.map((r) => ({ ...r, created_at: formatPktYmdHm(r.created_at) }))
  );
}

/** E13: A4 portrait sales report PDF (six-column table + footer totals). */
export function buildSalesPdf(rows: SalesReportRow[], fromKey: string, toKey: string): Buffer {
  return buildTablePdf({
    title: `Sales report ${fromKey} to ${toKey}`,
    columns: SALES_COLUMNS,
    rows: rows.map((r) => ({ ...r, created_at: formatPktYmdHm(r.created_at) })),
    emptyText: 'No sales in this period',
    totals: {
      total_paisa: rows.reduce((sum, r) => sum + r.total_paisa, 0),
      paid_paisa: rows.reduce((sum, r) => sum + r.paid_paisa, 0)
    },
    totalsSize: 10
  });
}

/** E9: payment statement CSV (same eight-column layout as the JSON rows). */
export function buildStatementsCsv(rows: StatementRow[]): string {
  return buildCsv(STATEMENT_COLUMNS, rows);
}

/** E9: A4 portrait payment statement PDF (eight compact columns + totals). */
export function buildStatementsPdf(rows: StatementRow[], fromKey: string, toKey: string): Buffer {
  return buildTablePdf({
    title: `Payment statement ${fromKey} to ${toKey}`,
    columns: STATEMENT_COLUMNS,
    rows,
    emptyText: 'No payments in this period',
    totals: {
      gross_paisa: rows.reduce((sum, r) => sum + r.gross_paisa, 0),
      refunds_paisa: rows.reduce((sum, r) => sum + r.refunds_paisa, 0),
      commission_paisa: rows.reduce((sum, r) => sum + r.commission_paisa, 0),
      net_paisa: rows.reduce((sum, r) => sum + r.net_paisa, 0)
    },
    totalsSize: 7
  });
}
