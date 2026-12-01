import { HttpException, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

const logger = new Logger('SubscriptionGate');

/**
 * SYS-DB-007 / SYS2-DB-001 / SYS2-DB-002: request-time subscription
 * enforcement for the revenue paths (POS + storefront checkout). The dunning
 * pass only moves subscription rows; nothing else acts on an ended period, so
 * a lapsed shop kept selling.
 *
 * tenant_subscription_state() (re-created by migration 079) is an RLS-safe
 * SECURITY DEFINER reader returning the state of the tenant's authoritative
 * (highest-ranked) billing row:
 *   - 'ok'        effective row covering today, cancelled-within-period
 *                 (paid-through grace), or NO billing rows at all;
 *   - 'expired'   the live period ended;
 *   - 'suspended' the live subscription is suspended;
 *   - 'pending'   only an unverified pending_payment request exists
 *                 (grants no entitlements, so it does not sell);
 *   - 'cancelled' the paid-through period of a cancelled subscription ended.
 *
 * Fails closed with 503 SUBSCRIPTION_CHECK_UNAVAILABLE when the state cannot
 * be read OR is missing/unrecognized: a checkout is a money path, so an
 * unverifiable entitlement must not silently sell. Every non-ok state maps to
 * the documented 403 SUBSCRIPTION_INACTIVE; the per-state message explains why
 * and the `state` field carries the machine-readable reason.
 */
const KNOWN_STATES = new Set(['ok', 'expired', 'suspended', 'pending', 'cancelled']);

function inactiveMessage(state: string): string {
  switch (state) {
    case 'suspended':
      return 'This shop’s subscription is suspended; renew it to continue selling';
    case 'expired':
      return 'This shop’s subscription has expired; renew it to continue selling';
    case 'cancelled':
      return 'This shop’s subscription was cancelled and its paid period has ended; resubscribe to continue selling';
    case 'pending':
      return 'This shop’s subscription payment is pending verification; sales are disabled until it is verified';
    default:
      return 'This shop’s subscription is inactive; renew it to continue selling';
  }
}

function checkUnavailable(): HttpException {
  return new HttpException(
    { code: 'SUBSCRIPTION_CHECK_UNAVAILABLE', message: 'Unable to verify the subscription; try again shortly' },
    503
  );
}

export async function assertSubscriptionActive(
  dataSource: DataSource | undefined,
  tenantId: string
): Promise<void> {
  if (!dataSource?.isInitialized) return;
  let state: unknown;
  try {
    const rows: { state: string | null }[] = await dataSource.query(
      'SELECT tenant_subscription_state($1) AS state',
      [tenantId]
    );
    state = rows?.[0]?.state;
  } catch (err) {
    logger.error(
      `subscription state check failed for tenant ${tenantId}: ${err instanceof Error ? err.message : String(err)}`
    );
    throw checkUnavailable();
  }
  // Fail closed: a missing/unknown state means the entitlement is not
  // verifiable — never treat it as 'ok'.
  if (typeof state !== 'string' || !KNOWN_STATES.has(state)) {
    logger.error(`subscription state check returned an unrecognized state for tenant ${tenantId}: ${String(state)}`);
    throw checkUnavailable();
  }
  if (state === 'ok') return;
  throw new HttpException(
    { code: 'SUBSCRIPTION_INACTIVE', message: inactiveMessage(state), state },
    403
  );
}
