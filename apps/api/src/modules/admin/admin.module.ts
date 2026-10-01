import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

// Platform administration (FR-ADM-001..008).
@Module({
  imports: [BillingModule],
  controllers: [AdminController],
  providers: [AdminService]
})
export class AdminModule {}
