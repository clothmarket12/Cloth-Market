import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';

// One shared audit sink for the whole app (single instance across modules).
@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
