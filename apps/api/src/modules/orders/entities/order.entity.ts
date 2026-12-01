import { Column, Entity, OneToMany, PrimaryColumn } from 'typeorm';
import { OrderItemEntity } from './order-item.entity';
import { PaymentEntity } from './payment.entity';

const bigintNumber = {
  to: (v: number): number => v,
  from: (v: string | number | null): number | null => (v === null ? null : Number(v))
};

@Entity('orders')
export class OrderEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'text' })
  number!: string;

  @Column({ type: 'varchar' })
  source!: string;

  @Column({ type: 'varchar' })
  status!: string;

  @Column({ type: 'uuid', nullable: true })
  customerId!: string | null;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  customerSnapshot!: { name?: string; phone?: string; address?: string };

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  subtotalPaisa!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  discountPaisa!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  taxPaisa!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  shippingPaisa!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  totalPaisa!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  paidPaisa!: number;

  @Column({ type: 'boolean', default: false })
  codFlag!: boolean;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  timeline!: { status: string; at: string; by: string }[];

  @Column({ type: 'text', nullable: true })
  trackingNo!: string | null;

  /** Unguessable public tracking token (storefront orders, migration 035). */
  @Column({ type: 'text', nullable: true })
  trackingToken!: string | null;

  @Column({ type: 'bigint', nullable: true, transformer: bigintNumber })
  commissionPaisa!: number | null;

  /** loy-01: paisa value of loyalty points redeemed at checkout. */
  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  loyaltyRedeemedPaisa!: number;

  /**
   * SYS-API-002: exact number of points spent at checkout. NULL on legacy
   * rows (reversal falls back to paisa / current rate); new checkouts always
   * write it so reversals are rate-change-safe.
   */
  @Column({ type: 'bigint', nullable: true, transformer: bigintNumber })
  loyaltyRedeemedPoints!: number | null;

  /**
   * SYS2-backend-api-006: exact points AWARDED by this order's sale. NULL on
   * legacy rows (reversal falls back to paisa / the current earn rate); new
   * awards always write it so a divisor change cannot skew the clawback.
   */
  @Column({ type: 'bigint', nullable: true, transformer: bigintNumber })
  loyaltyEarnedPoints!: number | null;

  @Column({ type: 'uuid', nullable: true })
  createdBy!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;

  @OneToMany(() => OrderItemEntity, (i) => i.order)
  items!: OrderItemEntity[];

  @OneToMany(() => PaymentEntity, (p) => p.order)
  payments!: PaymentEntity[];
}
