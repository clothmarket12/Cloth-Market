import { Body, Controller, Get, Headers, HttpException, Param, Post, Query } from '@nestjs/common';
import { requireTenant } from '../../common/tenant/tenant-context';
import { PinService } from '../auth/pin.service';
import { ApproveReturnDto, RejectReturnDto } from './dto/returns.dto';
import { ReturnsService } from './returns.service';

// FR-ORD-008 / P3-H06: tenant-scoped return management (owner/manager or PIN-elevated staff).
@Controller('returns')
export class ReturnsController {
  constructor(
    private readonly returns: ReturnsService,
    private readonly pin: PinService
  ) {}

  private async assertReturnAuthorized(role: string, tenantId: string, elevationToken?: string): Promise<void> {
    if (role === 'owner' || role === 'manager' || role === 'admin') {
      return;
    }
    if (await this.pin.checkElevationAsync(elevationToken, 'pos_sensitive', tenantId, true)) {
      return;
    }
    throw new HttpException(
      { code: 'PIN_REQUIRED', message: 'Manager PIN or owner/manager role required to resolve returns', field: 'pin' },
      403
    );
  }

  @Get()
  async list(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string
  ) {
    const ctx = requireTenant();
    if (status && !['pending', 'approved', 'rejected'].includes(status)) {
      throw new HttpException({ code: 'INVALID_STATUS', message: 'Invalid status filter' }, 400);
    }
    return this.returns.list(ctx.tenantId, status, Number(page ?? 1), Number(pageSize ?? 50));
  }

  @Post(':id/approve')
  async approve(
    @Param('id') id: string,
    @Body() dto: ApproveReturnDto,
    @Headers('x-elevation-token') elevationToken?: string
  ) {
    const ctx = requireTenant();
    await this.assertReturnAuthorized(ctx.role, ctx.tenantId, elevationToken);
    return this.returns.approve(ctx.tenantId, ctx.userId, id, { restock: dto.restock ?? false, resolution: dto.resolution });
  }

  @Post(':id/reject')
  async reject(
    @Param('id') id: string,
    @Body() dto: RejectReturnDto,
    @Headers('x-elevation-token') elevationToken?: string
  ) {
    const ctx = requireTenant();
    await this.assertReturnAuthorized(ctx.role, ctx.tenantId, elevationToken);
    return this.returns.reject(ctx.tenantId, ctx.userId, id, dto.note);
  }
}
