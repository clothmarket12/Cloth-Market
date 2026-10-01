import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { runInTx } from './tx-context';

// Opens ONE database transaction around a composed operation. All repositories
// that participate pick up the ambient EntityManager via tx-context.
@Injectable()
export class UnitOfWork {
  constructor(private readonly dataSource: DataSource) {}

  run<T>(fn: () => Promise<T>): Promise<T> {
    return this.dataSource.transaction((em) => runInTx(em, fn));
  }
}

// No-database fallback: just runs the function.
@Injectable()
export class NoopUnitOfWork {
  async run<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }
}
