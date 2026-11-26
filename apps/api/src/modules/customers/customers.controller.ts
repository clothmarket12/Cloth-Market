import { Body, Controller, Get, HttpException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { IsNotEmpty, IsString } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { CustomerRepository } from './customer.repository';

export class MergeDto {
  @IsString()
  @IsNotEmpty()
  keep_id!: string;

  @IsString()
  @IsNotEmpty()
  merge_id!: string;
}

@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomerRepository, private readonly audit: AuditService) {}

  @Get()
  async list(@Query('q') q?: string, @Query('page') page?: string, @Query('page_size') pageSize?: string) {
    const ctx = requireTenant();
    const rawPage = Number(page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    const rawSize = Number(pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const result = await this.customers.listCustomers(ctx.tenantId, q, p, size);
    return {
      data: result.data,
      meta: { page: p, page_size: size, total: result.total }
    };
  }

  @Get(':customerId')
  async get(@Param('customerId') customerId: string) {
    const ctx = requireTenant();
    const customer = await this.customers.findCustomer(ctx.tenantId, customerId);
    if (!customer) throw new HttpException('CUSTOMER_NOT_FOUND', 404);
    return customer;
  }

  @Post('merge')
  @UseGuards(OwnerGuard)
  async merge(@Body() dto: MergeDto) {
    const ctx = requireTenant();
    if (dto.keep_id === dto.merge_id) {
      throw new HttpException({ code: 'SELF_MERGE', message: 'keep_id and merge_id must differ' }, 400);
    }
    try {
      const customer = await this.customers.merge(ctx.tenantId, dto.keep_id, dto.merge_id);
      this.audit.record({
        actor: ctx.userId,
        tenantId: ctx.tenantId,
        action: 'customer.merge',
        resource: 'customer/' + dto.keep_id,
        reason: 'merged ' + dto.merge_id
      });
      return customer;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'SELF_MERGE') throw new HttpException({ code: 'SELF_MERGE', message: 'keep_id and merge_id must differ' }, 400);
      throw new HttpException(message, 404);
    }
  }
}
