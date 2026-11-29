// PERF-020 (Phase 4 item 4.14): offload the synchronous hand-rolled PDF
// writer to a short-lived worker thread. One worker per export (the row cap
// bounds cost; a semaphore bounds concurrent workers per process so parallel
// exports from several shops cannot exhaust memory), a 60s timeout races any
// hung worker, and the fallback path stays inline when the worker entry is
// not resolvable (never expected). The dashboard's /reports/* endpoints call
// this, so the semaphore protects the shop-facing path too.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { buildSalesPdf, buildStatementsPdf } from './sales-export';
import type { PdfJob } from './pdf-worker';
import type { SalesReportRow, StatementRow } from './sales-export';

const PDF_WORKER_TIMEOUT_MS = 60_000;
const MAX_CONCURRENT_PDF_WORKERS = 2;

let activeWorkers = 0;
const waiters: (() => void)[] = [];

async function acquireWorkerSlot(): Promise<() => void> {
  if (activeWorkers < MAX_CONCURRENT_PDF_WORKERS) {
    activeWorkers += 1;
    return () => {
      activeWorkers -= 1;
      const next = waiters.shift();
      if (next) next();
    };
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  activeWorkers += 1;
  return () => {
    activeWorkers -= 1;
    const next = waiters.shift();
    if (next) next();
  };
}

function resolveWorkerEntry(): { path: string; execArgv?: string[] } | null {
  const js = join(__dirname, 'pdf-worker.js'); // compiled: nest build / node dist/main (dev + prod)
  if (existsSync(js)) return { path: js };
  const ts = join(__dirname, 'pdf-worker.ts'); // ts-node scripts (unit/e2e/contract)
  if (existsSync(ts)) return { path: ts, execArgv: ['-r', 'ts-node/register'] };
  return null;
}

function runPdfWorker(job: PdfJob): Promise<Buffer> {
  const entry = resolveWorkerEntry();
  if (!entry) {
    // Correctness fallback: build inline when the worker entry is missing.
    return Promise.resolve(
      job.kind === 'sales'
        ? buildSalesPdf(job.rows as SalesReportRow[], job.fromKey, job.toKey)
        : buildStatementsPdf(job.rows as StatementRow[], job.fromKey, job.toKey)
    );
  }
  return new Promise<Buffer>((resolve, reject) => {
    const worker = new Worker(entry.path, { execArgv: entry.execArgv ?? [] });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate().catch(() => undefined);
      reject(new Error('PDF worker timed out after ' + PDF_WORKER_TIMEOUT_MS / 1000 + 's'));
    }, PDF_WORKER_TIMEOUT_MS);
    worker.once('message', (msg: { ok: boolean; pdf?: Uint8Array; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // postMessage delivers Buffer fields as Uint8Array — normalize so the
      // worker path and the inline fallback return identical types.
      void worker.terminate().catch(() => undefined);
      if (msg.ok && msg.pdf) resolve(Buffer.from(msg.pdf));
      else reject(new Error(msg.error ?? 'PDF worker failed'));
    });
    worker.once('error', (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      reject(err);
    });
    worker.postMessage(job);
  });
}

async function runPdfWorkerGated(job: PdfJob): Promise<Buffer> {
  const release = await acquireWorkerSlot();
  try {
    return await runPdfWorker(job);
  } finally {
    release();
  }
}

export const buildSalesPdfOffloaded = (
  rows: SalesReportRow[],
  fromKey: string,
  toKey: string
): Promise<Buffer> => runPdfWorkerGated({ kind: 'sales', rows, fromKey, toKey });

export const buildStatementsPdfOffloaded = (
  rows: StatementRow[],
  fromKey: string,
  toKey: string
): Promise<Buffer> => runPdfWorkerGated({ kind: 'statements', rows, fromKey, toKey });
