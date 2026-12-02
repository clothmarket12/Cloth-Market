import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { IPv6, parse } from 'ipaddr.js';
import { DataSource } from 'typeorm';
import { getTxEntityManager, withTx } from '../../database/tx-context';
import { AuditService } from '../../common/audit/audit.service';
import { NotificationService } from '../notifications/notifications.service';
import { OutboxService, type OutboxEvent } from '../notifications/outbox.service';

export interface WebhookEndpointRecord {
  id: string;
  url: string;
  active: boolean;
  createdAt: string;
  /** IPs pinned at registration for DNS-rebinding protection (null for dev loopback). */
  pinnedIps?: string[] | null;
}

// F-07 / F-022 SSRF guard: deny cloud-metadata, RFC1918, loopback (outside dev),
// IPv4-mapped IPv6 (::ffff:...), NAT64 (64:ff9b::/96), Teredo (2001:0000::/32),
// 6to4 (2002::/16), CGNAT (100.64.0.0/10), link-local, site-local, multicast,
// and reserved addresses.
// SEC-012 (6.40): maintained range data (ipaddr.js) instead of a hand-rolled
// regex — every non-unicast range is blocked (private, loopback, linkLocal,
// carrierGradeNat, uniqueLocal, multicast, reserved/benchmarking, ipv4Mapped,
// rfc6052 NAT64, 6to4, teredo, unspecified, broadcast). Unparseable input
// (a DNS name, not a literal IP) is not blockable here — the DNS-resolution
// check at registration handles those.
export function isPrivateOrReservedAddr(addr: string): boolean {
  const clean = addr.trim().toLowerCase().replace(/^\[|\]$/g, '');
  try {
    const parsed = parse(clean);
    // IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) must be judged by their
    // MAPPED IPv4 address: ::ffff:8.8.8.8 is a legitimate public endpoint,
    // while ::ffff:127.0.0.1 / ::ffff:169.254.169.254 stay blocked.
    if (parsed.kind() === 'ipv6') {
      const v6 = parsed as IPv6;
      if (v6.isIPv4MappedAddress()) {
        return v6.toIPv4Address().range() !== 'unicast';
      }
    }
    return parsed.range() !== 'unicast';
  } catch {
    return false;
  }
}

// APIDB-014 delivery contract v1 (docs/API-Spec.md §11):
// - Payload carries tenant_slug (the documented field); tenant_id and v are
//   additive so receivers written before the contract fix keep working.
// - X-CM-Signature is "t=<unix-seconds>,v1=<hex HMAC-SHA256 of 't.body'>".
//   Receivers must reject |now - t| > WEBHOOK_SIGNATURE_TOLERANCE_SECONDS so a
//   captured delivery cannot be replayed (occurred_at alone gave no freshness).
export const WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 300;

export function buildWebhookBody(input: {
  event: string;
  tenantId: string;
  tenantSlug: string;
  data: Record<string, unknown>;
}): string {
  return JSON.stringify({
    event: input.event,
    tenant_slug: input.tenantSlug,
    tenant_id: input.tenantId,
    occurred_at: new Date().toISOString(),
    data: input.data,
    v: 1
  });
}

export function signWebhookBody(
  body: string,
  secret: string,
  timestampSec = Math.floor(Date.now() / 1000)
): string {
  const mac = createHmac('sha256', secret).update(timestampSec + '.' + body).digest('hex');
  return 't=' + timestampSec + ',v1=' + mac;
}

@Injectable()
export class WebhooksService {
  private readonly memoryEndpoints = new Map<string, (WebhookEndpointRecord & { secret: string })[]>();

  // qa-19 (6.18): fetchImpl and dnsLookup are injectable seams defaulting to
  // the global fetch and node:dns/promises lookup. Production behavior is
  // unchanged; behavioral SSRF tests inject spies to prove that blocked,
  // rebinding, and redirecting endpoints produce zero network traffic.
  constructor(
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    @Optional() private readonly outbox?: OutboxService,
    @Optional() private readonly notifications?: NotificationService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly fetchImpl: typeof fetch = fetch,
    @Optional() private readonly dnsLookup: typeof lookup = lookup
  ) {
    this.outbox?.registerHandler('webhook', (event) => this.processOutboxEvent(event));
  }

