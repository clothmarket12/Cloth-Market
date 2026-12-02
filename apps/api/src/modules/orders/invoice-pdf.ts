// Print-ready A4 invoice PDF generator (E7 / FR-INV-003).
//
// ARCH-009 (6.2): the document is built through the shared minimal PDF
// primitive (common/pdf/minimal-pdf.ts — objects, exact xref offsets,
// Helvetica/WinAnsi, latin1 content streams); this module keeps only the
// invoice layout, its public types and buildInvoicePdf.
import { formatPaisa, formatPktDateTime } from '@clothmarket/shared';
import {
  PdfBuilder,
  pdfLine,
  pdfNum,
  pdfRect,
  pdfText,
  pdfTextRight,
  textWidth,
  truncateText
} from '../../common/pdf/minimal-pdf';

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
    // SYS4-XSYS-001: composition fields so the printed document reconciles to
    // the grand total (items + tax + shipping - discount = TOTAL). Absent on
    // legacy invoices (nullable columns, pre-backfill) — those render without
    // the new rows, exactly as before.
    subtotalPaisa?: number;
    discountPaisa?: number;
    shippingPaisa?: number;
    voided: boolean;
    voidReason?: string;
    createdAt: string;
  };
  shop: InvoicePdfShop;
  order?: InvoicePdfOrderInfo;
  items: InvoicePdfLineItem[];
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
  parts.push(pdfText(truncateText(d.shop.name || 'ClothMarket Shop', SHOP_NAME_MAX), M, 790, 16));
  let y = 770;
  for (const line of [d.shop.address, d.shop.city, d.shop.phone]) {
    if (line) {
      parts.push(pdfText(truncateText(line, 60), M, y, 9, { gray: 0.45 }));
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
      parts.push(pdfText('Customer: ' + truncateText(name, 60), M, cy, 10));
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
    parts.push(pdfText(truncateText(item.name, ITEM_NAME_MAX), M, rowY, 9));
    parts.push(pdfText(truncateText(item.sku, SKU_MAX), SKU_X, rowY, 9));
    parts.push(pdfTextRight(String(item.qty), QTY_R, rowY, 9));
    parts.push(pdfTextRight(formatPaisa(item.unitPricePaisa), UNIT_R, rowY, 9));
    parts.push(pdfTextRight(formatPaisa(item.unitPricePaisa * item.qty), RIGHT, rowY, 9));
    rowY -= ROW_H;
  }
  if (d.items.length > maxRows) {
    parts.push(pdfText(`(+ ${d.items.length - maxRows} more items)`, M, rowY, 8, { gray: 0.4 }));
    rowY -= ROW_H;
  }
  parts.push(pdfLine(M, rowY + 4, RIGHT, rowY + 4, 0.75));
  rowY -= 10;

  // Tax breakdown.
  if (inv.taxBreakdown.length > 0) {
    parts.push(pdfText('Tax', M, rowY, 8, { gray: 0.45 }));
    rowY -= 13;
    for (const t of inv.taxBreakdown) {
      parts.push(pdfText(taxLabel(t), M, rowY, 9));
      parts.push(pdfTextRight(formatPaisa(t.amountPaisa), RIGHT, rowY, 9));
      rowY -= 15;
    }
  }

  // SYS4-XSYS-001: discount/delivery rows so items + tax + shipping - discount
  // reconciles to the grand total. Only rendered when the invoice carries the
  // post-migration composition fields (legacy invoices render unchanged).
  if (typeof inv.discountPaisa === 'number' && inv.discountPaisa > 0) {
    rowY -= 3;
    parts.push(pdfText('Discount', M, rowY, 9, { gray: 0.45 }));
    parts.push(pdfTextRight(formatPaisa(-inv.discountPaisa), RIGHT, rowY, 9));
    rowY -= 15;
  }
  if (typeof inv.shippingPaisa === 'number' && inv.shippingPaisa > 0) {
    parts.push(pdfText('Delivery', M, rowY, 9, { gray: 0.45 }));
    parts.push(pdfTextRight(formatPaisa(inv.shippingPaisa), RIGHT, rowY, 9));
    rowY -= 15;
  }

  // Grand total.
  rowY -= 5;
  parts.push(pdfLine(M, rowY + 2, RIGHT, rowY + 2, 1));
  rowY -= 21;
  parts.push(pdfText('TOTAL', M, rowY, 12));
  parts.push(pdfTextRight(formatPaisa(inv.totalPaisa), RIGHT, rowY, 12));
  rowY -= 26;

  if (inv.voided) {
    parts.push(pdfText('VOIDED — ' + (inv.voidReason?.trim() || 'no reason given'), M, rowY, 10, { gray: 0.35 }));
  }

  // Footer.
  parts.push(
    pdfText('Powered by ClothMarket', (INVOICE_PAGE_W - textWidth('Powered by ClothMarket', 8)) / 2, 30, 8, { gray: 0.4 })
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
 * Single-page A4 invoice PDF. Object layout: 1 Catalog, 2 Pages, 3 Page,
 * 4 Contents stream, 5 Font (shared minimal-pdf builder, ARCH-009).
 */
export function buildInvoicePdf(data: InvoicePdfData): Buffer {
  const b = new PdfBuilder();
  b.beginCatalog();
  b.beginPages([3], 1);
  b.beginPage({ width: INVOICE_PAGE_W, height: INVOICE_PAGE_H, contentsObj: 4, fontObj: 5 });
  b.beginStream(contentStream(data));
  b.beginFont();
  return b.finish();
}
