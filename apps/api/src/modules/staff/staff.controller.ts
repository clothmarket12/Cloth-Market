import { Body, Controller, Delete, Get, HttpException, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { PHONE_PATTERN } from '@clothmarket/shared';
import { IsIn, IsNotEmpty, IsOptional, IsString, Matches } from 'class-validator';
import { AuditService } from '../../common/audit/audit.service';
import { OwnerGuard } from '../../common/tenant/owner.guard';
import { requireTenant } from '../../common/tenant/tenant-context';
import { StaffService } from './staff.service';

export class InviteStaffDto {
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;

  @IsIn(['staff', 'manager', 'owner'])
  role!: 'staff' | 'manager' | 'owner';

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;
}

export class UpdateRoleDto {
  @IsIn(['staff', 'manager', 'owner'])
  role!: 'staff' | 'manager' | 'owner';
}

// FR-AUTH-003 / F-054: owner manages staff. Listing is open to owner, manager, and staff;
// mutations are owner-only.
@Controller('staff')
export class StaffController {
  constructor(private readonly staff: StaffService, private readonly audit: AuditService) {}

  @Get()
  async list() {
    const ctx = requireTenant();
    if (ctx.role !== 'owner' && ctx.role !== 'manager' && ctx.role !== 'staff') {
      throw new HttpException({ code: 'OWNER_REQUIRED', message: 'Owner, manager, or staff role required' }, 403);
    }
    return this.staff.list(ctx.tenantId);
  }

  @Post('invite')
  @UseGuards(OwnerGuard)
  async invite(@Body() dto: InviteStaffDto) {
    const ctx = requireTenant();
    const result = await this.staff.invite(ctx.tenantId, dto.phone, dto.role, dto.name);
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'staff.invite',
      resource: 'staff/' + result.userId,
      after: { phone: result.phone, role: result.role }
    });
    return result;
  }

  @Patch(':userId')
  @UseGuards(OwnerGuard)
  async updateRole(@Param('userId') userId: string, @Body() dto: UpdateRoleDto) {
    const ctx = requireTenant();
    const updated = await this.staff.updateRole(ctx.tenantId, userId, dto.role, ctx.userId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'staff.update_role',
      resource: 'staff/' + userId,
      after: { role: dto.role }
    });
    return updated;
  }

  @Delete(':userId')
  @UseGuards(OwnerGuard)
  async remove(@Param('userId') userId: string) {
    const ctx = requireTenant();
    await this.staff.remove(ctx.tenantId, userId, ctx.userId);
    this.audit.record({
      actor: ctx.userId,
      tenantId: ctx.tenantId,
      action: 'staff.remove',
      resource: 'staff/' + userId
    });
    return { removed: true };
  }
}
