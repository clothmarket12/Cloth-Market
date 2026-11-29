// ARCH-009 (6.2): byte-golden snapshots for the three PDF writers.
//
// Each fixture is built from fixed-date inputs (no timestamps, no randomness)
// so the output is byte-stable across platforms. The suite asserts byte
// equality against the committed .bin fixtures AND that each .bin matches its
// SHA-256 sidecar (so a fixture corrupted in transit — e.g. line-ending
// mangling — fails loudly instead of silently re-baselining expectations).
//
// Imported by scripts/unit.spec.ts so `pnpm test` runs the comparisons.
// `pnpm test:pdf-golden:update` regenerates the fixtures after an intended
// layout change — commit the new binaries together with the writer change.

import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildInvoicePdf, InvoicePdfData } from '../src/modules/orders/invoice-pdf';
import {
  buildSalesPdf,
  buildStatementsPdf,
  SalesReportRow,
  StatementRow
} from '../src/modules/reports/sales-export';
import { generatePdf, LabelData } from '../src/modules/catalog/label.service';
import { createChecker, UnitCheck } from './lib/check';

export const PDF_FIXTURE_DIR = join(__dirname, 'fixtures', 'pdf');

// ---- Fixed fixture inputs (identical shapes to the structural suite) ----

const invoiceSale: InvoicePdfData = {
  invoice: {
    number: 'INV-2026-000007',
    type: 'sale',
    totalPaisa: 540000,
    taxBreakdown: [{ taxClass: 'zero', rateBps: 0, amountPaisa: 0 }],
    voided: false,
    createdAt: '2026-11-24T09:30:00.000Z'
  },
  shop: { name: 'E7 Test Shop', city: 'Lahore', phone: '03001234567' },
  order: { number: 'ORD-2026-000010', customerName: 'Asma Khan', customerPhone: '03009990000' },
  items: [
    { name: 'Embroidered Kameez', sku: 'E7-SKU-1', qty: 2, unitPricePaisa: 300000 },
    { name: 'Cotton Dupatta', sku: 'E7-SKU-2', qty: 1, unitPricePaisa: 50000 }
  ]
};

const invoiceVoidCredit: InvoicePdfData = {
  ...invoiceSale,
  invoice: { ...invoiceSale.invoice, type: 'credit', voided: true, voidReason: 'Duplicate entry' }
};

const invoiceLatin1: InvoicePdfData = {
  ...invoiceSale,
  shop: { name: 'Café ☕ Shop' },
  order: undefined,
  items: []
};

const salesRows: SalesReportRow[] = [
  { number: 'ORD-2026-000001', source: 'pos', status: 'delivered', total_paisa: 540000, paid_paisa: 540000, created_at: '2026-11-24T09:30:00.000Z' },
  { number: 'ORD-2026-000002', source: 'storefront', status: 'pending', total_paisa: 123456, paid_paisa: 0, created_at: '2026-11-23T21:05:00.000Z' },
  { number: 'ORD-2026-000003', source: 'marketplace', status: 'delivered', total_paisa: 100, paid_paisa: 100, created_at: '2026-11-22T12:00:00.000Z' }
];

const statementRows: StatementRow[] = [
  { order_number: 'ORD-2026-000001', date: '2026-11-24 14:30', source: 'pos', payment_method: 'cash', gross_paisa: 540000, refunds_paisa: 0, commission_paisa: 1000, net_paisa: 539000 },
  { order_number: 'ORD-2026-000002', date: '2026-11-24 02:05', source: 'storefront', payment_method: 'cod', gross_paisa: 123456, refunds_paisa: 1200, commission_paisa: 0, net_paisa: 122256 }
];

const labels2: LabelData[] = [
  { name: 'Label One', sku: 'SKU-1', code: '1234567890', priceRs: 'Rs 1,000.00' },
  { name: 'Label Two', sku: 'SKU-2', code: 'AB-12', priceRs: 'Rs 500.00' }
];

const labels25: LabelData[] = Array.from({ length: 25 }, (_, i) => ({
  name: 'Label ' + i,
  sku: 'S-' + i,
  code: String(1000 + i),
  priceRs: 'Rs 100.00'
}));

interface PdfGoldenFixture {
  name: string;
  build: () => Buffer;
}

export const PDF_GOLDEN_FIXTURES: PdfGoldenFixture[] = [
  { name: 'invoice-sale', build: () => buildInvoicePdf(invoiceSale) },
  { name: 'invoice-void-credit', build: () => buildInvoicePdf(invoiceVoidCredit) },
  { name: 'invoice-latin1', build: () => buildInvoicePdf(invoiceLatin1) },
  { name: 'labels-2', build: () => generatePdf(labels2) },
  { name: 'labels-25', build: () => generatePdf(labels25) },
  { name: 'sales', build: () => buildSalesPdf(salesRows, '2026-11-22', '2026-11-24') },
  { name: 'sales-empty', build: () => buildSalesPdf([], '2026-11-22', '2026-11-24') },
  { name: 'statements', build: () => buildStatementsPdf(statementRows, '2026-11-22', '2026-11-24') }
];

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function fixturePath(name: string): string {
  return join(PDF_FIXTURE_DIR, name + '.bin');
}

/** Golden comparisons: byte equality + fixture SHA-256 sidecar integrity. */
export async function runPdfGoldenSpecs(check: UnitCheck): Promise<void> {
  for (const fx of PDF_GOLDEN_FIXTURES) {
    await check(`PDF golden: ${fx.name} byte-identical to committed fixture`, () => {
      const binPath = fixturePath(fx.name);
      const fixture = readFileSync(binPath);
      const built = fx.build();
      assert.ok(
        built.equals(fixture),
        `${fx.name}: generated ${built.length}B != fixture ${fixture.length}B — re-run pnpm test:pdf-golden:update only for intended layout changes`
      );
      const sidecar = readFileSync(binPath + '.sha256', 'utf8').trim().split(/\s+/)[0];
      assert.equal(
        sha256Hex(fixture),
        sidecar.toLowerCase(),
        `${fx.name}: fixture SHA-256 mismatch — the committed .bin was corrupted or hand-edited; restore it from git`
      );
    });
  }
}

/** Regenerates every .bin + .sha256 sidecar from the current writers. */
export function writePdfGoldenFixtures(): void {
  mkdirSync(PDF_FIXTURE_DIR, { recursive: true });
  for (const fx of PDF_GOLDEN_FIXTURES) {
    const bin = fx.build();
    writeFileSync(fixturePath(fx.name), bin);
    writeFileSync(fixturePath(fx.name) + '.sha256', sha256Hex(bin) + '  ' + fx.name + '.bin\n');
    console.log('  wrote fixtures/pdf/' + fx.name + '.bin (' + bin.length + ' bytes)');
  }
}

// Standalone runner: `pnpm test:pdf-golden:update` writes the fixtures;
// direct execution without --update runs the comparisons.
if (require.main === module) {
  if (process.argv.includes('--update')) {
    writePdfGoldenFixtures();
  } else {
    const checker = createChecker('=== PDF Golden Fixtures ===');
    void runPdfGoldenSpecs(checker.check).then(() => checker.finish());
  }
}
