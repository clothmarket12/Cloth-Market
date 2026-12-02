import { Column, Entity, PrimaryColumn } from 'typeorm';

const bigintNumber = {
  to: (v: number): number => v,
  from: (v: string | number | null): number | null => (v === null ? null : Number(v))
};

@Entity('invoices')
export class InvoiceEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid', nullable: true })
  orderId!: string | null;

  @Column({ type: 'varchar' })
  type!: string;

  @Column({ type: 'text' })
  number!: string;

  @Column({ type: 'bigint', transformer: bigintNumber })
  sequence!: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintNumber })
  totalPaisa!: number;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  taxBreakdown!: { taxClass: string; rateBps: number; amountPaisa: number }[];

  @Column({ type: 'bigint', nullable: true, transformer: bigintNumber })
  subtotalPaisa!: number | null;

  @Column({ type: 'bigint', nullable: true, transformer: bigintNumber })
  discountPaisa!: number | null;

  @Column({ type: 'bigint', nullable: true, transformer: bigintNumber })
  shippingPaisa!: number | null;

  @Column({ type: 'text', nullable: true })
  pdfUrl!: string | null;

  @Column({ type: 'boolean', default: false })
  voided!: boolean;

  @Column({ type: 'text', nullable: true })
  voidReason!: string | null;

  @Column({ type: 'uuid', nullable: true })
  createdBy!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;
}
