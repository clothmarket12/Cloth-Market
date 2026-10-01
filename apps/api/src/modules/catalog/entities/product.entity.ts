import { Column, Entity, OneToMany, PrimaryColumn } from 'typeorm';
import { VariantEntity } from './variant.entity';

@Entity('products')
export class ProductEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', default: '' })
  description!: string;

  @Column({ type: 'text', nullable: true })
  brand!: string | null;

  @Column({ type: 'uuid', nullable: true })
  categoryId!: string | null;

  @Column({ default: 'std' })
  taxClass!: string;

  @Column({ type: 'varchar' })
  status!: string;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  images!: string[];

  @Column({ type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;

  @OneToMany(() => VariantEntity, (v) => v.product)
  variants!: VariantEntity[];
}
