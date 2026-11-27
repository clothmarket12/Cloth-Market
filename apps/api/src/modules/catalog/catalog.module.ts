import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BarcodeController } from './barcode.controller';
import { CatalogController, CatalogMediaController, CategoriesController, StockMovementsController } from './catalog.controller';
import { CatalogRepository } from './catalog.repository';
import { CatalogService } from './catalog.service';
import { LabelsController } from './labels.controller';
import { LabelService } from './label.service';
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
    ? [TypeOrmModule.forFeature([ProductEntity, VariantEntity, BarcodeEntity, StockMovementEntity]), NotificationsModule, AuthModule, BillingModule]
    : [NotificationsModule, AuthModule, BillingModule],
  controllers: [CatalogController, CategoriesController, BarcodeController, LabelsController, CatalogMediaController, StockMovementsController],
  providers: [
    CatalogService,
    LabelService,
    ...(dbEnabled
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
        ])
  ],
  exports: [CatalogRepository, CatalogService]
})
export class CatalogModule {}
