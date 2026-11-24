// Print-ready A4 invoice PDF generator (E7 / FR-INV-003).
//
// Self-contained dependency-free minimal PDF writer (ISO 32000) using the
// same technique as catalog/label.service.ts (objects, exact xref offsets,
// Helvetica/WinAnsi, latin1 content streams) but deliberately duplicated so
// the orders module stays decoupled from the catalog module.
import { formatPaisa, formatPktDateTime } from '@clothmarket/shared';

export const INVOICE_PAGE_W = 595;
export const INVOICE_PAGE_H = 842;

export interface InvoicePdfLineItem {
  name: string;
  sku: string;
  qty: number;
  unitPricePaisa: number;
}

export interface InvoicePdfShop {
  name: string;
  address?: string;
  city?: string;
  phone?: string;
}

export interface InvoicePdfOrderInfo {
  number: string;
  customerName?: string;
  customerPhone?: string;
}

export interface InvoicePdfData {
  invoice: {
    number: string;
    type: 'sale' | 'credit' | 'subscription';
    totalPaisa: number;
    taxBreakdown: { taxClass: string; rateBps: number; amountPaisa: number }[];
    voided: boolean;
    voidReason?: string;
    createdAt: string;
  };
  shop: InvoicePdfShop;
  order?: InvoicePdfOrderInfo;
  items: InvoicePdfLineItem[];
}

// ---- Minimal hand-rolled PDF scaffolding (see catalog/label.service.ts) ----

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

// Helvetica widths (AFM, per 1000 units) for the glyphs an invoice can
// produce. Unknown glyphs fall back to 556 so right-aligned columns stay sane.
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

/** Tax breakdown label: `std @ 17%`, `zero`, `refund:cash`, ... */
function taxLabel(t: { taxClass: string; rateBps: number }): string {
  const cls = (t.taxClass ?? '').trim() || 'tax';
  return t.rateBps > 0 ? `${cls} @ ${String(Math.round(t.rateBps) / 100)}%` : cls;
}

// ---- Layout constants (A4 portrait, 595 x 842 pt) ----

const M = 42; // page margin
const RIGHT = INVOICE_PAGE_W - M; // right column edge
const SKU_X = 240;
const QTY_R = 350;
const UNIT_R = 445;
const ROW_H = 16;
const TABLE_BAND_Y = 614; // header band origin (y of its top edge)
const FIRST_ROW_Y = 592; // baseline of the first item row
const TAX_TOP = 236; // rows never render below this line (one page only)
const SHOP_NAME_MAX = 46;
const ITEM_NAME_MAX = 36;
const SKU_MAX = 20;

