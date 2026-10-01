import { Module } from '@nestjs/common';
import { InMemoryLoyaltyRepository } from './in-memory-loyalty.repository';
import { LoyaltyController } from './loyalty.controller';
import { LoyaltyRepository } from './loyalty.repository';
import { TypeOrmLoyaltyRepository } from './typeorm-loyalty.repository';

const dbEnabled = !!process.env.DATABASE_URL;

// Loyalty ledger (FR-CRM-005): earns on paid orders, redeems at checkout.
@Module({
  controllers: [LoyaltyController],
  providers: dbEnabled
    ? [
        TypeOrmLoyaltyRepository,
        { provide: LoyaltyRepository, useFactory: (r: TypeOrmLoyaltyRepository) => r, inject: [TypeOrmLoyaltyRepository] }
      ]
    : [
        InMemoryLoyaltyRepository,
        { provide: LoyaltyRepository, useClass: InMemoryLoyaltyRepository }
      ],
  exports: [LoyaltyRepository]
})
export class LoyaltyModule {}
