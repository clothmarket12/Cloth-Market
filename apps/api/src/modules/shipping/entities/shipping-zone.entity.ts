import { Column, Entity, PrimaryColumn } from 'typeorm';

const bigintNumber = {
  to: (v: number): number => v,
  from: (v: string | number | null): number | null => (v === null ? null : Number(v))
};

@Entity('shipping_zones')
export class ShippingZoneEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'text' })
  city!: string;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  areas!: string[];

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  chargePaisa!: number;

  @Column({ type: 'bigint', nullable: true, transformer: bigintNumber })
  freeAbovePaisa!: number | null;

  @Column({ type: 'int', default: 3 })
  deliveryDays!: number;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
