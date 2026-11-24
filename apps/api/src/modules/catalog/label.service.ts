// Label generation for Code 128 barcode printing (FR-BAR-005/006).
// Produces deterministic standalone SVGs and a dependency-free PDF (A4,
// 3 x 8 grid of 170x90 pt label cells) so output is byte-comparable in tests.
import { Injectable } from '@nestjs/common';
import { formatPaisa } from '@clothmarket/shared';
import { encodeCode128, QUIET_ZONE_MODULES, renderBars } from './code128';

export interface LabelData {
  name: string;
  sku: string;
  code: string; // barcode (or SKU fallback) — the actual encoded content
  priceRs: string; // formatted PKR price
}

export const LABEL_W = 300;
export const LABEL_H = 120;
export const LABEL_STACK_GAP = 8;

export const PDF_PAGE_W = 595;
export const PDF_PAGE_H = 842;
export const PDF_CELL_W = 170;
export const PDF_CELL_H = 90;
export const PDF_COLS = 3;
export const PDF_ROWS = 8;
const PDF_MARGIN_X = (PDF_PAGE_W - PDF_COLS * PDF_CELL_W) / 2; // 42.5
const PDF_MARGIN_Y = (PDF_PAGE_H - PDF_ROWS * PDF_CELL_H) / 2; // 61

const NAME_MAX = 26;

function truncate(s: string, max: number): string {
  const clean = s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 3) + '...' : clean;
}

function fmt(n: number): string {
  return String(Math.round(n * 10000) / 10000);
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (ch) => {
    switch (ch) {
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '&':
        return '&amp;';
      case '"':
        return '&quot;';
      default:
        return '&apos;';
    }
  });
}

/** SVG content of one label (no outer <svg> element). */
function labelBody(data: LabelData): string {
  const name = truncate(data.name, NAME_MAX);
  const { widths } = encodeCode128(data.code);
  const modules = widths.reduce((a, b) => a + b, 0);
  const total = modules + QUIET_ZONE_MODULES * 2;
  const available = LABEL_W - 20; // 10pt margins
  const m = Math.min(2, available / total); // module width in pt
  const startX = (LABEL_W - m * total) / 2 + m * QUIET_ZONE_MODULES;
  return (
    `<rect width="${LABEL_W}" height="${LABEL_H}" fill="#ffffff"/>` +
    `<text x="10" y="22" font-family="Helvetica, Arial, sans-serif" font-size="13" fill="#000000">${escapeXml(name)}</text>` +
    `<text x="10" y="40" font-family="Helvetica, Arial, sans-serif" font-size="10" fill="#000000">SKU: ${escapeXml(data.sku)}</text>` +
    `<text x="${LABEL_W - 10}" y="113" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="14" font-weight="bold" fill="#000000">${escapeXml(data.priceRs)}</text>` +
    `<g transform="translate(${fmt(startX)},46) scale(${fmt(m)},1)">${renderBars(widths)}</g>`
  );
}

/** Standalone 300x120 label SVG (deterministic — no timestamps). */
export function generateLabelSvg(data: LabelData): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${LABEL_W}" height="${LABEL_H}" viewBox="0 0 ${LABEL_W} ${LABEL_H}">` +
    labelBody(data) +
    '</svg>'
  );
}

/** Stack several labels vertically with a small gap, in one SVG document. */
export function stackLabelsSvg(labels: LabelData[]): string {
  const height = labels.length * LABEL_H + Math.max(0, labels.length - 1) * LABEL_STACK_GAP;
  const inner = labels
    .map((data, i) => `<g transform="translate(0,${i * (LABEL_H + LABEL_STACK_GAP)})">${labelBody(data)}</g>`)
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${LABEL_W}" height="${height}" viewBox="0 0 ${LABEL_W} ${height}">` +
    inner +
    '</svg>'
  );
}

// ---- Minimal hand-rolled PDF (ISO 32000, no dependencies) ----------------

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

function pdfText(s: string, x: number, y: number, size: number): string {
  return `BT /F1 ${size} Tf ${pdfNum(x)} ${pdfNum(y)} Td (${pdfTextEscape(s)}) Tj ET`;
}

