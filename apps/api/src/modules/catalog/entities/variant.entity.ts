import { Column, Entity, JoinColumn, ManyToOne, OneToMany, PrimaryColumn } from 'typeorm';
import { BarcodeEntity } from './barcode.entity';
import { ProductEntity } from './product.entity';

// postgres int8 returns strings; convert to JS numbers for the API layer.
const bigintNumber = {
  to: (v: number): number => v,
  from: (v: string | number | null): number | null => (v === null ? null : Number(v))
};

@Entity('variants')
export class VariantEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  productId!: string;

  @ManyToOne(() => ProductEntity, (p) => p.variants, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'product_id' })
  product!: ProductEntity;

  @Column({ type: 'text' })
  sku!: string;

  @Column({ type: 'text', nullable: true })
  size!: string | null;

  @Column({ type: 'text', nullable: true })
  color!: string | null;

  @Column({ type: 'bigint', transformer: bigintNumber })
  pricePaisa!: number;

  @Column({ type: 'bigint', nullable: true, transformer: bigintNumber })
  compareAtPaisa!: number | null;

  @Column({ type: 'int', default: 0 })
  stock!: number;

  @Column({ type: 'int', default: 0 })
  lowStockThreshold!: number;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;

  @OneToMany(() => BarcodeEntity, (b) => b.variant)
  barcodes!: BarcodeEntity[];
}
