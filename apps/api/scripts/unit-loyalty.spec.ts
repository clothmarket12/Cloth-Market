// qa-08 (6.10): per-module unit specs for the loyalty module — config
// parsing (loy-02) and the in-memory ledger semantics (earn/redeem FIFO,
// idempotent reversal, clawback floor). Imported by scripts/unit.spec.ts.

import * as assert from 'node:assert/strict';
import { InMemoryLoyaltyRepository } from '../src/modules/loyalty/in-memory-loyalty.repository';
import { DEFAULT_LOYALTY_CONFIG, parseLoyaltyConfig } from '../src/modules/loyalty/loyalty.repository';
import { UnitCheck } from './lib/check';

const TENANT = 'eeee1111-2222-4333-8444-555566667777';
const PHONE = '03001112222';

export async function runLoyaltySpecs(check: UnitCheck): Promise<void> {
  await check('parseLoyaltyConfig returns defaults for undefined/null/empty objects (loy-02)', () => {
    assert.deepEqual(parseLoyaltyConfig(undefined), DEFAULT_LOYALTY_CONFIG);
    assert.deepEqual(parseLoyaltyConfig(null), DEFAULT_LOYALTY_CONFIG);
    assert.deepEqual(parseLoyaltyConfig({}), DEFAULT_LOYALTY_CONFIG);
  });

  await check('parseLoyaltyConfig rejects non-object input and invalid fields', () => {
    assert.throws(() => parseLoyaltyConfig([]), /loyalty_config must be an object/);
    assert.throws(() => parseLoyaltyConfig('x'), /loyalty_config must be an object/);
    assert.throws(() => parseLoyaltyConfig({ enabled: 'yes' }), /enabled must be a boolean/);
    assert.throws(() => parseLoyaltyConfig({ earnDivisorPaisa: 0 }), /earnDivisorPaisa must be an integer between 1 and 1000000/);
    assert.throws(() => parseLoyaltyConfig({ paisaPerPoint: 1.5 }), /paisaPerPoint must be an integer between 1 and 1000000/);
    assert.throws(() => parseLoyaltyConfig({ expiryDays: 0 }), /expiryDays must be null or an integer between 1 and 3650/);
  });

  await check('parseLoyaltyConfig applies valid patches and defaults the rest', () => {
    const cfg = parseLoyaltyConfig({ enabled: false, earnDivisorPaisa: 200, expiryDays: 30 });
    assert.equal(cfg.enabled, false);
    assert.equal(cfg.earnDivisorPaisa, 200);
    assert.equal(cfg.paisaPerPoint, DEFAULT_LOYALTY_CONFIG.paisaPerPoint);
    assert.equal(cfg.expiryDays, 30);
  });

  await check('loyalty ledger: earn increments balance with balanceAfter history', async () => {
    const repo = new InMemoryLoyaltyRepository();
    const after = await repo.earn(TENANT, PHONE, 5, 'earn_order', 'cart-1');
    assert.equal(after, 5);
    assert.equal(await repo.balance(TENANT, PHONE), 5);
    const history = await repo.history(TENANT, PHONE);
    assert.equal(history.length, 1);
    assert.equal(history[0].delta, 5);
    assert.equal(history[0].balanceAfter, 5);
    assert.equal(history[0].refId, 'cart-1');
  });

  await check('loyalty ledger: earn is a no-op when the tenant program is disabled', async () => {
    const repo = new InMemoryLoyaltyRepository();
    repo.setConfig(TENANT, { ...DEFAULT_LOYALTY_CONFIG, enabled: false });
    await repo.earn(TENANT, PHONE, 5, 'earn_order');
    assert.equal(await repo.balance(TENANT, PHONE), 0);
    assert.equal((await repo.history(TENANT, PHONE)).length, 0, 'no ledger row');
  });

  await check('loyalty ledger: redeem guards insufficient balance and disabled program', async () => {
    const repo = new InMemoryLoyaltyRepository();
    await repo.earn(TENANT, PHONE, 3, 'earn_order');
    await assert.rejects(() => repo.redeem(TENANT, PHONE, 4, 'redeem_order'), /INSUFFICIENT_POINTS/);
    assert.equal(await repo.balance(TENANT, PHONE), 3, 'failed redeem changes nothing');
    repo.setConfig(TENANT, { ...DEFAULT_LOYALTY_CONFIG, enabled: false });
    await assert.rejects(() => repo.redeem(TENANT, PHONE, 1, 'redeem_order'), /LOYALTY_DISABLED/);
  });

  await check('loyalty ledger: redeemReversal is idempotent per refId (loy-01)', async () => {
    const repo = new InMemoryLoyaltyRepository();
    await repo.earn(TENANT, PHONE, 10, 'earn_order');
    await repo.redeem(TENANT, PHONE, 4, 'redeem_order', 'order-1');
    assert.equal(await repo.balance(TENANT, PHONE), 6);
    await repo.redeemReversal(TENANT, PHONE, 4, 'order-1');
    assert.equal(await repo.balance(TENANT, PHONE), 10);
    await repo.redeemReversal(TENANT, PHONE, 4, 'order-1'); // replay
    assert.equal(await repo.balance(TENANT, PHONE), 10, 'replay credits nothing');
    assert.equal((await repo.history(TENANT, PHONE)).filter((e) => e.reason === 'redeem_reversal').length, 1);
  });

  await check('loyalty ledger: clawback floors at zero and never overdraws', async () => {
    const repo = new InMemoryLoyaltyRepository();
    await repo.earn(TENANT, PHONE, 2, 'earn_order');
    const after = await repo.clawback(TENANT, PHONE, 5, 'order_cancelled');
    assert.equal(after, 0);
    assert.equal(await repo.balance(TENANT, PHONE), 0);
  });
}