/** Content stream for one page's worth of label cells. */
function pageContent(labels: LabelData[]): string {
  const parts: string[] = [];
  for (let idx = 0; idx < labels.length; idx++) {
    const data = labels[idx];
    const col = idx % PDF_COLS;
    const row = Math.floor(idx / PDF_COLS);
    const bx = pdfNum(PDF_MARGIN_X + col * PDF_CELL_W);
    const by = pdfNum(PDF_PAGE_H - PDF_MARGIN_Y - PDF_CELL_H - row * PDF_CELL_H);
    const x0 = PDF_MARGIN_X + col * PDF_CELL_W;
    const y0 = PDF_PAGE_H - PDF_MARGIN_Y - PDF_CELL_H - row * PDF_CELL_H;

    // Cell border (light gray) so sheets are easy to cut.
    parts.push(`0.75 0.75 0.75 RG 0.5 w ${bx} ${by} ${PDF_CELL_W} ${PDF_CELL_H} re S`);

    // Text block: name, SKU, price.
    parts.push(pdfText(truncate(data.name, NAME_MAX), x0 + 5, y0 + PDF_CELL_H - 11, 7));
    parts.push(pdfText('SKU: ' + data.sku, x0 + 5, y0 + PDF_CELL_H - 23, 6));
    parts.push(pdfText(data.priceRs, x0 + 5, y0 + PDF_CELL_H - 35, 8));

    // Code 128 bars as filled rectangles (1.5pt/module, scaled to fit).
    const { widths } = encodeCode128(data.code);
    const modules = widths.reduce((a, b) => a + b, 0);
    const total = modules + QUIET_ZONE_MODULES * 2;
    const m = Math.min(1.5, (PDF_CELL_W - 10) / total);
    const barH = 32;
    const startX = x0 + (PDF_CELL_W - m * total) / 2 + m * QUIET_ZONE_MODULES;
    const barY = y0 + 14;
    parts.push('0 0 0 rg');
    let x = startX;
    for (let i = 0; i < widths.length; i++) {
      const w = widths[i] * m;
      if (i % 2 === 0) {
        parts.push(`${pdfNum(x)} ${pdfNum(barY)} ${pdfNum(w)} ${pdfNum(barH)} re f`);
      }
      x += w;
    }
  }
  return parts.join('\n');
}

/**
 * A4 multi-page PDF: 3 x 8 grid of 170x90 pt cells per page. Every page
 * shares one Helvetica font resource; xref offsets are exact byte offsets.
 */
export function generatePdf(labels: LabelData[]): Buffer {
  const perPage = PDF_COLS * PDF_ROWS;
  const pageCount = Math.max(1, Math.ceil(labels.length / perPage));
  // Object numbering: 1 Catalog, 2 Pages, then Page/Contents pairs, then Font.
  const fontObjNum = 3 + pageCount * 2;

  const objects: Buffer[] = [Buffer.alloc(0)];
  objects[1] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  const kids = Array.from({ length: pageCount }, (_, i) => `${3 + i * 2} 0 R`).join(' ');
  objects[2] = Buffer.from(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`, 'latin1');

  for (let p = 0; p < pageCount; p++) {
    const chunk = labels.slice(p * perPage, (p + 1) * perPage);
    const content = pageContent(chunk);
    const contentBuf = Buffer.from(content, 'latin1');
    const pageNum = 3 + p * 2;
    const streamNum = pageNum + 1;
    objects[pageNum] = Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_PAGE_W} ${PDF_PAGE_H}] ` +
        `/Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${streamNum} 0 R >>`,
      'latin1'
    );
    objects[streamNum] = Buffer.concat([
      Buffer.from(`<< /Length ${contentBuf.length} >>\nstream\n`, 'latin1'),
      contentBuf,
      Buffer.from('\nendstream', 'latin1')
    ]);
  }
  objects[fontObjNum] = Buffer.from(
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

/** NestJS-idiomatic facade over the pure functions above. */
@Injectable()
export class LabelService {
  generateLabelSvg(data: LabelData): string {
    return generateLabelSvg(data);
  }

  stackLabelsSvg(labels: LabelData[]): string {
    return stackLabelsSvg(labels);
  }

  generatePdf(labels: LabelData[]): Buffer {
    return generatePdf(labels);
  }

  /** Build LabelData from a variant lookup, falling back to SKU for the code. */
  toLabelData(name: string, sku: string, barcode: string | undefined, pricePaisa: number): LabelData {
    return {
      name,
      sku,
      code: barcode ?? sku,
      priceRs: formatPaisa(pricePaisa)
    };
  }
}
