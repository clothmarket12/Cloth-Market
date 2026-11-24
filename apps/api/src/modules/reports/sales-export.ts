// E13 / FR-RPT-002: CSV + PDF export of the sales report.
//
// Self-contained dependency-free minimal PDF writer (ISO 32000) using the
// same technique as orders/invoice-pdf.ts (objects, exact xref offsets,
// Helvetica/WinAnsi, latin1 content streams) but deliberately duplicated so
// the reports module stays decoupled from the orders module.
import { formatPaisa, PKT_OFFSET_MS } from '@clothmarket/shared';

export interface SalesReportRow {
  number: string;
  source: string;
  status: string;
  total_paisa: number;
  paid_paisa: number;
  created_at: string;
}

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

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
}

export function buildSalesCsv(rows: SalesReportRow[]): string {
  const lines = ['number,source,status,total_paisa,paid_paisa,created_at'];
  for (const r of rows) {
    lines.push(
      [
        csvField(r.number),
        csvField(r.source),
        csvField(r.status),
        String(r.total_paisa),
        String(r.paid_paisa),
        csvField(formatPktYmdHm(r.created_at))
      ].join(',')
    );
  }
  return lines.join('\r\n') + '\r\n';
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
const COL_SOURCE_X = M + 83;
const COL_STATUS_X = M + 143;
const COL_TOTAL_R = M + 308;
const COL_PAID_R = M + 413;
const COL_CREATED_X = M + 421;
const ROW_H = 14;
const HEADER_BAND_BOTTOM = 778; // band occupies 778..792 (14pt tall)
const FIRST_ROW_Y = 766;
const ROW_BOTTOM_LIMIT = 78; // rows stop when the next baseline would fall below
const TITLE_Y = 805;
const NUMBER_MAX = 16;
const SOURCE_MAX = 12;
const STATUS_MAX = 12;

function columnHeaderParts(): string[] {
  const hy = HEADER_BAND_BOTTOM + 4;
  return [
    pdfRect(M, HEADER_BAND_BOTTOM, RIGHT - M, 14, 0.92),
    pdfText('NUMBER', M, hy, 8),
    pdfText('SOURCE', COL_SOURCE_X, hy, 8),
    pdfText('STATUS', COL_STATUS_X, hy, 8),
    pdfTextRight('TOTAL', COL_TOTAL_R, hy, 8),
    pdfTextRight('PAID', COL_PAID_R, hy, 8),
    pdfText('CREATED', COL_CREATED_X, hy, 8)
  ];
}

function rowParts(row: SalesReportRow, y: number): string[] {
  return [
    pdfText(truncate(row.number, NUMBER_MAX), M, y, 8),
    pdfText(truncate(row.source, SOURCE_MAX), COL_SOURCE_X, y, 8),
    pdfText(truncate(row.status, STATUS_MAX), COL_STATUS_X, y, 8),
    pdfTextRight(formatPaisa(row.total_paisa), COL_TOTAL_R, y, 8),
    pdfTextRight(formatPaisa(row.paid_paisa), COL_PAID_R, y, 8),
    pdfText(formatPktYmdHm(row.created_at), COL_CREATED_X, y, 8)
  ];
}

function buildContentStreams(rows: SalesReportRow[], fromKey: string, toKey: string): string[] {
  const streams: string[] = [];
  let parts: string[] = [];
  const startPage = () => parts.push(...columnHeaderParts());
  const closePage = () => {
    parts.push(
      pdfText('Powered by ClothMarket', (SALES_PAGE_W - textWidth('Powered by ClothMarket', 8)) / 2, 30, 8, 0.4)
    );
    streams.push(parts.join('\n'));
    parts = [];
  };

  startPage();
  parts.push(pdfText(`Sales report ${fromKey} to ${toKey}`, M, TITLE_Y, 13));

  let y = FIRST_ROW_Y;
  if (rows.length === 0) {
    parts.push(pdfText('No sales in this period', M, y, 10, 0.4));
    y -= ROW_H * 2;
  } else {
    for (const row of rows) {
      if (y < ROW_BOTTOM_LIMIT) {
        closePage();
        startPage();
        y = FIRST_ROW_Y;
      }
      parts.push(...rowParts(row, y));
      y -= ROW_H;
    }
  }

  // Footer totals row on the final page.
  const totalPaisa = rows.reduce((sum, r) => sum + r.total_paisa, 0);
  const paidPaisa = rows.reduce((sum, r) => sum + r.paid_paisa, 0);
  const lastRowY = y + ROW_H;
  parts.push(pdfLine(M, lastRowY - 16, RIGHT, lastRowY - 16, 1));
  parts.push(pdfText('TOTAL', M, lastRowY - 30, 10));
  parts.push(pdfTextRight(formatPaisa(totalPaisa), COL_TOTAL_R, lastRowY - 30, 10));
  parts.push(pdfTextRight(formatPaisa(paidPaisa), COL_PAID_R, lastRowY - 30, 10));
  closePage();
  return streams;
}

/**
 * A4 portrait sales report PDF: title, six-column table (one row per sale),
 * footer totals row. Object layout: 1 Catalog, 2 Pages, then per page a
 * Page/Contents pair, then the shared Helvetica font object.
 */
export function buildSalesPdf(rows: SalesReportRow[], fromKey: string, toKey: string): Buffer {
  const streams = buildContentStreams(rows, fromKey, toKey);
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
