import * as assert from 'node:assert/strict';
import { JwtService } from '@nestjs/jwt';
import { normalizePhone, ORDER_TRANSITIONS, DIRECT_ORDER_TRANSITIONS } from '@clothmarket/shared';
import { validateRuntimeEnv } from '../src/app.module';
import { isPrivateOrReservedAddr } from '../src/modules/integrations/webhooks.service';
import { OtpService, ConsoleSmsProvider } from '../src/modules/auth/otp.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { PinService } from '../src/modules/auth/pin.service';
import { renderTemplate } from '../src/modules/notifications/notifications.service';

async function runUnitTests(): Promise<void> {
  let passed = 0;
  const check = (name: string, fn: () => void | Promise<void>) => {
    return Promise.resolve(fn()).then(() => {
      passed += 1;
      console.log('  ✓ ' + name);
    });
  };

  console.log('=== Unit Tests: Platform Remediation ===');

  // 1. Phone normalization (F-29)
  await check('normalizePhone canonicalizes +92, 92, and 03XX formats', () => {
    assert.equal(normalizePhone('+92 300-1234567'), '03001234567');
    assert.equal(normalizePhone('00923001234567'), '03001234567');
    assert.equal(normalizePhone('923001234567'), '03001234567');
    assert.equal(normalizePhone('3001234567'), '03001234567');
    assert.equal(normalizePhone('0300-1234567'), '03001234567');
  });

  // 2. Order transitions (F-12, F-13)
  await check('ORDER_TRANSITIONS allows delivered -> returned and DIRECT_ORDER_TRANSITIONS omits shipped -> delivered', () => {
    assert.ok(ORDER_TRANSITIONS.delivered.includes('returned'));
    assert.deepEqual(DIRECT_ORDER_TRANSITIONS.shipped, ['cancelled']);
  });

  // 3. JWT secret & DEV_AUTH_ENABLED startup validation (F-01, F-22)
  await check('validateRuntimeEnv rejects missing/short JWT_SECRET and DEV_AUTH_ENABLED in production', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    try {
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'false';
      process.env.JWT_SECRET = 'short-secret';
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

      process.env.JWT_SECRET = 'dev-secret-change-me';
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

      process.env.JWT_SECRET = 'change-me-in-production-must-be-at-least-32-bytes';
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

      process.env.JWT_SECRET = 'a'.repeat(32);
      process.env.DEV_AUTH_ENABLED = 'true';
      assert.throws(() => validateRuntimeEnv(), /DEV_AUTH_ENABLED/);

      process.env.DEV_AUTH_ENABLED = 'false';
      assert.doesNotThrow(() => validateRuntimeEnv());
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.JWT_SECRET = prevSecret;
      process.env.DEV_AUTH_ENABLED = prevDevAuth;
    }
  });

  // 4. Webhook SSRF protection (F-07)
  await check('isPrivateOrReservedAddr blocks IPv4-mapped IPv6, CGNAT, and bogon ranges', () => {
    assert.equal(isPrivateOrReservedAddr('127.0.0.1'), true);
    assert.equal(isPrivateOrReservedAddr('10.0.0.1'), true);
    assert.equal(isPrivateOrReservedAddr('100.64.0.1'), true);
    assert.equal(isPrivateOrReservedAddr('169.254.169.254'), true);
    assert.equal(isPrivateOrReservedAddr('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateOrReservedAddr('::ffff:7f00:1'), true);
    assert.equal(isPrivateOrReservedAddr('::ffff:169.254.169.254'), true);
    assert.equal(isPrivateOrReservedAddr('fe80::1'), true);
    assert.equal(isPrivateOrReservedAddr('fc00::1'), true);
    assert.equal(isPrivateOrReservedAddr('93.184.216.34'), false);
  });

  // 5. Static 4-6 digit Manager PIN & Single-Use Elevation Token (F-17, F-18)
  await check('PinService verifies 4-6 digit Manager PIN and enforces single-use elevation tokens', async () => {
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    const otp = new OtpService(new ConsoleSmsProvider());
    const auth = new AuthService();
    const pin = new PinService(otp, jwt, auth);

    await auth.setManagerPin('+923007778888', '4829');
    const configured = await auth.verifyManagerPin('03007778888', '4829');
    assert.equal(configured, true);

    const token = await pin.verify('03007778888', '4829', 'pos_sensitive', '11111111-1111-4111-8111-111111111111');
    assert.ok(token.length > 10);

    // Wrong tenant rejected
    assert.equal(pin.checkElevation(token, 'pos_sensitive', '22222222-2222-4222-8222-222222222222', false), false);
    // Peek (consume=false) succeeds without burning
    assert.equal(pin.checkElevation(token, 'pos_sensitive', '11111111-1111-4111-8111-111111111111', false), true);
    // First consume=true succeeds
    assert.equal(pin.checkElevation(token, 'pos_sensitive', '11111111-1111-4111-8111-111111111111', true), true);
    // Second consume=true fails (single-use F-18)
    assert.equal(pin.checkElevation(token, 'pos_sensitive', '11111111-1111-4111-8111-111111111111', true), false);

    // Elevation token missing jti is rejected (M-01)
    const jtiless = jwt.sign({ elevation: true, purpose: 'pos_sensitive', tenant_id: '11111111-1111-4111-8111-111111111111' });
    assert.equal(pin.checkElevation(jtiless, 'pos_sensitive', '11111111-1111-4111-8111-111111111111', true), false);

    // Refresh session rotation & userId logout revocation (H-11)
    const rt = await auth.issueRefreshToken('user-test-1', '11111111-1111-4111-8111-111111111111', 'owner');
    await auth.revokeRefreshToken(undefined, 'user-test-1');
    const afterLogout = await auth.rotateRefreshToken(rt);
    assert.equal(afterLogout, null);
  });

  // 6. Notification template rendering (E12: bilingual EN/UR catalogue)
  await check('renderTemplate substitutes EN placeholders', () => {
    assert.equal(
      renderTemplate('order_placed', 'en', { order: 'ORD-42', total: 1500 }),
      'Order ORD-42 placed — total 1500.'
    );
  });

  await check('renderTemplate renders the Pakistani Urdu template', () => {
    assert.equal(
      renderTemplate('order_placed', 'ur', { order: 'ORD-42', total: 1500 }),
      'آرڈر ORD-42 درج ہو گیا — کل رقم 1500۔'
    );
  });

  await check('renderTemplate unknown template falls back to {title}', () => {
    assert.equal(renderTemplate('no_such_template', 'en', { title: 'Fallback title' }), 'Fallback title');
    assert.equal(renderTemplate('no_such_template', 'en', {}), '');
  });

  await check('renderTemplate missing var renders empty string', () => {
    assert.equal(renderTemplate('order_cancelled', 'en', {}), 'Order  was cancelled.');
    assert.equal(renderTemplate('order_cancelled', 'ur', {}), 'آرڈر  منسوخ کر دیا گیا۔');
  });

  console.log(`=== All ${passed} unit test suites passed ===`);
}

void runUnitTests().catch((err) => {
  console.error('Unit tests failed:', err);
  process.exitCode = 1;
});
