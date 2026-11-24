import { AsyncLocalStorage } from 'node:async_hooks';
import { DataSource, EntityManager } from 'typeorm';

// Ambient transaction propagation: repository operations join an outer
// transaction when one is running (UnitOfWork), so a POS checkout can commit
// stock + order + invoice + payment atomically (BR-05, NFR-013).
const storage = new AsyncLocalStorage<EntityManager>();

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
    try {
      return await dataSource.transaction((em) => storage.run(em, () => fn(em)));
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code !== '40001' && code !== '40P01') throw err;
      lastError = err;
    }
  }
  throw lastError;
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