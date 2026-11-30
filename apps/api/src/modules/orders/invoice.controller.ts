import {
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  Param,
  Post,
  Query,
  Res,
  StreamableFile
} from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { requireTenant } from '../../common/tenant/tenant-context';
import { PinService } from '../auth/pin.service';
import { VoidInvoiceDto } from './dto/orders.dto';
import { createHash } from 'node:crypto';
import { buildInvoicePdf } from './invoice-pdf';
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

  // FR-INV-003: print-ready A4 invoice PDF. Resolves the trimmed path value
  // by invoice number first, then uuid id (repository findInvoicePdfData).
  @Get(':invoiceId/pdf')
  async pdf(
    @Param('invoiceId') invoiceId: string,
    @Query('format') formatRaw: string | undefined,
    @Res({ passthrough: true }) res: any
  ): Promise<StreamableFile> {
    const ctx = requireTenant();
    const format = (formatRaw ?? 'a4').trim();
    if (format !== 'a4') {
      throw new HttpException(
        { code: 'VALIDATION_ERROR', message: 'format must be "a4"' },
        400
      );
    }
    const data = await this.orders.findInvoicePdfData(ctx.tenantId, invoiceId);
    if (!data) {
      throw new HttpException(
        { code: 'INVOICE_NOT_FOUND', message: 'Invoice not found' },
        404
      );
    }
    const pdf = buildInvoicePdf(data);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(pdf.length));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="invoice-${sanitizeInvoiceFilename(data.invoice.number)}.pdf"`
    );
    return new StreamableFile(pdf);
  }

  // FR-INV-004 / BR-12 / F-09 / F-18: invoice void requires a PIN-verified elevation token
  // and reverses stock/order/payment state atomically.
  @Post(':invoiceId/void')
  async void(
    @Param('invoiceId') invoiceId: string,
    @Body() body: VoidInvoiceDto,
    @Headers('x-elevation-token') elevationToken?: string,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    const ctx = requireTenant();
    if (!elevationToken) {
      throw new HttpException(
        { code: 'PIN_REQUIRED', message: 'Staff PIN required to void an invoice', field: 'void' },
        403
      );
    }
    // APIDB-003: void idempotency reuses checkout_idempotency under a distinct
    // namespace. Replay BEFORE consuming the elevation token so a retry of an
    // already-voided invoice returns the stored voided invoice instead of
    // 403 PIN_REQUIRED (stale token) or 409 ALREADY_VOIDED.
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ invoiceId, reason: body.reason }))
      .digest('hex');
    const nsKey = idempotencyKey ? 'void:' + idempotencyKey : undefined;
    if (nsKey) {
      try {
        const replay = await this.orders.getCheckoutReplay(ctx.tenantId, nsKey, requestHash);
        if (replay) return replay;
      } catch (err) {
        if (err instanceof Error && err.message === 'IDEMPOTENCY_KEY_REUSED') {
          throw new HttpException(
            { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Idempotency-Key was already used with a different void payload' },
            409
          );
        }
        throw err;
      }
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

      const invoice = await this.ordersService.voidInvoice(
        ctx.tenantId,
        existing.id,
        body.reason,
        ctx.userId,
        nsKey ? { key: nsKey, requestHash } : undefined
      );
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
      // AUD-C2-009: map known domain codes, then rethrow everything else so
      // ProblemFilter emits the redacted generic INTERNAL_ERROR body instead of
      // leaking a raw driver/TypeORM message.
      if (message === 'INVOICE_NOT_FOUND') throw new HttpException(message, 404);
      if (
        message === 'ALREADY_VOIDED' ||
        message === 'CANNOT_VOID_CREDIT_NOTE' ||
        message === 'INVALID_TRANSITION' ||
        message === 'IDEMPOTENCY_KEY_REUSED'
      ) {
        throw new HttpException(message, 409);
      }
      throw err;
    }
  }
}

/** Header-safe filename segment (no quotes/CR/LF/backslash). */
function sanitizeInvoiceFilename(segment: string): string {
  const clean = segment.replace(/[^\w.-]/g, '_');
  return (clean.length > 0 ? clean : 'invoice').slice(0, 80);
}
