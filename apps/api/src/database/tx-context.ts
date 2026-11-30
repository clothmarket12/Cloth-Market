import { AsyncLocalStorage } from 'node:async_hooks';
import { DataSource, EntityManager } from 'typeorm';

// Ambient transaction propagation: repository operations join an outer
// transaction when one is running (UnitOfWork), so a POS checkout can commit
// stock + order + invoice + payment atomically (BR-05, NFR-013).
const storage = new AsyncLocalStorage<EntityManager>();

// AUD-C4-016: per-transaction outcome. Fire-and-forget work (AuditService)
// captures the ambient EntityManager and may only learn that its runner was
// released AFTER a COMMIT or after a ROLLBACK — TypeORM releases the runner in
// both cases and the "released" error alone cannot tell them apart. Recording
// the settled outcome (as a promise, so a reader that races the transaction's
// own resolution still gets the answer) lets such a sink decide correctly.
export type TxOutcome = 'committed' | 'rolled-back';
const txOutcomes = new WeakMap<EntityManager, Promise<TxOutcome>>();

/**
 * Outcome of the transaction that owns `em`, or undefined when `em` is not a
 * tracked UnitOfWork transaction. Resolves once the transaction commits or
 * rolls back.
 */
export function getTxOutcome(em: EntityManager | undefined): Promise<TxOutcome> | undefined {
  return em ? txOutcomes.get(em) : undefined;
}

export function getTxEntityManager(): EntityManager | undefined {
  return storage.getStore();
}

export function runInTx<T>(em: EntityManager, fn: () => Promise<T>): Promise<T> {
  return storage.run(em, fn);
}

export async function withTx<T>(dataSource: DataSource, fn: (em: EntityManager) => Promise<T>): Promise<T> {
  const ambient = getTxEntityManager();
  if (ambient) return fn(ambient);
  // Cycle-4 reliability: retry transient serialization/deadlock failures
  // (SQLSTATE 40001/40P01) up to 3 times with jittered backoff before
  // surfacing the error. Callbacks must be side-effect-free outside the
  // transaction, which every repository honors (work happens via `em`).
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 20 + Math.floor(Math.random() * 60) * attempt));
    }
    // Capture the runner + record its outcome. The deferred promise is stored
    // before the callback runs so any captured ambient manager can await it.
    let settleOutcome: (outcome: TxOutcome) => void = () => undefined;
    const outcome = new Promise<TxOutcome>((resolve) => {
      settleOutcome = resolve;
    });
    try {
      const result = await dataSource.transaction((em) => {
        txOutcomes.set(em, outcome);
        return storage.run(em, () => fn(em));
      });
      settleOutcome('committed');
      return result;
    } catch (err) {
      settleOutcome('rolled-back');
      const code =
        err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code !== '40001' && code !== '40P01') throw err;
      lastError = err;
    }
  }
  throw lastError;
}
/**
 * PERF-007: read path without an explicit transaction. Acquires ONE pooled
 * connection, sets the RLS context once (session-local) and runs the callback
 * in autocommit — no BEGIN/COMMIT round trips and no open transaction slot,
 * so a single-statement read drops from 4 to 3 round trips and the pool no
 * longer churns transactions for GET traffic. The setting is reset to ''
 * before release, and new pooled connections start with an empty GUC (see
 * database.module.ts), so a stale tenant context can only survive a failed
 * reset on a reused connection — and every consumer sets the GUC before
 * querying (withRead or scope), so the exposure is theoretical (RLS
 * fail-closed). When an ambient UnitOfWork transaction is running, the
 * callback joins it and the GUC is set transaction-locally for exact parity
 * with the per-call scope() semantics.
 */
export async function withRead<T>(
  dataSource: DataSource,
  tenantId: string,
  fn: (em: EntityManager) => Promise<T>
): Promise<T> {
  const ambient = getTxEntityManager();
  if (ambient) {
    // Exact parity with scope(): set transaction-locally so a nested read
    // never runs under the wrong tenant's GUC even if the outer UoW skipped
    // its own scope() (pos.service.ts multi-tenant compositions).
    await ambient.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
    return fn(ambient);
  }
  const qr = dataSource.createQueryRunner();
  try {
    await qr.connect();
    try {
      await qr.query('SELECT set_config($1, $2, false)', ['app.tenant_id', tenantId]);
      return await fn(qr.manager);
    } finally {
      try {
        await qr.query("SELECT set_config('app.tenant_id', '', false)");
      } catch (err) {
        console.error('[db] withRead reset failed:', err instanceof Error ? err.message : String(err));
      }
    }
  } finally {
    await qr.release();
  }
}
/**
 * Run async work OUTSIDE any ambient transaction context. Background jobs
 * (e.g. the outbox worker) must use this so they never join a caller's
 * transaction — joining would bind them to a query runner that gets released
 * as soon as the caller commits.
 */
export function runWithoutTx<T>(fn: () => Promise<T>): Promise<T> {
  return storage.run(undefined as unknown as EntityManager, fn);
}