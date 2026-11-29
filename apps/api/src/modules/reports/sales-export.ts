// E13 / FR-RPT-002 + E9 / FR-RPT-003: CSV + PDF export for reports.
//
// E9: generalized into a small column-based exporter (buildCsv / buildTablePdf)
// so the sales export (E13) and payment statements (E9) share one writer.
// ARCH-009 (6.2): the PDF half is built through the shared minimal PDF
// primitive (common/pdf/minimal-pdf.ts); this module keeps the CSV writers,
// the column layout and buildTablePdf/buildSalesPdf/buildStatementsPdf.
import { formatPaisa, PKT_OFFSET_MS } from '@clothmarket/shared';
import { PdfBuilder, pdfLine, pdfRect, pdfText, pdfTextRight, textWidth, truncateText } from '../../common/pdf/minimal-pdf';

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
  if (column.max !== undefined) text = truncateText(text, column.max);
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
      pdfText('Powered by ClothMarket', (SALES_PAGE_W - textWidth('Powered by ClothMarket', 8)) / 2, 30, 8, { gray: 0.4 })
    );
    streams.push(parts.join('\n'));
    parts = [];
  };

  startPage();
  parts.push(pdfText(opts.title, M, TITLE_Y, 13));

  let y = FIRST_ROW_Y;
  if (opts.rows.length === 0) {
    parts.push(pdfText(opts.emptyText, M, y, 10, { gray: 0.4 }));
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
 * page a Page/Contents pair, then the shared Helvetica font object (built by
 * the shared minimal-pdf builder, ARCH-009).
 */
export function buildTablePdf<T extends object>(opts: TablePdfOptions<T>): Buffer {
  const streams = buildContentStreams(opts);
  const pageCount = streams.length;
  const b = new PdfBuilder();
  b.beginCatalog();
  b.beginPages(
    Array.from({ length: pageCount }, (_, i) => 3 + i * 2),
    pageCount
  );
  for (let i = 0; i < pageCount; i++) {
    const contentObj = 4 + i * 2;
    b.beginPage({ width: SALES_PAGE_W, height: SALES_PAGE_H, contentsObj: contentObj, fontObj: 3 + pageCount * 2 });
    b.beginStream(streams[i]);
  }
  b.beginFont();
  return b.finish();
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
