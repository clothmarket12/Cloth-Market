import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { logJson } from '../../common/observability/json-log';
import { withRead, withTx } from '../../database/tx-context';
import { OutboxService, type OutboxEvent } from './outbox.service';
import { SmsGatewayService } from './sms-gateway.service';

export interface NotificationInput {
  tenantId: string | null;
  channel: 'email' | 'sms' | 'whatsapp' | 'push' | 'in_app';
  template: string;
  recipient: string;
  payload: Record<string, unknown>;
  /** E12: preferred rendering language; defaults to 'en' when absent. */
  lang?: 'en' | 'ur';
  /**
   * SYS5-API-003: dispatch inline WITHOUT persisting the notification row and
   * WITHOUT an outbox event — for payloads that must never reach
   * notifications.payload (e.g. the raw login-2FA code). The rendered body
   * and payload still travel through the gateway transport itself; only the
   * DB write is skipped. The dispatch outcome is returned to the caller.
   */
  transient?: boolean;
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
  readAt?: string | null;
  createdAt?: string;
}

export type NotificationLang = 'en' | 'ur';

// Bilingual template catalogue (E12 / FR-NTF-002/003): EN/UR variants for
// every notification. {key} placeholders are substituted at render time.
// Urdu is natural Pakistani customer-facing language aligned with the
// mobile/web dictionaries.
const TEMPLATES: Record<string, { en: string; ur: string }> = {
  sale_completed: {
    en: 'Sale {order} completed — {total}. Thank you for shopping with us!',
    ur: 'فروخت {order} مکمل ہوئی — {total}۔ ہمارے ساتھ خریداری کا شکریہ!'
  },
  login_2fa: {
    en: 'Your ClothMarket sign-in code is {code} (valid {minutes} minutes).',
    ur: 'آپ کا کلوتھ مارکیٹ سائن ان کوڈ {code} ہے ({minutes} منٹ کے لیے درست)۔'
  },
  order_placed: {
    // SYS3-WEB-004: the confirmation carries the public tracking link so the
    // customer can follow the order without hunting for the track page.
    en: 'Order {order} placed — total {total}. Track: {track}',
    ur: 'آرڈر {order} درج ہو گیا — کل رقم {total}۔ ٹریکنگ: {track}'
  },
  order_shipped: {
    en: 'Your order {order} is on its way. Tracking: {tracking}',
    ur: 'آپ کا آرڈر {order} روانہ ہو چکا ہے۔ ٹریکنگ: {tracking}'
  },
  order_delivered: {
    en: 'Order {order} delivered. Thank you for shopping with {shop}!',
    ur: 'آرڈر {order} ڈیلیور ہو گیا۔ {shop} کے ساتھ خریداری کا شکریہ!'
  },
  order_cancelled: {
    en: 'Order {order} was cancelled.',
    ur: 'آرڈر {order} منسوخ کر دیا گیا۔'
  },
  return_approved: {
    en: 'Your return for order {order} was approved — {resolution}.',
    ur: 'آرڈر {order} کی واپسی منظور ہو گئی — {resolution}۔'
  },
  return_rejected: {
    en: 'Your return for order {order} was declined. {reason}',
    ur: 'آرڈر {order} کی واپسی مسترد کر دی گئی۔ {reason}'
  },
  // adm-16: dispute case remedies.
  dispute_refunded: {
    en: 'Refund of {amount} for order {order} has been issued.',
    ur: 'آرڈر {order} کی رقم {amount} واپس کر دی گئی۔'
  },
  dispute_ruling: {
    en: 'Your dispute for order {order} was reviewed: {resolution}',
    ur: 'آرڈر {order} کے تنازع کا فیصلہ: {resolution}'
  },
  // APIDB-014: owner alert when a webhook endpoint crosses the failure threshold.
  webhook_disabled: {
    en: 'Webhook endpoint {url} was disabled after 20 consecutive delivery failures.',
    ur: 'ویب ہک اینڈ پوائنٹ {url} مسلسل 20 ناکام ڈیلیوریوں کے بعد غیر فعال کر دیا گیا۔'
  },
  subscription_activated: {
    en: 'Your {plan} plan is active until {until}.',
    ur: 'آپ کا {plan} پلان {until} تک فعال ہے۔'
  },
  subscription_cancelled: {
    en: 'Your {plan} subscription was cancelled.',
    ur: 'آپ کی {plan} سبسکرپشن منسوخ کر دی گئی۔'
  },
  // SYS-ADM-001: dunning lifecycle notices (scheduled/admin pass).
  subscription_overdue: {
    en: 'Your {plan} subscription for {shop} is overdue (period ended {until}). Renew to avoid suspension.',
    ur: 'آپ کی دکان {shop} کی {plan} سبسکرپشن کی مدت {until} تک ختم ہو گئی ہے۔ معطلی سے بچنے کے لیے تجدید کریں۔'
  },
  subscription_suspended: {
    en: 'Your {shop} subscription is suspended because the {plan} period ended {until}. Selling is blocked until you renew.',
    ur: 'آپ کی دکان {shop} کی {plan} سبسکرپشن {until} کو ختم ہونے کے باعث معطل ہے۔ تجدید تک فروخت بند رہے گی۔'
  },
  // dash-08: paid plan request captured; activation waits for verification.
  subscription_payment_pending: {
    en: 'We received your payment reference for {plan}. The platform will activate your plan once the payment is verified.',
    ur: 'آپ کے {plan} پلان کی ادائیگی کا حوالہ موصول ہو گیا ہے۔ ادائیگی کی تصدیق کے بعد آپ کا پلان فعال کر دیا جائے گا۔'
  },
  low_stock: {
    en: 'Low stock: {sku} has {stock} left.',
    ur: 'کم اسٹاک: {sku} کے صرف {stock} باقی ہیں۔'
  },
  pickup_code_issued: {
    en: 'Your pickup code for order {order} at {shop} is {code}.',
    ur: 'آرڈر {order} کے لیے {shop} پر آپ کا پک اپ کوڈ {code} ہے۔'
  },
  // adm-17: admin decision notifications (FR-ONB-002, FR-ADM-005, FR-NTF-002).
  shop_approved: {
    en: 'Good news — your shop {shop} has been approved and is live!',
    ur: 'خوشخبری! آپ کی دکان {shop} منظور ہو گئی ہے اور اب لائیو ہے!'
  },
  shop_rejected: {
    en: 'Your shop {shop} application was rejected. {reason}',
    ur: 'آپ کی دکان {shop} کی درخواست مسترد کر دی گئی۔ {reason}'
  },
  shop_suspended: {
    en: 'Your shop {shop} has been suspended. {reason}',
    ur: 'آپ کی دکان {shop} معطل کر دی گئی ہے۔ {reason}'
  },
  shop_reactivated: {
    en: 'Your shop {shop} is active again.',
    ur: 'آپ کی دکان {shop} دوبارہ فعال ہو گئی ہے۔'
  },
  dispute_resolved: {
    en: 'Dispute about {target} was resolved. {resolution}',
    ur: '{target} کا تنازع حل ہو گیا۔ {resolution}'
  },
  dispute_dismissed: {
    en: 'Dispute about {target} was dismissed. {resolution}',
    ur: '{target} کا تنازع خارج کر دیا گیا۔ {resolution}'
  }
};

