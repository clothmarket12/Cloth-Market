import { Body, Controller, Get, Headers, HttpException, Param, Post } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { requireTenant } from '../../common/tenant/tenant-context';
import { PinService } from '../auth/pin.service';
import { VoidInvoiceDto } from './dto/orders.dto';
import { OrdersRepository } from './orders.repository';
import { OrdersService } from './orders.service';

@Controller('invoices')
export class InvoiceController {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly ordersService: OrdersService,
    private readonly audit: AuditService,
    private readonly pin: PinService
  ) {}

  @Get(':invoiceId')
  async get(@Param('invoiceId') invoiceId: string) {
    const ctx = requireTenant();
    const existing = await this.orders.findInvoice(ctx.tenantId, invoiceId);
    if (!existing) throw new HttpException('INVOICE_NOT_FOUND', 404);
    return existing;
  }

  // FR-INV-004 / BR-12 / F-09 / F-18: invoice void requires a PIN-verified elevation token
  // and reverses stock/order/payment state atomically.
  @Post(':invoiceId/void')
  async void(
    @Param('invoiceId') invoiceId: string,
    @Body() body: VoidInvoiceDto,
    @Headers('x-elevation-token') elevationToken?: string
  ) {
    const ctx = requireTenant();
    if (!elevationToken) {
      throw new HttpException(
        { code: 'PIN_REQUIRED', message: 'Staff PIN required to void an invoice', field: 'void' },
        403
      );
    }
    try {
      const existing = await this.orders.findInvoice(ctx.tenantId, invoiceId);
      if (!existing) throw new Error('INVOICE_NOT_FOUND');
      if (existing.type !== 'sale') {
        throw new HttpException(
          { code: 'CANNOT_VOID_CREDIT_NOTE', message: 'Only sale invoices can be voided' },
          409
        );
      }
      if (existing.voided) throw new Error('ALREADY_VOIDED');

      if (!(await this.pin.checkElevationAsync(elevationToken, 'pos_sensitive', ctx.tenantId, true))) {
        throw new HttpException(
          { code: 'PIN_REQUIRED', message: 'Staff PIN required or elevation token already used', field: 'void' },
          403
        );
      }

      const invoice = await this.ordersService.voidInvoice(ctx.tenantId, existing.id, body.reason, ctx.userId);
      this.audit.record({
        actor: ctx.userId,
        tenantId: ctx.tenantId,
        action: 'invoice.void',
        resource: 'invoice/' + existing.id,
        reason: body.reason
      });
      return invoice;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      const status =
        message === 'INVOICE_NOT_FOUND'
          ? 404
          : message === 'ALREADY_VOIDED' || message === 'CANNOT_VOID_CREDIT_NOTE' || message === 'INVALID_TRANSITION'
            ? 409
            : 500;
      throw new HttpException(message, status);
    }
  }
}
