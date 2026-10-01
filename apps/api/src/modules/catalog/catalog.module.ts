import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BarcodeController } from './barcode.controller';
import { CatalogController } from './catalog.controller';
import { CatalogRepository } from './catalog.repository';
import { BarcodeEntity } from './entities/barcode.entity';
import { ProductEntity } from './entities/product.entity';
import { StockMovementEntity } from './entities/stock-movement.entity';
import { VariantEntity } from './entities/variant.entity';
import { InMemoryCatalogRepository } from './in-memory-catalog.repository';
import { TypeOrmCatalogRepository } from './typeorm-catalog.repository';

const dbEnabled = !!process.env.DATABASE_URL;

// Owns products, variants, stock ledger (FR-CAT-*), barcode lookup (FR-BAR-001/002).
// With DATABASE_URL the TypeORM repository backs the seam (Postgres + RLS);
// otherwise the in-memory repository serves as the dev fallback.
@Module({
  imports: dbEnabled
    ? [TypeOrmModule.forFeature([ProductEntity, VariantEntity, BarcodeEntity, StockMovementEntity]), NotificationsModule, AuthModule]
    : [NotificationsModule, AuthModule],
  controllers: [CatalogController, BarcodeController],
  providers: dbEnabled
    ? [
        TypeOrmCatalogRepository,
        {
          provide: CatalogRepository,
          useFactory: (repo: TypeOrmCatalogRepository) => repo,
          inject: [TypeOrmCatalogRepository]
        }
      ]
    : [
        InMemoryCatalogRepository,
        { provide: CatalogRepository, useClass: InMemoryCatalogRepository }
      ],
  exports: [CatalogRepository]
})
export class CatalogModule {}
