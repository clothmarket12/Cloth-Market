import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { withTx } from './tx-context';

// Opens ONE database transaction around a composed operation (or reuses the
// ambient transaction when nested). All repositories that participate pick up
// the ambient EntityManager via tx-context (F-087).
@Injectable()
export class UnitOfWork {
  constructor(private readonly dataSource: DataSource) {}

  run<T>(fn: () => Promise<T>): Promise<T> {
    return withTx(this.dataSource, () => fn());
  }
}

// No-database fallback: just runs the function.
@Injectable()
export class NoopUnitOfWork {
  async run<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }
}