function contentStream(d: InvoicePdfData): string {
  const parts: string[] = [];
  const inv = d.invoice;
  const title = inv.type === 'credit' ? 'CREDIT NOTE' : 'INVOICE';

  // Header: shop identity.
  parts.push(pdfText(truncate(d.shop.name || 'ClothMarket Shop', SHOP_NAME_MAX), M, 790, 16));
  let y = 770;
  for (const line of [d.shop.address, d.shop.city, d.shop.phone]) {
    if (line) {
      parts.push(pdfText(truncate(line, 60), M, y, 9, 0.45));
      y -= 14;
    }
  }
  parts.push(pdfLine(M, y + 2, RIGHT, y + 2, 0.75));

  // Document title + reference block.
  parts.push(pdfText(title, M, 704, 20));
  parts.push(pdfText('Invoice No: ' + inv.number, M, 684, 10));
  parts.push(pdfText('Date: ' + formatPktDateTime(inv.createdAt), M, 668, 10));

  if (d.order) {
    let cy = 646;
    // When no customer name is on record the fallback name equals the phone;
    // render it once as "Phone" instead of twice.
    const name = d.order.customerName && d.order.customerName !== d.order.customerPhone ? d.order.customerName : undefined;
    if (name) {
      parts.push(pdfText('Customer: ' + truncate(name, 60), M, cy, 10));
      cy -= 14;
    }
    if (d.order.customerPhone) {
      parts.push(pdfText('Phone: ' + d.order.customerPhone, M, cy, 10));
      cy -= 14;
    }
    parts.push(pdfText('Order No: ' + d.order.number, M, cy, 10));
  }

  // Line-item table.
  parts.push(pdfRect(M, TABLE_BAND_Y - 14, RIGHT - M, 14, 0.92));
  const headerY = TABLE_BAND_Y - 9;
  parts.push(pdfText('ITEM', M, headerY, 8));
  parts.push(pdfText('SKU', SKU_X, headerY, 8));
  parts.push(pdfTextRight('QTY', QTY_R, headerY, 8));
  parts.push(pdfTextRight('UNIT PRICE', UNIT_R, headerY, 8));
  parts.push(pdfTextRight('TOTAL', RIGHT, headerY, 8));

  const maxRows = Math.max(0, Math.floor((FIRST_ROW_Y - TAX_TOP) / ROW_H));
  const shown = d.items.slice(0, maxRows);
  let rowY = FIRST_ROW_Y;
  for (const item of shown) {
    parts.push(pdfText(truncate(item.name, ITEM_NAME_MAX), M, rowY, 9));
    parts.push(pdfText(truncate(item.sku, SKU_MAX), SKU_X, rowY, 9));
    parts.push(pdfTextRight(String(item.qty), QTY_R, rowY, 9));
    parts.push(pdfTextRight(formatPaisa(item.unitPricePaisa), UNIT_R, rowY, 9));
    parts.push(pdfTextRight(formatPaisa(item.unitPricePaisa * item.qty), RIGHT, rowY, 9));
    rowY -= ROW_H;
  }
  if (d.items.length > maxRows) {
    parts.push(pdfText(`(+ ${d.items.length - maxRows} more items)`, M, rowY, 8, 0.4));
    rowY -= ROW_H;
  }
  parts.push(pdfLine(M, rowY + 4, RIGHT, rowY + 4, 0.75));
  rowY -= 10;

  // Tax breakdown.
  if (inv.taxBreakdown.length > 0) {
    parts.push(pdfText('Tax', M, rowY, 8, 0.45));
    rowY -= 13;
    for (const t of inv.taxBreakdown) {
      parts.push(pdfText(taxLabel(t), M, rowY, 9));
      parts.push(pdfTextRight(formatPaisa(t.amountPaisa), RIGHT, rowY, 9));
      rowY -= 15;
    }
  }

  // Grand total.
  rowY -= 5;
  parts.push(pdfLine(M, rowY + 2, RIGHT, rowY + 2, 1));
  rowY -= 21;
  parts.push(pdfText('TOTAL', M, rowY, 12));
  parts.push(pdfTextRight(formatPaisa(inv.totalPaisa), RIGHT, rowY, 12));
  rowY -= 26;

  if (inv.voided) {
    parts.push(pdfText('VOIDED — ' + (inv.voidReason?.trim() || 'no reason given'), M, rowY, 10, 0.35));
  }

  // Footer.
  parts.push(
    pdfText('Powered by ClothMarket', (INVOICE_PAGE_W - textWidth('Powered by ClothMarket', 8)) / 2, 30, 8, 0.4)
  );

  // Large diagonal VOID watermark across the document body.
  if (inv.voided) {
    const angle = Math.PI / 6; // 30 degrees
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const size = 110;
    const w = textWidth('VOID', size);
    const cx = INVOICE_PAGE_W / 2;
    const cy = INVOICE_PAGE_H / 2;
    const x = cx - (w / 2) * c;
    const yy = cy - (w / 2) * s;
    parts.push(
      `0.88 0.88 0.88 rg BT /F1 ${size} Tf ${pdfNum(c)} ${pdfNum(s)} ${pdfNum(-s)} ${pdfNum(c)} ${pdfNum(x)} ${pdfNum(yy)} Tm (VOID) Tj ET`
    );
  }

  return parts.join('\n');
}

/**
 * Single-page A4 invoice PDF. Object layout mirrors label.service.ts:
 * 1 Catalog, 2 Pages, 3 Page, 4 Contents stream, 5 Font.
 */
export function buildInvoicePdf(data: InvoicePdfData): Buffer {
  const content = contentStream(data);
  const contentBuf = Buffer.from(content, 'latin1');
  const objects: Buffer[] = [Buffer.alloc(0)];
  objects[1] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  objects[2] = Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'latin1');
  objects[3] = Buffer.from(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${INVOICE_PAGE_W} ${INVOICE_PAGE_H}] ` +
      '/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    'latin1'
  );
  objects[4] = Buffer.concat([
    Buffer.from(`<< /Length ${contentBuf.length} >>\nstream\n`, 'latin1'),
    contentBuf,
    Buffer.from('\nendstream', 'latin1')
  ]);
  objects[5] = Buffer.from(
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
