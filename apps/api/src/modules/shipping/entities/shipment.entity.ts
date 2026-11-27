import { Column, Entity, PrimaryColumn } from 'typeorm';

const bigintNumber = {
  to: (v: number): number => v,
  from: (v: string | number | null): number | null => (v === null ? null : Number(v))
};

@Entity('shipments')
export class ShipmentEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  orderId!: string;

  @Column({ type: 'text' })
  courier!: string;

  @Column({ type: 'text', nullable: true })
  trackingNo!: string | null;

  @Column({ type: 'text', nullable: true })
  labelUrl!: string | null;

  // shp-03 (2.16): booking references from the courier gateway.
  @Column({ type: 'text', nullable: true })
  gatewayBookingId!: string | null;

  @Column({ type: 'text', nullable: true })
  bookingStatus!: string | null;

  @Column({ type: 'text', nullable: true })
  bookingWarning!: string | null;

  @Column({ type: 'varchar', default: 'booked' })
  status!: string;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  codAmountPaisa!: number;

  @Column({ type: 'text', nullable: true })
  pickupCode!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  pickupCodeExpiresAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  deliveredAt!: Date | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
