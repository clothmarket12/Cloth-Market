import { Column, Entity, PrimaryColumn } from 'typeorm';

const bigintNumber = {
  to: (v: number): number => v,
  from: (v: string | number | null): number | null => (v === null ? null : Number(v))
};

@Entity('customers')
export class CustomerEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'varchar', length: 20 })
  phone!: string;

  @Column({ type: 'text', nullable: true })
  email!: string | null;

  // cus-01: free-text city captured from the storefront account form.
  @Column({ type: 'text', nullable: true })
  city!: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  addresses!: string[];

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @Column({ type: 'int', default: 0 })
  totalOrders!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  totalSpentPaisa!: number;

  @Column({ type: 'timestamptz', nullable: true })
  lastOrderAt!: Date | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;

  // cus-01: soft-archive marker (DELETE /customers); cleared by new activity.
  @Column({ type: 'timestamptz', nullable: true })
  archivedAt!: Date | null;
}
