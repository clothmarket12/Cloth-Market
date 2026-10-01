import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { withTx } from '../../database/tx-context';

export interface NotificationInput {
  tenantId: string | null;
  channel: 'email' | 'sms' | 'whatsapp' | 'push' | 'in_app';
  template: string;
  recipient: string;
  payload: Record<string, unknown>;
}

export interface NotificationRecord {
  id?: string;
  tenantId: string | null;
  channel: string;
  template: string;
  recipient: string;
  status: 'queued' | 'sent' | 'failed';
  payload: Record<string, unknown>;
  error?: string;
  at: string;
}

// Bilingual-ready template catalogue (EN/UR comes with the template registry
// in P2; placeholders keep the structure per FR-NTF-002/003).
const TEMPLATES: Record<string, string> = {
  sale_completed: 'Sale {order} completed — {total}. Thank you for shopping with us!',
  order_placed: 'Order {order} placed — total {total}.',
  order_shipped: 'Your order {order} is on its way. Tracking: {tracking}',
  order_delivered: 'Order {order} delivered. Thank you for shopping with {shop}!',
  order_cancelled: 'Order {order} was cancelled.',
  return_approved: 'Your return for order {order} was approved — {resolution}.',
  return_rejected: 'Your return for order {order} was declined. {reason}',
  subscription_activated: 'Your {plan} plan is active until {until}.',
  subscription_cancelled: 'Your {plan} subscription was cancelled.',
  low_stock: 'Low stock: {sku} has {stock} left.'
};

@Injectable()
export class NotificationService {
  private readonly local: NotificationRecord[] = [];

  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  private render(template: string, payload: Record<string, unknown>): string {
    const source = TEMPLATES[template] ?? '{title}';
    return source.replace(/\{(\w+)\}/g, (_m, key: string) => String(payload[key] ?? ''));
  }

  // Dev dispatch: console adapters stand in for the SMS/email/WhatsApp
  // providers (FR-NTF-001). Production: outbox_events → BullMQ workers.
  private async dispatch(input: NotificationInput, body: string): Promise<{ status: 'sent' | 'failed'; error?: string }> {
    try {
      console.log('[DEV NOTIFY] ' + input.channel.toUpperCase() + ' → ' + input.recipient + ': ' + body);
      return { status: 'sent' };
    } catch (err) {
      return { status: 'failed', error: err instanceof Error ? err.message : String(err) };
    }
  }

  async send(input: NotificationInput): Promise<void> {
    const body = this.render(input.template, input.payload);
    const result = await this.dispatch(input, body);
    const record: NotificationRecord = {
      tenantId: input.tenantId,
      channel: input.channel,
      template: input.template,
      recipient: input.recipient,
      status: result.status,
      payload: input.payload,
      error: result.error,
      at: new Date().toISOString()
    };
    if (this.dataSource) {
      try {
        // The notifications table is RLS-protected: scope the insert with the
        // tenant GUC (transaction-local, same pattern as the repositories).
        await withTx(this.dataSource, async (em) => {
          await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', input.tenantId ?? '']);
          await em.query(
            'INSERT INTO notifications (tenant_id, channel, template, payload, status, error, sent_at) VALUES ($1, $2, $3, $4, $5, $6, now())',
            [input.tenantId, input.channel, input.template, JSON.stringify(input.payload), result.status, result.error ?? null]
          );
        });
      } catch (err) {
        console.error('[notify] persist failed:', err instanceof Error ? err.message : String(err));
      }
    }
    this.local.push(record);
    if (this.local.length > 500) this.local.splice(0, this.local.length - 500);
  }

  async list(tenantId: string): Promise<NotificationRecord[]> {
    if (this.dataSource) {
      try {
        const rows: {
          id: string; tenant_id: string | null; channel: string; template: string;
          payload: Record<string, unknown>; status: string; error: string | null; sent_at: Date | null;
        }[] = await withTx(this.dataSource, async (em) => {
          await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
          return em.query(
            'SELECT id, tenant_id, channel, template, payload, status, error, sent_at FROM notifications WHERE tenant_id = $1 OR tenant_id IS NULL ORDER BY sent_at DESC LIMIT 100',
            [tenantId]
          );
        });
        return rows.map((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          channel: r.channel,
          template: r.template,
          recipient: '',
          status: r.status as NotificationRecord['status'],
          payload: r.payload ?? {},
          error: r.error ?? undefined,
          at: new Date(r.sent_at ?? Date.now()).toISOString()
        }));
      } catch (err) {
        console.error('[notify] list failed:', err instanceof Error ? err.message : String(err));
      }
    }
    return [...this.local].reverse();
  }
}
