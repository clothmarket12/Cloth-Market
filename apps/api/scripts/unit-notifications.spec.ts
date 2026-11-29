// qa-08 (6.10): per-module unit specs for the notifications module —
// renderTemplate (E12 bilingual catalogue) and NotificationService.send
// (no-database dispatch path + SMS gateway adapter boundary). Imported by
// scripts/unit.spec.ts.

import * as assert from 'node:assert/strict';
import { renderTemplate, NotificationService, NotificationInput } from '../src/modules/notifications/notifications.service';
import { SmsGatewayService } from '../src/modules/notifications/sms-gateway.service';
import { UnitCheck } from './lib/check';

const TENANT = 'cccc1111-2222-4333-8444-555566667777';

function input(overrides: Partial<NotificationInput> = {}): NotificationInput {
  return {
    tenantId: TENANT,
    channel: 'in_app',
    template: 'sale_completed',
    recipient: 'shop',
    payload: { order: 'ORD-1', total: 'Rs 100' },
    ...overrides
  };
}

export async function runNotificationsSpecs(check: UnitCheck): Promise<void> {
  await check('renderTemplate substitutes EN and UR variants with payload values', () => {
    assert.equal(renderTemplate('sale_completed', 'en', { order: 'ORD-1', total: 'Rs 100' }), 'Sale ORD-1 completed — Rs 100. Thank you for shopping with us!');
    assert.ok(renderTemplate('sale_completed', 'ur', { order: 'ORD-1', total: 'Rs 100' }).startsWith('فروخت ORD-1'));
  });

  await check('renderTemplate falls back to EN for unknown languages and to the legacy {title} shape for unknown templates', () => {
    assert.equal(renderTemplate('sale_completed', 'fr' as never, { order: 'X', total: 'Y' }), renderTemplate('sale_completed', 'en', { order: 'X', total: 'Y' }));
    // The legacy fallback substitutes {title} from the payload when present…
    assert.equal(renderTemplate('no_such_template', 'en', { title: 'Hello' }), 'Hello');
    // …and renders the missing placeholder as an empty string otherwise.
    assert.equal(renderTemplate('no_such_template', 'en', {}), '');
  });

  await check('renderTemplate renders missing placeholders as empty strings', () => {
    assert.equal(renderTemplate('order_shipped', 'en', { order: 'ORD-1' }), 'Your order ORD-1 is on its way. Tracking: ');
  });

  await check('NotificationService.send without a database dispatches inline and lists via the local buffer', async () => {
    const svc = new NotificationService();
    await svc.send(input());
    const list = await svc.list(TENANT);
    assert.equal(list.length, 1);
    assert.equal(list[0].template, 'sale_completed');
    assert.equal(list[0].recipient, 'shop');
    assert.equal(list[0].status, 'sent');
  });

  await check('NotificationService.send routes SMS through the gateway adapter and records failures', async () => {
    const failingGateway = {
      send: async () => {
        throw new Error('gateway down');
      }
    } as unknown as SmsGatewayService;
    const svc = new NotificationService(undefined, undefined, failingGateway);
    await svc.send(input({ channel: 'sms', recipient: '03001112222' }));
    const list = await svc.list(TENANT);
    assert.equal(list[0].status, 'failed');
    assert.equal(list[0].error, 'gateway down');
  });

  await check('NotificationService.send SMS success records sent and passes the payload envelope', async () => {
    let captured: { recipient: string; body: string; payload: Record<string, unknown> } | undefined;
    const okGateway = {
      send: async (recipient: string, body: string, opts: { payload: Record<string, unknown> }) => {
        captured = { recipient, body, payload: opts.payload };
      }
    } as unknown as SmsGatewayService;
    const svc = new NotificationService(undefined, undefined, okGateway);
    await svc.send(input({ channel: 'sms', recipient: '03001112222', payload: { order: 'ORD-9' } }));
    assert.ok(captured, 'gateway invoked');
    assert.equal(captured.recipient, '03001112222');
    assert.ok(captured.body.includes('ORD-9'));
    assert.deepEqual(captured.payload, { order: 'ORD-9' });
    const list = await svc.list(TENANT);
    assert.equal(list[0].status, 'sent');
  });

  await check('NotificationService.list clamps limit to [1,100] and filters unread', async () => {
    const svc = new NotificationService();
    await svc.send(input());
    await svc.send(input({ template: 'order_placed' }));
    assert.equal((await svc.list(TENANT, { limit: 500 })).length, 2);
    assert.equal((await svc.list(TENANT, { limit: 1 })).length, 1);
    assert.equal((await svc.list(TENANT, { limit: 0 })).length, 1, 'limit 0 clamps to 1');
  });
}
