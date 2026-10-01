import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit/audit.module';
import { CatalogModule } from '../catalog/catalog.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ReturnsController } from './returns.controller';
import { ReturnsService } from './returns.service';

// FR-ORD-008: customer returns portal (tenant side).
@Module({
  imports: [CatalogModule, AuditModule, NotificationsModule],
  controllers: [ReturnsController],
  providers: [ReturnsService]
})
export class ReturnsModule {}
