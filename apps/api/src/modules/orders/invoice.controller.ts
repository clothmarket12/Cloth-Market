import { Body, Controller, Headers, HttpException, Param, Post } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { requireTenant } from '../../common/tenant/tenant-context';
import { PinService } from '../auth/pin.service';
import { VoidInvoiceDto } from './dto/orders.dto';
import { OrdersRepository } from './orders.repository';

@Controller('invoices')
export class InvoiceController {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly audit: AuditService,
    private readonly pin: PinService
  ) {}

  // FR-INV-004 / BR-12: invoice void requires a PIN-verified elevation token.
  @Post(':invoiceId/void')
  async void(
    @Param('invoiceId') invoiceId: string,
    @Body() body: VoidInvoiceDto,
    @Headers('x-elevation-token') elevationToken?: string
  ) {
    const ctx = requireTenant();
    if (!this.pin.checkElevation(elevationToken, 'pos_sensitive')) {
      throw new HttpException(
        { code: 'PIN_REQUIRED', message: 'Staff PIN required to void an invoice', field: 'void' },
        403
      );
    }
    try {
      const invoice = await this.orders.voidInvoice(ctx.tenantId, invoiceId, body.reason);
      this.audit.record({
        actor: ctx.userId,
        tenantId: ctx.tenantId,
        action: 'invoice.void',
        resource: 'invoice/' + invoiceId,
        reason: body.reason
      });
      return invoice;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message === 'INVOICE_NOT_FOUND' ? 404 : message === 'ALREADY_VOIDED' ? 409 : 500;
      throw new HttpException(message, status);
    }
  }
}
