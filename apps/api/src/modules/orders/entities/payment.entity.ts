import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { OrderEntity } from './order.entity';

const bigintNumber = {
  to: (v: number): number => v,
  from: (v: string | number | null): number | null => (v === null ? null : Number(v))
};

@Entity('payments')
export class PaymentEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid', nullable: true })
  invoiceId!: string | null;

  @Column({ type: 'uuid' })
  orderId!: string;

  @Column({ type: 'varchar' })
  method!: string;

  @Column({ type: 'text', nullable: true })
  gatewayRef!: string | null;

  @Column({ type: 'bigint', transformer: bigintNumber })
  amountPaisa!: number;

  @Column({ type: 'varchar', default: 'pending' })
  status!: string;

  @Column({ type: 'timestamptz', nullable: true })
  capturedAt!: Date | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  refunds!: unknown[];

  @Column({ type: 'uuid' })
  idempotencyKey!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @ManyToOne(() => OrderEntity, (o) => o.payments, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'order_id' })
  order!: OrderEntity;
}
