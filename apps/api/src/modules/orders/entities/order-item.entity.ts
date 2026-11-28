import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { OrderEntity } from './order.entity';

const bigintNumber = {
  to: (v: number): number => v,
  from: (v: string | number | null): number | null => (v === null ? null : Number(v))
};

@Entity('order_items')
export class OrderItemEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  orderId!: string;

  @Column({ type: 'uuid' })
  variantId!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'text' })
  nameSnapshot!: string;

  @Column({ type: 'text' })
  skuSnapshot!: string;

  @Column({ type: 'int' })
  qty!: number;

  @Column({ type: 'bigint', transformer: bigintNumber })
  unitPricePaisa!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  discountPaisa!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  taxPaisa!: number;

  // cs-10: both checkout flows insert items 'deducted'; a fully returned or
  // cancelled line becomes 'restored'. 'reserved'/'refunded' exist only in
  // the order_item_status enum for compatibility and are never written.
  @Column({ type: 'varchar', default: 'deducted' })
  status!: string;

  @Column({ type: 'int', default: 0 })
  returnedQty!: number;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @ManyToOne(() => OrderEntity, (o) => o.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'order_id' })
  order!: OrderEntity;
}
