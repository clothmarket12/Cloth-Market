import { Body, Controller, Delete, Get, HttpException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { PHONE_PATTERN } from '@clothmarket/shared';
import { IsArray, IsEmail, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, ValidateIf } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { CustomerRepository } from './customer.repository';
import { CustomersListQueryDto } from './dto/customers.dto';

export class MergeDto {
  @IsString()
  @IsNotEmpty()
  keep_id!: string;

  @IsString()
  @IsNotEmpty()
  merge_id!: string;
}

// cus-01: explicit lifecycle DTOs (FR-CRM-001/003).
export class CreateCustomerDto {
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  @IsNotEmpty()
  phone!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  addresses?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;
}

export class UpdateCustomerDto {
  // cus-01: name/addresses are NOT NULL columns — null would 500 at the DB.
  @IsOptional()
  @ValidateIf((_o: unknown, v: unknown) => v !== null)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string | null;

  @IsOptional()
  @ValidateIf((_o: unknown, v: unknown) => v !== null)
  @IsArray()
  @IsString({ each: true })
  addresses?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;
}

@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomerRepository, private readonly audit: AuditService) {}

  @Get()
  async list(@Query() query: CustomersListQueryDto) {
    const { q, page, page_size: pageSize, archived } = query;
    const ctx = requireTenant();
    const rawPage = Number(page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    const rawSize = Number(pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const result = await this.customers.listCustomers(ctx.tenantId, q, p, size, archived === '1');
    return {
      data: result.data,
      meta: { page: p, page_size: size, total: result.total }
    };
  }

  @Get(':customerId')
  async get(@Param('customerId') customerId: string) {
    const ctx = requireTenant();
    // cus-01: FR-CRM-002 detail — contacts, addresses, notes, order history
    // and invoices (bounded to 50 each).
    const customer = await this.customers.findCustomerDetail(ctx.tenantId, customerId);
    if (!customer) throw new HttpException('CUSTOMER_NOT_FOUND', 404);
    return customer;
  }

  // cus-01 / FR-CRM-003: explicit quick-add. Owner-only (staff quick-add at
  // POS keeps using POST /pos/carts/{id}/customer).
  @Post()
  @UseGuards(OwnerGuard)
  async create(@Body() dto: CreateCustomerDto) {
    const ctx = requireTenant();
    try {
      const customer = await this.customers.createCustomer(ctx.tenantId, dto);
      this.audit.record({
        actor: ctx.userId,
        tenantId: ctx.tenantId,
        action: 'customer.create',
        resource: 'customer/' + customer.id,
        reason: 'phone ' + customer.phone
      });
      return customer;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'PHONE_EXISTS') {
        throw new HttpException({ code: 'CUSTOMER_EXISTS', message: 'A customer with this phone already exists' }, 409);
      }
      throw err;
    }
  }

  // cus-01 / FR-CRM-001: field-level update; null clears email/city/notes.
  @Patch(':customerId')
  @UseGuards(OwnerGuard)
  async update(@Param('customerId') customerId: string, @Body() dto: UpdateCustomerDto) {
    const ctx = requireTenant();
    const hasAny = [dto.name, dto.email, dto.city, dto.addresses, dto.notes].some((v) => v !== undefined);
    if (!hasAny) throw new HttpException({ code: 'EMPTY_PATCH', message: 'At least one field is required' }, 400);
    const customer = await this.customers.updateCustomer(ctx.tenantId, customerId, { ...dto });
    if (!customer) throw new HttpException('CUSTOMER_NOT_FOUND', 404);
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'customer.update',
      resource: 'customer/' + customerId,
      after: { ...dto }
    });
    return customer;
  }

  // cus-01: soft archive — order references and history are preserved.
  @Delete(':customerId')
  @UseGuards(OwnerGuard)
  async archive(@Param('customerId') customerId: string) {
    const ctx = requireTenant();
    const ok = await this.customers.archiveCustomer(ctx.tenantId, customerId);
    if (!ok) throw new HttpException('CUSTOMER_NOT_FOUND', 404);
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'customer.archive',
      resource: 'customer/' + customerId
    });
    return { archived: true };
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
      // AUD-C1-010: map ONLY the repository's not-found code to 404. Any other
      // failure (malformed UUID -> Postgres 22P02, unique violation, connection
      // error) is rethrown so ProblemFilter applies its F-38 redaction and the
      // correct 400/500 status instead of leaking the raw DB message as a 404.
      if (message === 'CUSTOMER_NOT_FOUND') throw new HttpException('CUSTOMER_NOT_FOUND', 404);
      throw err;
    }
  }
}
