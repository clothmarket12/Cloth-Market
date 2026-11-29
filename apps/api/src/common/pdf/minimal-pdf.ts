// Shared minimal PDF writer primitive (ISO 32000, zero dependencies).
//
// ARCH-009 (6.2): the three module PDF writers (orders/invoice-pdf.ts,
// reports/sales-export.ts, catalog/label.service.ts) previously duplicated
// the same scaffolding — latin1 sanitizing, Helvetica width metrics, text/
// line/rect stream operators and the object + exact-offset xref serializer.
// They now build documents through this single builder, so object numbering
// and xref serialization exist in exactly one place while the writers keep
// their own layout code and public signatures.
//
// The serializer below is byte-for-byte the layout the three writers shared
// (%PDF-1.4 header, `${n} 0 obj` framing, xref with padded offsets,
// startxref + %%EOF), so refactoring to this primitive changes no output.

/** A4 portrait (pt). */
export const PDF_PAGE_W = 595;
export const PDF_PAGE_H = 842;

/** Two-decimal formatting used by every stream operator (deterministic). */
export function pdfNum(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** Latin-1-safe PDF text string with `(`, `)`, `\` escaped. */
export function pdfTextEscape(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code > 255) out += ' ';
    else if (ch === '\\' || ch === '(' || ch === ')') out += '\\' + ch;
    else out += ch;
  }
  return out;
}

// Helvetica widths (AFM, per 1000 units) for the glyphs the writers can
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

/** Helvetica text width in pt at the given point size. */
export function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of s) w += HELVETICA_WIDTHS[ch] ?? 556;
  return (w * size) / 1000;
}

/** Control-char sanitizing + `...` truncation used by every writer. */
export function truncateText(s: string, max: number): string {
  const clean = s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 3) + '...' : clean;
}

/**
 * `BT /F1 ... Tj ET` text operator. Gray overlays the fill color when set;
 * `noColor` suppresses the fill operator entirely (the label sheets use the
 * black default from a preceding `0 0 0 rg` batch — byte-compat preserved).
 */
export function pdfText(
  s: string,
  x: number,
  y: number,
  size: number,
  opts: { gray?: number; noColor?: boolean } = {}
): string {
  const color = opts.noColor
    ? ''
    : opts.gray !== undefined
      ? `${pdfNum(opts.gray)} ${pdfNum(opts.gray)} ${pdfNum(opts.gray)} rg `
      : '0 0 0 rg ';
  return `BT /F1 ${size} Tf ${color}${pdfNum(x)} ${pdfNum(y)} Td (${pdfTextEscape(s)}) Tj ET`;
}

/** Right-anchored text: the right edge lands on `rightX`. */
export function pdfTextRight(s: string, rightX: number, y: number, size: number, opts: { gray?: number } = {}): string {
  return pdfText(s, rightX - textWidth(s, size), y, size, opts);
}

/** Straight line operator. */
export function pdfLine(x1: number, y1: number, x2: number, y2: number, width: number): string {
  return `0 0 0 RG ${pdfNum(width)} w ${pdfNum(x1)} ${pdfNum(y1)} m ${pdfNum(x2)} ${pdfNum(y2)} l S`;
}

/** Filled gray rectangle operator. */
export function pdfRect(x: number, y: number, w: number, h: number, gray: number): string {
  return `${pdfNum(gray)} ${pdfNum(gray)} ${pdfNum(gray)} rg ${pdfNum(x)} ${pdfNum(y)} ${pdfNum(w)} ${pdfNum(h)} re f`;
}

/** Shared Helvetica/WinAnsi font dictionary (single font object per PDF). */
export const PDF_FONT_HELVETICA =
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

/**
 * Minimal ISO 32000 object-buffer builder. Writers call beginObject/
 * beginStream/beginPage/beginPages/beginCatalog/beginFont in object order and
 * finish() serializes the document with exact xref offsets.
 *
 * Object layout convention (shared by all three writers): 1 Catalog,
 * 2 Pages, then per page a Page/Contents pair, then the shared Font object.
 */
export class PdfBuilder {
  private readonly objects: Buffer[] = [Buffer.alloc(0)];

  /** Writes the raw object body at the next object number and returns it. */
  beginObject(raw: string): number {
    const n = this.objects.length;
    this.objects.push(Buffer.from(raw, 'latin1'));
    return n;
  }

  /** Object 1: `<< /Type /Catalog /Pages 2 0 R >>`. */
  beginCatalog(): number {
    return this.beginObject('<< /Type /Catalog /Pages 2 0 R >>');
  }

  /** Object 2: the page-tree node listing the page object numbers. */
  beginPages(kids: number[], count: number): number {
    return this.beginObject(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${count} >>`);
  }

  /** A single A4 page object referencing its content stream and the font. */
  beginPage(opts: { width: number; height: number; contentsObj: number; fontObj: number }): number {
    return this.beginObject(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${opts.width} ${opts.height}] ` +
        `/Resources << /Font << /F1 ${opts.fontObj} 0 R >> >> /Contents ${opts.contentsObj} 0 R >>`
    );
  }

  /** A content stream object: `<< /Length N >>\nstream\n…\nendstream`. */
  beginStream(content: string): number {
    const contentBuf = Buffer.from(content, 'latin1');
    const n = this.objects.length;
    this.objects.push(
      Buffer.concat([
        Buffer.from(`<< /Length ${contentBuf.length} >>\nstream\n`, 'latin1'),
        contentBuf,
        Buffer.from('\nendstream', 'latin1')
      ])
    );
    return n;
  }

  /** The shared Helvetica/WinAnsi font object. */
  beginFont(): number {
    return this.beginObject(PDF_FONT_HELVETICA);
  }

  /** Serializes the document: header, objects, xref, trailer, %%EOF. */
  finish(): Buffer {
    const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
    const offsets: number[] = new Array<number>(this.objects.length).fill(0);
    let running = chunks[0].length;
    for (let n = 1; n < this.objects.length; n++) {
      offsets[n] = running;
      const header = Buffer.from(`${n} 0 obj\n`, 'latin1');
      const footer = Buffer.from('\nendobj\n', 'latin1');
      chunks.push(header, this.objects[n], footer);
      running += header.length + this.objects[n].length + footer.length;
    }
    const xrefOffset = running;
    const size = this.objects.length;
    let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
    for (let n = 1; n < size; n++) {
      xref += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
    }
    xref += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    chunks.push(Buffer.from(xref, 'latin1'));

    return Buffer.concat(chunks);
  }
}
