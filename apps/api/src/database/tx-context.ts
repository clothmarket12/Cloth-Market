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
  return dataSource.transaction((em) => storage.run(em, () => fn(em)));
}
