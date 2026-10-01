import { Column, Entity, PrimaryColumn } from 'typeorm';

const bigintNumber = {
  to: (v: number): number => v,
  from: (v: string | number | null): number | null => (v === null ? null : Number(v))
};

@Entity('plans')
export class PlanEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'bigint', transformer: bigintNumber })
  monthlyPricePaisa!: number;

  @Column({ type: 'bigint', transformer: bigintNumber })
  yearlyPricePaisa!: number;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  limits!: Record<string, number>;

  @Column({ type: 'int', default: 0 })
  commissionBps!: number;

  @Column({ type: 'bigint', nullable: true, transformer: bigintNumber })
  commissionCapPaisa!: number | null;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;
}
