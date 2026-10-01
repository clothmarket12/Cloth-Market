import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { VariantEntity } from './variant.entity';

@Entity('barcodes')
export class BarcodeEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  variantId!: string;

  @ManyToOne(() => VariantEntity, (v) => v.barcodes, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'variant_id' })
  variant!: VariantEntity;

  @Column({ type: 'varchar', length: 64 })
  code!: string;

  @Column({ type: 'varchar' })
  type!: string;

  @Column({ type: 'boolean', default: true })
  isActive!: boolean;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;
}