  async register(tenantId: string, url: string): Promise<WebhookEndpointRecord & { secret: string }> {
    // AUD-C1-006: require successful DNS resolution at registration so every
    // non-loopback endpoint stores pinned IPs (previously an unresolvable
    // hostname registered with no pins and verifyPinnedIps no-oped).
    const pinned = await this.assertSafeUrl(url, true);
    const secret = randomBytes(24).toString('hex');
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    if (!this.dataSource?.isInitialized) {
      const list = this.memoryEndpoints.get(tenantId) ?? [];
      list.unshift({ id, url, active: true, createdAt, secret, pinnedIps: pinned.length > 0 ? pinned : undefined });
      this.memoryEndpoints.set(tenantId, list);
      return { id, url, active: true, createdAt, secret };
    }
    await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      await em.query(
        'INSERT INTO webhook_endpoints (id, tenant_id, url, secret, pinned_ips) VALUES ($1, $2, $3, $4, $5)',
        [id, tenantId, url, secret, pinned.length > 0 ? pinned : null]
      );
    });
    return { id, url, active: true, createdAt, secret };
  }

  async list(tenantId: string): Promise<WebhookEndpointRecord[]> {
    if (!this.dataSource?.isInitialized) {
      return (this.memoryEndpoints.get(tenantId) ?? []).map(({ secret: _s, ...ep }) => ep);
    }
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const rows: { id: string; url: string; active: boolean; created_at: Date }[] =
        await em.query('SELECT id, url, active, created_at FROM webhook_endpoints WHERE tenant_id = $1 ORDER BY created_at DESC', [tenantId]);
      return rows.map((r) => ({ id: r.id, url: r.url, active: r.active, createdAt: new Date(r.created_at).toISOString() }));
    });
  }

  async deactivate(tenantId: string, id: string): Promise<void> {
    if (!this.dataSource?.isInitialized) {
      const list = this.memoryEndpoints.get(tenantId) ?? [];
      const found = list.find((ep) => ep.id === id);
      if (found) found.active = false;
      return;
    }
    await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      await em.query('UPDATE webhook_endpoints SET active = false WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
    });
  }

  // F-07 SSRF protection:
  // - Loopback is allowed ONLY when NODE_ENV === 'development'
  // - Blocks IPv4-mapped IPv6, metadata, RFC1918, CGNAT, and bogon ranges
  // - Re-runs DNS resolution at delivery time (requireDnsResolution = true) to prevent DNS rebinding
  // Returns the resolved public IPs ([] for dev loopback URLs) so register()
  // can pin them for DNS-pinning enforcement.
  async assertSafeUrl(raw: string, requireDnsResolution = false): Promise<string[]> {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new HttpException({ code: 'WEBHOOK_URL_INVALID', message: 'Invalid webhook URL' }, 400);
    }
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const isDev = process.env.NODE_ENV === 'development';
    const isLoopbackHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    const allowLoopback = isDev && isLoopbackHost;

    if (u.protocol !== 'https:' && !allowLoopback) {
      throw new HttpException(
        { code: 'WEBHOOK_URL_HTTPS_REQUIRED', message: 'Webhook URLs must use https (http allowed for loopback in development only)' },
        400
      );
    }
    if (host === '169.254.169.254' || (!allowLoopback && isPrivateOrReservedAddr(host))) {
      throw new HttpException(
        { code: 'WEBHOOK_URL_BLOCKED', message: 'Webhook URL targets a private or reserved address' },
        400
      );
    }
    if (!allowLoopback) {
      try {
        const addrs = await this.dnsLookup(host, { all: true });
        if (addrs.length === 0 && requireDnsResolution) {
          throw new HttpException({ code: 'WEBHOOK_URL_BLOCKED', message: 'Webhook hostname could not be resolved' }, 400);
        }
        if (addrs.some((a) => isPrivateOrReservedAddr(a.address))) {
          throw new HttpException(
            { code: 'WEBHOOK_URL_BLOCKED', message: 'Webhook URL resolves to a private or reserved address' },
            400
          );
        }
        return addrs.map((a) => a.address);
      } catch (err) {
        if (err instanceof HttpException) throw err;
        if (requireDnsResolution) {
          throw new HttpException(
            { code: 'WEBHOOK_URL_BLOCKED', message: 'Webhook hostname could not be resolved' },
            400
          );
        }
      }
    }
    return [];
  }

  /**
   * DNS-pinning enforcement: at delivery time the hostname must still resolve
   * to exactly the addresses pinned at registration. Any drift (new IP, or no
   * resolution) fails the delivery instead of following the rebinding.
   * Legacy endpoints without pins skip the check (back-compat).
   */
  verifyPinnedIps(pinned: string[] | null | undefined, current: string[]): void {
    if (!pinned || pinned.length === 0) return;
    if (current.length === 0) {
      throw new Error('Webhook hostname no longer resolves (DNS pinning)');
    }
    const pinnedSet = new Set(pinned);
    if (current.some((ip) => !pinnedSet.has(ip))) {
      throw new Error('Webhook hostname resolution changed since registration (DNS pinning)');
    }
  }

  // Enqueue a delivery event through the Postgres outbox (migration 019);
  // joins the ambient transaction when one is active (F-35 / F-022).
  // Enqueues one outbox event per active endpoint so retries never duplicate
  // deliveries to endpoints that already succeeded.
  async dispatch(tenantId: string, event: string, data: Record<string, unknown>): Promise<void> {
    if (!this.dataSource?.isInitialized || !this.outbox) {
      // SYS3-API-006: no-DB / no-outbox mode is a silent drop today. Surface a
      // structured warning so operators can see webhooks were not enqueued
      // (consumers still receive nothing, but the drop is no longer invisible).
      console.warn(
        JSON.stringify({
          level: 'warn',
          type: 'WEBHOOK_ENQUEUE_SKIPPED',
          timestamp: new Date().toISOString(),
          event,
          tenantId
        })
      );
      return;
    }
    try {
      await withTx(this.dataSource, async (em) => {
        await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
        const endpoints: { id: string }[] = await em.query(
          'SELECT id::text AS id FROM webhook_endpoints WHERE tenant_id = $1 AND active',
          [tenantId]
        );
        for (const ep of endpoints) {
          await this.outbox!.enqueue(em, 'webhook', tenantId, {
            tenantId,
            endpointId: ep.id,
            event,
            data
          });
        }
      });
      this.outbox.kick();
    } catch (err) {
      // SYS3-API-006: when an ambient transaction is active the enqueue ran on
      // the caller's transaction and a failed INSERT already aborted it.
      // Swallowing the error here hides the real cause and the caller then
      // fails with a misleading 'current transaction is aborted' 500 — or, in
      // the standalone path, silently drops the event. Propagate so the
      // business transaction rolls back with the true error; keep best-effort
      // logging only for the no-ambient-transaction (scheduler/worker) path.
      if (getTxEntityManager()) {
        throw err;
      }
      console.error(
        '[webhook] enqueue failed:',
        err instanceof Error ? err.message : String(err),
        '| tenantId=' + tenantId
      );
    }
  }

  /** Outbox handler: deliver the event to the target endpoint (or all active endpoints for legacy events). */
  async processOutboxEvent(eventRecord: OutboxEvent): Promise<void> {
    if (!this.dataSource?.isInitialized) return;
    const { tenantId, endpointId, event, data } = eventRecord.payload as {
      tenantId: string;
      endpointId?: string;
      event: string;
      data: Record<string, unknown>;
    };
    const endpoints: { id: string; url: string; secret: string; pinnedIps: string[] | null; slug: string }[] =
      await withTx(this.dataSource, async (em) => {
        await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
        if (endpointId) {
          return em.query(
            'SELECT we.id, we.url, we.secret, we.pinned_ips AS "pinnedIps", t.slug ' +
              'FROM webhook_endpoints we JOIN tenants t ON t.id = we.tenant_id ' +
              'WHERE we.tenant_id = $1 AND we.id = $2 AND we.active',
            [tenantId, endpointId]
          );
        }
        return em.query(
          'SELECT we.id, we.url, we.secret, we.pinned_ips AS "pinnedIps", t.slug ' +
            'FROM webhook_endpoints we JOIN tenants t ON t.id = we.tenant_id ' +
            'WHERE we.tenant_id = $1 AND we.active',
          [tenantId]
        );
      });
    if (endpoints.length === 0) return;
    // Cycle-2 fix: the delivery id is STABLE per outbox event (not a fresh
    // UUID per attempt) so receivers can dedupe at-least-once redeliveries.
    const results = await Promise.allSettled(
      endpoints.map((ep) => this.deliver(tenantId, ep, event, data, eventRecord.id))
    );
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length > 0) {
      const reason = (failed[0] as PromiseRejectedResult).reason;
      throw new Error(
        'webhook delivery failed for ' + failed.length + '/' + endpoints.length + ' endpoint(s): ' +
          (reason instanceof Error ? reason.message : String(reason))
      );
    }
  }

  /**
   * AUD-C1-006: connect using the addresses validated/pinned at delivery time
   * instead of resolving the hostname a second time. Node's request accepts a
   * custom `lookup`, so the socket can only ever go to an address that
   * assertSafeUrl() and verifyPinnedIps() just approved — closing the
   * check-then-connect DNS-rebinding TOCTOU. Host header and TLS SNI remain the
   * URL hostname, so virtual-host routing and certificate checks are unchanged.
   * Redirects are never followed: a 3xx surfaces as a failed delivery.
   */
  private static pinnedLookup(addresses: string[]): (host: string, options: unknown, cb: (...args: any[]) => void) => void {
    return ((_host: string, options: { all?: boolean } | undefined, cb: (...args: any[]) => void) => {
      const entries = addresses.map((address) => ({
        address,
        family: address.includes(':') ? 6 : 4
      }));
      if (options?.all) cb(null, entries);
      else cb(null, entries[0]?.address, entries[0]?.family);
    }) as any;
  }

  private postPinned(
    url: string,
    addresses: string[],
    headers: Record<string, string>,
    body: string
  ): Promise<{ status: number }> {
    const u = new URL(url);
    const isHttps = u.protocol === 'https:';
    const hostname = u.hostname.replace(/^\[|\]$/g, '');
    const requestFn = (isHttps ? httpsRequest : httpRequest) as typeof httpsRequest;
    return new Promise((resolve, reject) => {
      const req = requestFn(
        {
          protocol: u.protocol,
          hostname,
          port: u.port || undefined,
          path: u.pathname + u.search,
          method: 'POST',
          headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
          // Force a fresh socket so the pinned lookup is always consulted
          // (a kept-alive socket could outlive the validation).
          agent: false,
          // Never consult DNS: return only the verified addresses.
          lookup: WebhooksService.pinnedLookup(addresses),
          ...(isHttps ? { servername: hostname } : {})
        },
        (res) => {
          res.resume(); // drain; only the status code matters
          resolve({ status: res.statusCode ?? 0 });
        }
      );
      req.setTimeout(10_000, () => req.destroy(new Error('Webhook request timed out after 10000ms')));
      req.on('error', reject);
      req.end(body);
    });
  }

  /**
   * SYS3-SEC-002: pinned-address POST that returns the response BODY (the
   * courier gateway returns a JSON booking envelope, unlike webhook delivery
   * which only needs the status). Connects through the same validated-address
   * lookup as postPinned, so the outbound socket can never reach a host the
   * caller did not validate moments earlier — closing the check-then-connect
   * DNS-rebinding TOCTOU on the courier path the same way webhook delivery does.
   * Redirects are never followed (raw http/https request, no redirect handler).
   */
  async postPinnedJson(
    url: string,
    addresses: string[],
    headers: Record<string, string>,
    body: string,
    timeoutMs = 5000
  ): Promise<{ status: number; body: string }> {
    const u = new URL(url);
    const isHttps = u.protocol === 'https:';
    const hostname = u.hostname.replace(/^\[|\]$/g, '');
    const requestFn = (isHttps ? httpsRequest : httpRequest) as typeof httpsRequest;
    return new Promise((resolve, reject) => {
      const req = requestFn(
        {
          protocol: u.protocol,
          hostname,
          port: u.port || undefined,
          path: u.pathname + u.search,
          method: 'POST',
          headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
          agent: false,
          lookup: WebhooksService.pinnedLookup(addresses),
          ...(isHttps ? { servername: hostname } : {})
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            data += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
        }
      );
      const timeoutErr = new Error('Pinned request timed out after ' + timeoutMs + 'ms');
      timeoutErr.name = 'TimeoutError';
      req.setTimeout(timeoutMs, () => req.destroy(timeoutErr));
      req.on('error', reject);
      req.end(body);
    });
  }

  // protected (instead of private) purely so the behavioral challenger tests
  // can subclass WebhooksService and expose a delivery entry point (6.18).
  protected async deliver(
    tenantId: string,
    ep: { id: string; url: string; secret: string; slug: string; pinnedIps?: string[] | null },
    event: string,
    data: Record<string, unknown>,
    deliveryId: string
  ): Promise<void> {
    const body = buildWebhookBody({ event, tenantId, tenantSlug: ep.slug, data });
    const signature = signWebhookBody(body, ep.secret);

    try {
      // F-07: Re-validate URL & DNS resolution at delivery time and block redirects.
      const resolved = await this.assertSafeUrl(ep.url, true);
      // DNS pinning: the hostname must still resolve to the IPs pinned at registration.
      this.verifyPinnedIps(ep.pinnedIps, resolved);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-CM-Event': event,
        'X-CM-Delivery': deliveryId,
        'X-CM-Signature': signature
      };
      // AUD-C1-006: for https endpoints connect through the verified addresses
      // (no second DNS resolution). Dev loopback (http, no pins) keeps the
      // injectable fetch seam; production is https-only per assertSafeUrl.
      let status: number;
      if (ep.url.startsWith('https:') && resolved.length > 0) {
        status = (await this.postPinned(ep.url, resolved, headers, body)).status;
      } else {
        const res = await this.fetchImpl(ep.url, {
          method: 'POST',
          redirect: 'manual',
          headers,
          body,
          signal: AbortSignal.timeout(10000)
        });
        status = res.status;
      }
      if (status >= 200 && status < 300) {
        // AUD-C2-011: legacy endpoints registered before the C1-006 pinning
        // change carry pinned_ips = NULL and never gain pin enforcement.
        // Backfill lazily from the first successful delivery's validated
        // addresses so every endpoint converges to pinned enforcement.
        await this.recordResult(tenantId, ep, true, ep.pinnedIps ? undefined : resolved);
        return;
      }
      throw new Error('HTTP ' + status);
    } catch (err) {
      await this.recordResult(tenantId, ep, false);
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  private async recordResult(
    tenantId: string,
    ep: { id: string; url: string },
    success: boolean,
    backfillPins?: string[]
  ): Promise<void> {
    if (!this.dataSource?.isInitialized) return;
    try {
      const justDisabled = await withTx(this.dataSource, async (em) => {
        await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
        if (success) {
          if (backfillPins && backfillPins.length > 0) {
            // AUD-C2-011: idempotent lazy pin backfill — only fills NULL pins,
            // so an endpoint that HAS pins is never overwritten. Column is
            // text[] (migration 035), same shape register() inserts.
            await em.query(
              'UPDATE webhook_endpoints SET pinned_ips = $2 WHERE id = $1 AND pinned_ips IS NULL',
              [ep.id, backfillPins]
            );
          }
          await em.query('UPDATE webhook_endpoints SET consecutive_failures = 0 WHERE id = $1', [ep.id]);
          return false;
        }
        // APIDB-014: detect the disable transition exactly once. The row lock
        // serializes concurrent failed deliveries, so a racing second failure
        // observes active=false and skips the owner notification.
        const pre: { active: boolean }[] = await em.query(
          'SELECT active FROM webhook_endpoints WHERE id = $1 FOR UPDATE',
          [ep.id]
        );
        if (!pre?.[0]?.active) return false; // already disabled by a racing delivery
        const rows: { active: boolean }[] = await em.query(
          'UPDATE webhook_endpoints SET consecutive_failures = consecutive_failures + 1, ' +
            'active = CASE WHEN consecutive_failures + 1 >= 20 THEN false ELSE active END, ' +
            'disabled_at = CASE WHEN consecutive_failures + 1 >= 20 THEN now() ELSE disabled_at END ' +
            'WHERE id = $1 RETURNING active',
          [ep.id]
        );
        return !rows?.[0]?.active;
      });
      if (justDisabled) await this.notifyOwnerDisabled(tenantId, ep);
    } catch (err) {
      console.error('[webhook] result tracking failed:', err instanceof Error ? err.message : String(err));
    }
  }

  /** APIDB-014: in-app owner alert + durable audit row when an endpoint crosses the failure threshold. */
  private async notifyOwnerDisabled(tenantId: string, ep: { id: string; url: string }): Promise<void> {
    try {
      await this.notifications?.send({
        tenantId,
        channel: 'in_app',
        template: 'webhook_disabled',
        recipient: 'shop',
        payload: { url: ep.url }
      });
    } catch (err) {
      console.error('[webhook] owner notification failed:', err instanceof Error ? err.message : String(err));
    }
    this.audit?.record({
      actor: 'system',
      tenantId,
      action: 'webhook.disable',
      resource: 'webhook/' + ep.id,
      reason: '20 consecutive delivery failures',
      after: { url: ep.url }
    });
  }
}
