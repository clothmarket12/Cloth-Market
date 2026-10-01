import { Body, Controller, Get, HttpException, Param, Post, Query } from '@nestjs/common';
import { requireTenant } from '../../common/tenant/tenant-context';
import { ApproveReturnDto, RejectReturnDto } from './dto/returns.dto';
import { ReturnsService } from './returns.service';

// FR-ORD-008: tenant-scoped return management (staff/owner).
@Controller('returns')
export class ReturnsController {
  constructor(private readonly returns: ReturnsService) {}

  @Get()
  async list(@Query('status') status?: string) {
    const ctx = requireTenant();
    if (status && !['pending', 'approved', 'rejected'].includes(status)) {
      throw new HttpException({ code: 'INVALID_STATUS', message: 'Invalid status filter' }, 400);
    }
    return this.returns.list(ctx.tenantId, status);
  }

  @Post(':id/approve')
  async approve(@Param('id') id: string, @Body() dto: ApproveReturnDto) {
    const ctx = requireTenant();
    return this.returns.approve(ctx.tenantId, ctx.userId, id, { restock: dto.restock ?? false, resolution: dto.resolution });
  }

  @Post(':id/reject')
  async reject(@Param('id') id: string, @Body() dto: RejectReturnDto) {
    const ctx = requireTenant();
    return this.returns.reject(ctx.tenantId, ctx.userId, id, dto.note);
  }
}
