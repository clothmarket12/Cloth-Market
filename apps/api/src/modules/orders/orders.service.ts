import { Injectable } from '@nestjs/common';
import { UnitOfWork } from '../../database/unit-of-work';
import { CatalogRepository } from '../catalog/catalog.repository';
import { OrderRecord, OrdersRepository } from './orders.repository';

// Order orchestration that must be atomic across modules.
@Injectable()
export class OrdersService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly catalog: CatalogRepository,
    private readonly uow: UnitOfWork
  ) {}

  // BR-05/BR-11: cancelling an order restores deducted stock and marks the
  // lines restored in the same database transaction.
  async cancel(
    tenantId: string,
    orderId: string,
    reason: string | undefined,
    by: string
  ): Promise<{ order: OrderRecord; restoredItems: number }> {
    return this.uow.run(async () => {
      const order = await this.orders.transition(tenantId, orderId, 'cancelled', by, { reason });
      let restoredItems = 0;
      for (const item of order.items) {
        if (item.status === 'deducted' || item.status === 'reserved') {
          await this.catalog.adjustStock(
            tenantId,
            item.variantId,
            item.qty,
            'return',
            'order cancelled ' + order.number,
            by
          );
          restoredItems += item.qty;
        }
      }
      await this.orders.markItemsRestored(tenantId, orderId);
      return { order, restoredItems };
    });
  }
}

