import { Body, Controller, Get, HttpException, Param, Post, Query } from '@nestjs/common';
import { IsNotEmpty, IsString } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { requireTenant } from '../../common/tenant/tenant-context';
import { CustomerRepository } from './customer.repository';

class MergeDto {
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
    const result = await this.customers.listCustomers(ctx.tenantId, q, Number(page) || 1, Number(pageSize) || 20);
    return {
      data: result.data,
      meta: { page: Number(page) || 1, page_size: Math.min(Number(pageSize) || 20, 100), total: result.total }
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
  async merge(@Body() dto: MergeDto) {
    const ctx = requireTenant();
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
      throw new HttpException(message, 404);
    }
  }
}