/**
 * Pure template renderer (E12): substitute {key} placeholders from payload.
 * Unknown templates fall back to the legacy EN '{title}' shape; missing
 * placeholders render as empty strings; a missing language variant falls
 * back to EN.
 */
export function renderTemplate(
  template: string,
  lang: NotificationLang,
  payload: Record<string, unknown>
): string {
  const entry = TEMPLATES[template];
  const source = entry?.[lang] ?? entry?.en ?? '{title}';
  return source.replace(/\{(\w+)\}/g, (_m, key: string) => String(payload[key] ?? ''));
}

@Injectable()
export class NotificationService {
  private readonly local: NotificationRecord[] = [];

  constructor(
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    private readonly outbox?: OutboxService,
    private readonly smsGateway?: SmsGatewayService
  ) {
    this.outbox?.registerHandler('notification', (event) => this.processOutboxEvent(event));
  }

  // Dev dispatch / PR4-02 / P5-B06: Gateway adapter boundary with AbortSignal.timeout(5000),
  // structured error logging, and resilient fallback handling.
  private async dispatch(input: NotificationInput, body: string): Promise<{ status: 'sent' | 'failed'; error?: string }> {
    const startedAt = Date.now();

    // SEC-011: SMS goes through the single SmsGatewayService adapter shared
    // with OtpService — one gateway contract, one configuration source of
    // truth. Failures return 'failed' so the outbox retries and the admin
    // outbox view surfaces the truth instead of a fake 'sent'. The adapter
    // already logs GATEWAY_BOUNDARY_ERROR, so no double logging here.
    if (input.channel === 'sms') {
      try {
        await (this.smsGateway ?? new SmsGatewayService()).send(input.recipient, body, {
          payload: input.payload
        });
        return { status: 'sent' };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { status: 'failed', error: message };
      }
    }

    // Non-SMS channels keep the existing external-gateway / console fallback.
    const gatewayUrl = process.env.NOTIFY_GATEWAY_URL || process.env.GATEWAY_URL;

    // If an external gateway endpoint is configured, invoke it with 5000ms timeout
    if (gatewayUrl && typeof fetch === 'function') {
      try {
        const res = await fetch(gatewayUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(process.env.SMS_API_KEY ? { Authorization: `Bearer ${process.env.SMS_API_KEY}` } : {})
          },
          body: JSON.stringify({
            channel: input.channel,
            recipient: input.recipient,
            message: body,
            payload: input.payload
          }),
          signal: AbortSignal.timeout(5000)
        });

        if (!res.ok) {
          const isTransient = res.status >= 500 || res.status === 429;
          this.logGatewayError({
            gateway: 'external_notification_gateway',
            channel: input.channel,
            recipient: input.recipient,
            status: res.status,
            durationMs: Date.now() - startedAt,
            transient: isTransient,
            error: `Gateway HTTP ${res.status}: ${res.statusText}`
          });
          return { status: 'failed', error: `HTTP ${res.status}` };
        }
        return { status: 'sent' };
      } catch (err: any) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        this.logGatewayError({
          gateway: 'external_notification_gateway',
          channel: input.channel,
          recipient: input.recipient,
          durationMs: Date.now() - startedAt,
          transient: true,
          error: isTimeout ? 'Gateway request timed out after 5000ms' : (err?.message || String(err))
        });
        // Resilient fallback: keep the message observable in dev/test without
        // leaking the notification body (OTP code / order PII) into prod logs.
        if (process.env.NODE_ENV !== 'production') {
          console.warn(`[NOTIFY GATEWAY FALLBACK] ${input.channel.toUpperCase()} to ${input.recipient}: ${body}`);
        }
        return { status: 'failed', error: isTimeout ? 'GATEWAY_TIMEOUT' : (err?.message || 'GATEWAY_ERROR') };
      }
    }

    try {
      // AUD-C2-007: the console provider is a development convenience only.
      // In production a missing gateway must fail closed instead of writing
      // the raw recipient (phone) and rendered body to stdout.
      if (process.env.NODE_ENV === 'production') {
        return { status: 'failed', error: 'NOTIFY_GATEWAY_URL not configured' };
      }
      console.log('[DEV NOTIFY] ' + input.channel.toUpperCase() + ' → ' + input.recipient + ': ' + body);
      return { status: 'sent' };
    } catch (err) {
      this.logGatewayError({
        gateway: 'console_provider',
        channel: input.channel,
        recipient: input.recipient,
        durationMs: Date.now() - startedAt,
        transient: false,
        error: err instanceof Error ? err.message : String(err)
      });
      return { status: 'failed', error: err instanceof Error ? err.message : String(err) };
    }
  }

  private logGatewayError(details: {
    gateway: string;
    channel: string;
    recipient: string;
    status?: number;
    durationMs: number;
    transient: boolean;
    error: string;
  }): void {
    // AUD-C1-005: route through logJson so `recipient` (phone) is redacted.
    logJson('warn', 'GATEWAY_BOUNDARY_ERROR', {
      type: 'GATEWAY_BOUNDARY_ERROR',
      ...details
    });
  }

  async send(input: NotificationInput): Promise<{ status: 'sent' | 'failed'; error?: string } | void> {
    // SYS5-API-003: transient dispatch — render + send inline and NEVER write
    // the notification row (nor enqueue an outbox event), so a sensitive
    // payload value (the raw login-2FA code) cannot end up persisted in
    // notifications.payload. The dispatch outcome is returned so callers can
    // log delivery failures.
    if (input.transient === true) {
      const body = renderTemplate(input.template, input.lang ?? 'en', input.payload);
      const result = await this.dispatch(input, body);
      this.pushLocal({
        ...input,
        status: result.status,
        error: result.error,
        at: new Date().toISOString()
      });
      return result;
    }

    // In-memory fallback (no DB configured): dispatch inline, keep only the
    // local ring buffer.
    if (!this.dataSource) {
      const body = renderTemplate(input.template, input.lang ?? 'en', input.payload);
      const result = await this.dispatch(input, body);
      this.pushLocal({
        ...input,
        status: result.status,
        error: result.error,
        at: new Date().toISOString()
      });
      return;
    }

    // Persist the record as 'queued' and enqueue the delivery event in the
    // SAME transaction — the outbox worker (Postgres, migration 019) will
    // dispatch it and flip the status to sent/failed.
    await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', input.tenantId ?? '']);
      let id: string | null = null;
      if (input.tenantId === null) {
        // F-023: Platform-wide notifications (tenant_id IS NULL) use SECURITY DEFINER helper after RLS tightening.
        const raw: { id: string }[] = await em.query(
          'SELECT platform_create_notification($1::notification_channel, $2, $3, $4::jsonb)::text AS id',
          [input.channel, input.template, input.recipient, JSON.stringify(input.payload)]
        );
        id = raw?.[0]?.id ?? null;
      } else {
        const raw = await em.query(
          "INSERT INTO notifications (tenant_id, channel, template, recipient, payload, status, error, sent_at) VALUES ($1, $2, $3, $4, $5, 'queued', NULL, NULL) RETURNING id",
          [input.tenantId, input.channel, input.template, input.recipient, JSON.stringify(input.payload)]
        );
        const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
        id = (rows?.[0]?.id as string | undefined) ?? null;
      }
      // SEC-013 (6.41): the outbox payload carries ONLY the row reference +
      // locale — never the recipient (phone) or message body, so a leak of
      // outbox_events exposes no PII. The worker re-reads the row at
      // dispatch time.
      await this.outbox!.enqueue(em, 'notification', input.tenantId, {
        notificationId: id,
        tenantId: input.tenantId,
        lang: input.lang ?? 'en'
      });
    });
    this.pushLocal({ ...input, status: 'queued', at: new Date().toISOString() });
    this.outbox?.kick();
  }

  /** Outbox handler: render + dispatch, then update the queued record. */
  async processOutboxEvent(event: OutboxEvent): Promise<void> {
    const p = event.payload as {
      notificationId?: string | null;
      tenantId: string | null;
      channel?: NotificationInput['channel'];
      template?: string;
      recipient?: string;
      payload?: Record<string, unknown>;
      lang?: NotificationInput['lang'];
    };
    // SEC-013 (6.41): re-read the notification row so the outbox payload can
    // stay PII-free. Legacy pre-deploy events still carry the fields inline
    // and keep working.
    let row: {
      channel: NotificationInput['channel'];
      template: string;
      recipient: string;
      payload: Record<string, unknown>;
    } | null = null;
    if (this.dataSource && p.notificationId) {
      row = await this.readNotificationRow(p.notificationId, p.tenantId);
    }
    const channel = row?.channel ?? p.channel;
    const template = row?.template ?? p.template;
    const recipient = row?.recipient ?? p.recipient;
    const payload = row?.payload ?? p.payload;
    if (!channel || !template || recipient === undefined || !payload) {
      throw new Error('notification row missing and no inline payload (SEC-013 compact event)');
    }
    const body = renderTemplate(template, p.lang ?? 'en', payload);
    const result = await this.dispatch(
      { tenantId: p.tenantId, channel, template, recipient, payload },
      body
    );
    if (this.dataSource && p.notificationId) {
      await withTx(this.dataSource, async (em) => {
        await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', p.tenantId ?? '']);
        if (p.tenantId === null) {
          await em.query(
            'SELECT platform_update_notification_status($1::uuid, $2::notification_status, $3)',
            [p.notificationId, result.status, result.error ?? null]
          );
        } else {
          // $3 carries the boolean so Postgres doesn't have to reconcile $1
          // against both the enum column and the 'sent' literal.
          await em.query(
            'UPDATE notifications SET status = $1, error = $2, sent_at = CASE WHEN $3 THEN now() ELSE sent_at END WHERE id = $4',
            [result.status, result.error ?? null, result.status === 'sent', p.notificationId]
          );
        }
      });
    }
    if (result.status === 'failed') throw new Error(result.error ?? 'dispatch failed');
  }

  /** SEC-013 (6.41): re-read the dispatch fields from the persisted row. */
  private async readNotificationRow(
    id: string,
    tenantId: string | null
  ): Promise<{
    channel: NotificationInput['channel'];
    template: string;
    recipient: string;
    payload: Record<string, unknown>;
  } | null> {
    return withTx(this.dataSource!, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId ?? '']);
      const raw = tenantId === null
        ? await em.query('SELECT channel, template, recipient, payload FROM platform_read_notification($1::uuid)', [id])
        : await em.query(
            'SELECT channel, template, recipient, payload FROM notifications WHERE id = $1 AND tenant_id = $2',
            [id, tenantId]
          );
      const rows = (Array.isArray(raw?.[0]) ? raw[0] : raw) as {
        channel: NotificationInput['channel'];
        template: string;
        recipient: string;
        payload: Record<string, unknown>;
      }[];
      return rows?.[0] ?? null;
    });
  }

  private pushLocal(record: NotificationRecord): void {
    this.local.push(record);
    if (this.local.length > 500) this.local.splice(0, this.local.length - 500);
  }

  async list(
    tenantId: string,
    opts: { unread?: boolean; limit?: number } = {}
  ): Promise<NotificationRecord[]> {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 100);
    if (this.dataSource) {
      try {
        const conditions = ['tenant_id = $1'];
        const params: unknown[] = [tenantId];
        if (opts.unread === true) conditions.push('read_at IS NULL');
        else if (opts.unread === false) conditions.push('read_at IS NOT NULL');
        params.push(limit);
        const rows: {
          id: string; tenant_id: string | null; channel: string; template: string; recipient: string | null;
          payload: Record<string, unknown>; status: string; error: string | null; sent_at: Date | null; created_at: Date | null;
          read_at: Date | null;
        }[] = await withRead(this.dataSource, tenantId, (em) =>
          em.query(
            `SELECT id, tenant_id, channel, template, recipient, payload, status, error, sent_at, created_at, read_at
               FROM notifications
              WHERE ${conditions.join(' AND ')}
              ORDER BY COALESCE(sent_at, created_at) DESC
              LIMIT $2`,
            params
          )
        );
        return rows.map((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          channel: r.channel,
          template: r.template,
          recipient: r.recipient ?? '',
          status: r.status as NotificationRecord['status'],
          payload: r.payload ?? {},
          error: r.error ?? undefined,
          at: new Date(r.sent_at ?? r.created_at ?? Date.now()).toISOString(),
          readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
          createdAt: new Date(r.created_at ?? Date.now()).toISOString()
        }));
      } catch (err) {
        console.error('[notify] list failed:', err instanceof Error ? err.message : String(err));
      }
    }
    const fallback = [...this.local].reverse();
    const filtered =
      opts.unread === undefined
        ? fallback
        : fallback.filter((n) => (opts.unread ? !n.readAt : !!n.readAt));
    return filtered.slice(0, limit);
  }

  /**
   * E12: mark one of this tenant's notifications read. Idempotent — an
   * already-read row keeps its original read_at. Returns null when the id
   * does not belong to this tenant (RLS fail-closed), so callers 404.
   */
  async markRead(tenantId: string, id: string): Promise<{ id: string; readAt: string } | null> {
    if (!this.dataSource) return null;
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const raw: { id: string; read_at: Date }[] = await em.query(
        'UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND tenant_id = $2 RETURNING id, read_at',
        [id, tenantId]
      );
      const rows = (Array.isArray(raw?.[0]) ? raw[0] : raw) as typeof raw;
      const row = rows?.[0];
      if (!row) return null;
      return { id: row.id, readAt: new Date(row.read_at).toISOString() };
    });
  }

  /** E12: mark every unread notification of this tenant as read. */
  async markAllRead(tenantId: string): Promise<{ count: number }> {
    if (!this.dataSource) return { count: 0 };
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const raw: { id: string }[] = await em.query(
        'UPDATE notifications SET read_at = now() WHERE tenant_id = $1 AND read_at IS NULL RETURNING id',
        [tenantId]
      );
      const rows = (Array.isArray(raw?.[0]) ? raw[0] : raw) as typeof raw;
      return { count: rows?.length ?? 0 };
    });
  }

  /** E12: unread count for this tenant's inbox badge. */
  async unreadCount(tenantId: string): Promise<{ count: number }> {
    if (!this.dataSource) {
      return { count: this.local.filter((n) => !n.readAt).length };
    }
    return withRead(this.dataSource, tenantId, async (em) => {
      const rows: { count: number }[] = await em.query(
        'SELECT count(*)::int AS count FROM notifications WHERE tenant_id = $1 AND read_at IS NULL',
        [tenantId]
      );
      return { count: Number(rows?.[0]?.count ?? 0) };
    });
  }
}
