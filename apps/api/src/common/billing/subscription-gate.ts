import { HttpException, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

const logger = new Logger('SubscriptionGate');

/**
 * SYS-DB-007: request-time subscription enforcement for the revenue paths
 * (POS + storefront checkout). The dunning pass only moves subscription rows;
 * nothing previously acted on an ended period, so a lapsed shop kept selling.
 *
 * tenant_subscription_state() (migration 076) is a RLS-safe SECURITY DEFINER
 * reader returning 'ok' | 'expired' | 'suspended'. A future-end cancelled
 * subscription counts as 'ok' (paid-through grace). Tenants with no billing
 * rows are unaffected.
 *
 * Fails closed with 503 if the state cannot be read: a checkout is a money
 * path, so an unverifiable entitlement must not silently sell.
 */
export async function assertSubscriptionActive(
  dataSource: DataSource | undefined,
  tenantId: string
): Promise<void> {
  if (!dataSource?.isInitialized) return;
  let state: string;
  try {
    const rows: { state: string }[] = await dataSource.query(
      'SELECT tenant_subscription_state($1) AS state',
      [tenantId]
    );
    state = rows?.[0]?.state ?? 'ok';
  } catch (err) {
    logger.error(
      `subscription state check failed for tenant ${tenantId}: ${err instanceof Error ? err.message : String(err)}`
    );
    throw new HttpException(
      { code: 'SUBSCRIPTION_CHECK_UNAVAILABLE', message: 'Unable to verify the subscription; try again shortly' },
      503
    );
  }
  if (state !== 'ok') {
    throw new HttpException(
      {
        code: 'SUBSCRIPTION_INACTIVE',
        message:
          state === 'suspended'
            ? 'This shop’s subscription is suspended; renew it to continue selling'
            : 'This shop’s subscription has expired; renew it to continue selling'
      },
      403
    );
  }
}
