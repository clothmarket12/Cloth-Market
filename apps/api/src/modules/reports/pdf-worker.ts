// PERF-020 (Phase 4 item 4.14): PDF generation runs in a worker thread so the
// hand-rolled writer's synchronous layout work never blocks the event loop.
// Rows are plain string/number objects — structured-cloneable, no
// serialization layer. Loaded only by pdf-offload.ts.
import { parentPort } from 'node:worker_threads';
import { buildSalesPdf, buildStatementsPdf } from './sales-export';
import type { SalesReportRow, StatementRow } from './sales-export';

export interface PdfJob {
  kind: 'sales' | 'statements';
  rows: SalesReportRow[] | StatementRow[];
  fromKey: string;
  toKey: string;
}

parentPort?.on('message', (job: PdfJob) => {
  try {
    const pdf =
      job.kind === 'sales'
        ? buildSalesPdf(job.rows as SalesReportRow[], job.fromKey, job.toKey)
        : buildStatementsPdf(job.rows as StatementRow[], job.fromKey, job.toKey);
    parentPort?.postMessage({ ok: true, pdf });
  } catch (err) {
    parentPort?.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
