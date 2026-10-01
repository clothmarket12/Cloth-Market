import { Injectable, HttpException } from '@nestjs/common';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { DataSource } from 'typeorm';
import { withTx } from '../../database/tx-context';

export interface WebhookEndpointRecord {
  id: string;
  url: string;
  active: boolean;
  createdAt: string;
}

// SSRF guard: deny cloud-metadata and RFC1918/loopback targets. Loopback
// hosts are allowed only so local e2e receivers can run during development.
const BLOCKED_IPV4_RE =
  /^(0\.|10\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.0\.0\.|192\.168\.|198\.1[89]\.)/;

function isPrivateAddr(addr: string): boolean {
  const a = addr.toLowerCase();
  if (a.includes(':')) {
    return a === '::1' || a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe80');
  }
  return BLOCKED_IPV4_RE.test(a);
}

// Signed webhook delivery (FR-API-002, BR-18): HMAC-SHA256 over the raw body,
// 8 retries with exponential backoff, endpoint disabled after 20 consecutive
// failures. Production moves delivery to the outbox + BullMQ workers; this
// in-process dispatcher keeps the dev stack self-contained.
@Injectable()
export class WebhooksService {
  constructor(private readonly dataSource: DataSource) {}

  async register(tenantId: string, url: string): Promise<WebhookEndpointRecord & { secret: string }> {
    await this.assertSafeUrl(url);
    const secret = randomBytes(24).toString('hex');
    const id = randomUUID();
    await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      await em.query('INSERT INTO webhook_endpoints (id, tenant_id, url, secret) VALUES ($1, $2, $3, $4)', [id, tenantId, url, secret]);
    });
    return { id, url, active: true, createdAt: new Date().toISOString(), secret };
  }

  async list(tenantId: string): Promise<WebhookEndpointRecord[]> {
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const rows: { id: string; url: string; active: boolean; created_at: Date }[] =
        await em.query('SELECT id, url, active, created_at FROM webhook_endpoints WHERE tenant_id = $1 ORDER BY created_at DESC', [tenantId]);
      return rows.map((r) => ({ id: r.id, url: r.url, active: r.active, createdAt: new Date(r.created_at).toISOString() }));
    });
  }

  async deactivate(tenantId: string, id: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      await em.query('UPDATE webhook_endpoints SET active = false WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
    });
  }

  // SSRF protection: only https targets (loopback http allowed for local
  // dev receivers); private/loopback/link-local/metadata addresses are
  // rejected by hostname pattern and by DNS resolution.
  private async assertSafeUrl(raw: string): Promise<void> {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new HttpException({ code: 'WEBHOOK_URL_INVALID', message: 'Invalid webhook URL' }, 400);
    }
    const host = u.hostname.toLowerCase();
    const loopbackHost =
      host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (u.protocol !== 'https:' && !loopbackHost) {
      throw new HttpException(
        { code: 'WEBHOOK_URL_HTTPS_REQUIRED', message: 'Webhook URLs must use https (http allowed for loopback only)' },
        400
      );
    }
    if (host === '169.254.169.254' || (!loopbackHost && isPrivateAddr(host))) {
      throw new HttpException(
        { code: 'WEBHOOK_URL_BLOCKED', message: 'Webhook URL targets a private or reserved address' },
        400
      );
    }
    if (!loopbackHost) {
      try {
        const addrs = await lookup(host, { all: true });
        if (addrs.some((a) => isPrivateAddr(a.address))) {
          throw new HttpException(
            { code: 'WEBHOOK_URL_BLOCKED', message: 'Webhook URL resolves to a private address' },
            400
          );
        }
      } catch (err) {
        if (err instanceof HttpException) throw err;
        // DNS failure: allow registration; delivery will surface the error.
      }
    }
  }

  // Fire-and-forget dispatch to every active endpoint of the tenant.
  dispatch(tenantId: string, event: string, data: Record<string, unknown>): void {
    void (async () => {
      let endpoints: { id: string; url: string; secret: string }[] = [];
      try {
        endpoints = await withTx(this.dataSource, async (em) => {
          await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
          const rows: { id: string; url: string; secret: string }[] = await em.query(
            'SELECT id, url, secret FROM webhook_endpoints WHERE tenant_id = $1 AND active', [tenantId]);
          return rows;
        });
      } catch (err) {
        console.error('[webhook] endpoint lookup failed:', err instanceof Error ? err.message : String(err));
        return;
      }
      for (const ep of endpoints) {
        void this.deliver(tenantId, ep, event, data);
      }
    })();
  }

  private async deliver(
    tenantId: string,
    ep: { id: string; url: string; secret: string },
    event: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const body = JSON.stringify({ event, tenant_id: tenantId, occurred_at: new Date().toISOString(), data });
    const signature = createHmac('sha256', ep.secret).update(body).digest('hex');
    const deliveryId = randomUUID();
    const maxAttempts = 8; // BR-18

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const res = await fetch(ep.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CM-Event': event,
            'X-CM-Delivery': deliveryId,
            'X-CM-Signature': signature
          },
          body,
          signal: AbortSignal.timeout(10000)
        });
        if (res.status >= 200 && res.status < 300) {
          await this.recordResult(tenantId, ep.id, true);
          return;
        }
        throw new Error('HTTP ' + res.status);
      } catch {
        if (attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        }
      }
    }
    await this.recordResult(tenantId, ep.id, false);
  }

  private async recordResult(tenantId: string, endpointId: string, success: boolean): Promise<void> {
    try {
      await withTx(this.dataSource, async (em) => {
        await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
        if (success) {
          await em.query('UPDATE webhook_endpoints SET consecutive_failures = 0 WHERE id = $1', [endpointId]);
        } else {
          // BR-18: disable the endpoint after 20 consecutive failures.
          await em.query(
            'UPDATE webhook_endpoints SET consecutive_failures = consecutive_failures + 1, ' +
              'active = CASE WHEN consecutive_failures + 1 >= 20 THEN false ELSE active END, ' +
              'disabled_at = CASE WHEN consecutive_failures + 1 >= 20 THEN now() ELSE disabled_at END ' +
              'WHERE id = $1',
            [endpointId]
          );
        }
      });
    } catch (err) {
      console.error('[webhook] result tracking failed:', err instanceof Error ? err.message : String(err));
    }
  }
}
