// SYS3-TST-004: the AppModule DI-graph smoke reads Nest decorator metadata
// (Reflect.getMetadata); reflect-metadata must be loaded before any @Module /
// @Controller decorator evaluates.
import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash, createHmac } from 'node:crypto';
import { ArgumentsHost, HttpException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { normalizePhone, ORDER_TRANSITIONS, DIRECT_ORDER_TRANSITIONS, toPktDateKey, getPktDayRange } from '@clothmarket/shared';
import '../src/load-env'; // .env side effect previously inherited via app.module (qa-02)
import { validateRuntimeEnv } from '../src/runtime-env';
import { DatabaseModule, parseDbPoolConfig } from '../src/database/database.module';
import { withRead, withTx } from '../src/database/tx-context';
import { RateLimitMiddleware } from '../src/common/http/rate-limit.middleware';
import { resolveListenHost } from '../src/common/http/listen-host';
import { getRequestId, requestIdMiddleware } from '../src/common/observability/request-id.middleware';
import { getMetricsSnapshot, histogramQuantileMs, renderMetrics, requestFinished } from '../src/common/observability/metrics';
import { MetricsController } from '../src/common/observability/metrics.controller';
import { logJson } from '../src/common/observability/json-log';
import { captureError, captureBackgroundError, initSentry, parseTracesSampleRate } from '../src/common/observability/sentry';
import type * as SentryModuleImport from '@sentry/node';
import {
  buildWebhookBody,
  isPrivateOrReservedAddr,
  signWebhookBody,
  WebhooksService,
  WEBHOOK_SIGNATURE_TOLERANCE_SECONDS
} from '../src/modules/integrations/webhooks.service';
import { InMemoryLoyaltyRepository } from '../src/modules/loyalty/in-memory-loyalty.repository';
import { InMemoryCustomerRepository } from '../src/modules/customers/in-memory-customer.repository';
import { InMemoryOrdersRepository } from '../src/modules/orders/in-memory-orders.repository';
import {
  clampRefundToPaid,
  prorateLineRefundPaisa,
  RefundAccountingService
} from '../src/common/refunds/refund-accounting.service';
import { DEFAULT_LOYALTY_CONFIG, parseLoyaltyConfig } from '../src/modules/loyalty/loyalty.repository';
import { InMemoryBillingRepository } from '../src/modules/billing/in-memory-billing.repository';
import { PLAN_IDS } from '../src/modules/billing/billing.repository';
import { OtpService } from '../src/modules/auth/otp.service';
import { StorefrontService } from '../src/modules/storefront/storefront.service';
import { SmsGatewayService } from '../src/modules/notifications/sms-gateway.service';
import { AuthService, hashManagerPin, verifyManagerPinHash } from '../src/modules/auth/auth.service';
import { AuthController, adminAccessTtl } from '../src/modules/auth/auth.controller';
import { TotpService } from '../src/modules/auth/totp.service';
import {
  DEFAULT_RESET_OPERATOR,
  decideResetTotp,
  resetOperatorLabel,
  resetTotpAuditPayload,
  RESET_TOTP_USAGE
} from '../src/modules/auth/totp-reset-plan';
import { parseTtlSeconds } from '../src/runtime-env';
import { parseProvisionedAdminPhones, assertProvisionedPlatformAdmins } from '../src/common/security/platform-admin-assert';
import { ProblemFilter } from '../src/common/http/problem.filter';
import { getTenantContext, runWithTenant } from '../src/common/tenant/tenant-context';
import { PinService } from '../src/modules/auth/pin.service';
import { renderTemplate, NotificationService } from '../src/modules/notifications/notifications.service';
import { MAX_CONCURRENT_DELIVERIES, OutboxService, type OutboxEvent } from '../src/modules/notifications/outbox.service';
import { NotificationsRetentionSchedulerService } from '../src/modules/notifications/notifications-retention-scheduler.service';
import { DunningSchedulerService } from '../src/modules/admin/dunning-scheduler.service';
import { CartPrunerService } from '../src/modules/pos/cart-pruner.service';
import { RetentionSchedulerService } from '../src/modules/admin/retention-scheduler.service';
import { AdminService } from '../src/modules/admin/admin.service';
import { AdminShopService } from '../src/modules/admin/admin-shop.service';
import { AuditService } from '../src/common/audit/audit.service';
import { PosService, posReturnRequestHash } from '../src/modules/pos/pos.service';
import { NoopUnitOfWork, UnitOfWork } from '../src/database/unit-of-work';
import { CustomerRepository } from '../src/modules/customers/customer.repository';
import { AdminCaseService } from '../src/modules/admin/admin-case.service';
import { CustomersController } from '../src/modules/customers/customers.controller';
import { OrdersController } from '../src/modules/orders/orders.controller';
import { PosController } from '../src/modules/pos/pos.controller';
import { PlansController, SubscriptionsController } from '../src/modules/billing/billing.controller';
import { CategoryDto, UpdateCategoryDto } from '../src/modules/catalog/dto/catalog.dto';
import { LoyaltyRepository } from '../src/modules/loyalty/loyalty.repository';
import {
  checksum,
  CODE128_START_C,
  CODE128_STOP_CODE,
  encodeCode128,
  renderBars
} from '../src/modules/catalog/code128';
import { generateLabelSvg, generatePdf, LabelData, stackLabelsSvg } from '../src/modules/catalog/label.service';
import { buildInvoicePdf, InvoicePdfData } from '../src/modules/orders/invoice-pdf';
import {
  buildSalesCsv,
  buildSalesPdf,
  formatPktYmdHm,
  SalesReportRow,
  buildStatementsCsv,
  buildStatementsPdf,
  StatementRow,
  buildCsv,
  csvLines,
  salesCsvLines,
  statementsCsvLines,
  exportRowCap,
  assertExportUnderCap,
  ExportCapError
} from '../src/modules/reports/sales-export';
import { buildSalesPdfOffloaded, buildStatementsPdfOffloaded } from '../src/modules/reports/pdf-offload';
import { ReportsService } from '../src/modules/reports/reports.service';
import { ShippingService } from '../src/modules/shipping/shipping.service';
import { InMemoryShippingRepository } from '../src/modules/shipping/in-memory-shipping.repository';
import { OrdersRepository } from '../src/modules/orders/orders.repository';
import { OrdersService } from '../src/modules/orders/orders.service';
import { CatalogRepository } from '../src/modules/catalog/catalog.repository';
import { CatalogService } from '../src/modules/catalog/catalog.service';
import { InMemoryCatalogRepository } from '../src/modules/catalog/in-memory-catalog.repository';
import {
  maskSecretValue,
  PLATFORM_SETTING_KEY_RE,
  isValidSettingKey,
  PLATFORM_SETTINGS_SCHEMA,
  resolvePlatformSettingValue,
  validatePlatformSetting,
  validatePlatformSettingValue
} from '../src/modules/admin/settings.util';
import { buildOnboardingSummary } from '../src/modules/admin/onboarding.util';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  isSuperMigration,
  missingFromLedger,
  resolveConnectionString,
  isNonTransactional,
  isExpandContractExempt,
  nonTransactionalViolations,
  expandContractViolations,
  parseLockTimeoutMs,
  parseLockRetries,
  nextBackoffMs,
  isLockTimeoutError,
  splitSqlStatements
} from './migrate';

// ---- qa-08 (6.10) / ARCH-009 (6.2) / ARCH-010 (6.3): extracted spec modules ----
import { createChecker } from './lib/check';
import {
  countSummaryFiles,
  expectedPatterns,
  missingModulePatterns,
  missingPatterns,
  nonModulePatterns,
  patternForModule,
  ratchetCoverage,
  ratchetCriticalMinimums,
  summarizeByPattern,
  zeroFloorRefusals
} from './coverage-ratchet';
import { ratchetTypeorm, summarizeTypeorm, zeroFloorTypeormRefusals } from './typeorm-coverage-ratchet';
import { runPdfGoldenSpecs } from './unit-pdf-golden.spec';
import { runOrdersSpecs } from './unit-orders.spec';
import { runAuth2faSpecs } from '../src/modules/auth/login-2fa.spec';
import { runTenantMiddlewareSpecs } from './unit-tenant-middleware.spec';
import { runReturnsSpecs } from './unit-returns.spec';
import { runNotificationsSpecs } from './unit-notifications.spec';
import { runCatalogSpecs } from './unit-catalog.spec';
import { runLoyaltySpecs } from './unit-loyalty.spec';
import { runBillingSpecs } from './unit-billing.spec';
import { runCustomersSpecs } from './unit-customers.spec';
import { runPublicApiSpecs } from './unit-public-api.spec';
import { runStaffSpecs } from './unit-staff.spec';
import { runBootGateCheck, runCatalogRepoContract, runOrdersRepoContract } from './repo-parity.spec';
import { allocateChange, parseDiscountThresholdPercent, selectApplicableDiscount } from '../src/modules/pos/pricing';

// DEV-001: read the JWT_SECRET placeholder shipped in the repo-root .env.example so the
// startup guard is always tested against the current template value.
function readExampleEnvJwtSecret(): string {
  const example = readFileSync(resolve(__dirname, '../../../.env.example'), 'utf8');
  const line = example.split(/\r?\n/).find((l) => l.startsWith('JWT_SECRET='));
  if (!line) throw new Error('.env.example has no JWT_SECRET line');
  return line.slice('JWT_SECRET='.length).trim();
}

async function runUnitTests(): Promise<void> {
  // qa-08 (6.10): the counter/summary harness lives in scripts/lib/check.ts so
  // the per-module spec files register into this single runner.
  const { check, finish } = createChecker('=== Unit Tests: Platform Remediation ===');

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

  // 3. JWT secret & DEV_AUTH_ENABLED startup validation (F-01, F-22, DEV-001)
  await check('validateRuntimeEnv rejects missing/short/placeholder/low-entropy JWT_SECRET and DEV_AUTH_ENABLED in production', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    const prevSms = process.env.SMS_GATEWAY_URL;
    const prevSmsApi = process.env.SMS_API_URL;
    const prevSmsWebhook = process.env.SMS_WEBHOOK_URL;
    const prevSmsRequired = process.env.SMS_REQUIRED;
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      process.env.NODE_ENV = 'production';
      process.env.DEV_AUTH_ENABLED = 'false';
      process.env.JWT_SECRET = 'short-secret';
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

      process.env.JWT_SECRET = 'dev-secret-change-me';
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

      process.env.JWT_SECRET = 'change-me-in-production-must-be-at-least-32-bytes';
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

      // DEV-001: the exact shipped .env.example value (52 chars) must be rejected
      process.env.JWT_SECRET = readExampleEnvJwtSecret();
      assert.equal(process.env.JWT_SECRET, 'REPLACE_WITH_32_BYTE_CRYPTOGRAPHIC_RANDOM_HEX_SECRET');
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

      // ...and any REPLACE_WITH* lookalike of legal length, in any casing
      process.env.JWT_SECRET = 'replace_with_32_byte_cryptographic_random_hex_secret';
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);
      process.env.JWT_SECRET = 'Replace With anything else at all and more!';
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

      // Low-entropy values of legal length are rejected too
      process.env.JWT_SECRET = 'a'.repeat(64);
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);

      // 32-char high-entropy boundary (must succeed)
      process.env.JWT_SECRET = 'e3b0c44298fc1c149afbf4c8996fb924';
      process.env.DEV_AUTH_ENABLED = 'true';
      assert.throws(() => validateRuntimeEnv(), /DEV_AUTH_ENABLED/);

      process.env.DEV_AUTH_ENABLED = 'false';
      // SEC-011: production boot also requires an SMS gateway URL.
      process.env.SMS_GATEWAY_URL = 'https://sms.example.test/send';
      // PERF-002: production boot also requires an explicit TRUST_PROXY.
      process.env.TRUST_PROXY = 'true';
      assert.doesNotThrow(() => validateRuntimeEnv());
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.JWT_SECRET = prevSecret;
      process.env.DEV_AUTH_ENABLED = prevDevAuth;
      if (prevSms === undefined) delete process.env.SMS_GATEWAY_URL;
      else process.env.SMS_GATEWAY_URL = prevSms;
      if (prevSmsApi === undefined) delete process.env.SMS_API_URL;
      else process.env.SMS_API_URL = prevSmsApi;
      if (prevSmsWebhook === undefined) delete process.env.SMS_WEBHOOK_URL;
      else process.env.SMS_WEBHOOK_URL = prevSmsWebhook;
      if (prevSmsRequired === undefined) delete process.env.SMS_REQUIRED;
      else process.env.SMS_REQUIRED = prevSmsRequired;
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  // qa-02: the CI build job runs with NODE_ENV=test and a dummy secret; lock
  // in both the production default and the test-mode exemption.
  await check('validateRuntimeEnv defaults unset NODE_ENV to production', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    const prevSms = process.env.SMS_GATEWAY_URL;
    const prevSmsApi = process.env.SMS_API_URL;
    const prevSmsWebhook = process.env.SMS_WEBHOOK_URL;
    const prevSmsRequired = process.env.SMS_REQUIRED;
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      delete process.env.NODE_ENV;
      process.env.DEV_AUTH_ENABLED = 'false';
      process.env.JWT_SECRET = 'short-secret';
      assert.throws(() => validateRuntimeEnv(), /JWT_SECRET/);
      process.env.JWT_SECRET = 'e3b0c44298fc1c149afbf4c8996fb924';
      process.env.SMS_GATEWAY_URL = 'https://sms.example.test/send';
      // PERF-002: production boot also requires an explicit TRUST_PROXY.
      process.env.TRUST_PROXY = 'true';
      assert.doesNotThrow(() => validateRuntimeEnv());
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevSecret;
      if (prevDevAuth === undefined) delete process.env.DEV_AUTH_ENABLED;
      else process.env.DEV_AUTH_ENABLED = prevDevAuth;
      if (prevSms === undefined) delete process.env.SMS_GATEWAY_URL;
      else process.env.SMS_GATEWAY_URL = prevSms;
      if (prevSmsApi === undefined) delete process.env.SMS_API_URL;
      else process.env.SMS_API_URL = prevSmsApi;
      if (prevSmsWebhook === undefined) delete process.env.SMS_WEBHOOK_URL;
      else process.env.SMS_WEBHOOK_URL = prevSmsWebhook;
      if (prevSmsRequired === undefined) delete process.env.SMS_REQUIRED;
      else process.env.SMS_REQUIRED = prevSmsRequired;
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  await check('validateRuntimeEnv skips checks when NODE_ENV=test (CI build job contract)', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    try {
      process.env.NODE_ENV = 'test';
      delete process.env.JWT_SECRET;
      process.env.DEV_AUTH_ENABLED = 'true';
      assert.doesNotThrow(() => validateRuntimeEnv());
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevSecret;
      if (prevDevAuth === undefined) delete process.env.DEV_AUTH_ENABLED;
      else process.env.DEV_AUTH_ENABLED = prevDevAuth;
    }
  });

  // 3c. SEC-011: SMS gateway boot check and fail-loud OTP delivery
  await check('SEC-011: validateRuntimeEnv rejects production boot without an SMS gateway URL; alias and opt-out accepted', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    const prevSms = process.env.SMS_GATEWAY_URL;
    const prevSmsApi = process.env.SMS_API_URL;
    const prevSmsWebhook = process.env.SMS_WEBHOOK_URL;
    const prevSmsRequired = process.env.SMS_REQUIRED;
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'e3b0c44298fc1c149afbf4c8996fb924';
      process.env.DEV_AUTH_ENABLED = 'false';
      // PERF-002: pin TRUST_PROXY so the assertions below reach the SMS
      // check instead of the PERF-002 boot error.
      process.env.TRUST_PROXY = 'true';
      delete process.env.SMS_GATEWAY_URL;
      delete process.env.SMS_API_URL;
      delete process.env.SMS_WEBHOOK_URL;
      delete process.env.SMS_REQUIRED;
      assert.throws(() => validateRuntimeEnv(), /SMS_GATEWAY_URL/);
      // The legacy alias satisfies the same check.
      process.env.SMS_API_URL = 'https://sms.example.test/send';
      assert.doesNotThrow(() => validateRuntimeEnv());
      // SMS_REQUIRED=false is the explicit PIN-only opt-out.
      delete process.env.SMS_API_URL;
      process.env.SMS_REQUIRED = 'false';
      assert.doesNotThrow(() => validateRuntimeEnv());
      // Non-'false' values do NOT opt out.
      process.env.SMS_REQUIRED = 'true';
      assert.throws(() => validateRuntimeEnv(), /SMS_GATEWAY_URL/);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevSecret;
      if (prevDevAuth === undefined) delete process.env.DEV_AUTH_ENABLED;
      else process.env.DEV_AUTH_ENABLED = prevDevAuth;
      if (prevSms === undefined) delete process.env.SMS_GATEWAY_URL;
      else process.env.SMS_GATEWAY_URL = prevSms;
      if (prevSmsApi === undefined) delete process.env.SMS_API_URL;
      else process.env.SMS_API_URL = prevSmsApi;
      if (prevSmsWebhook === undefined) delete process.env.SMS_WEBHOOK_URL;
      else process.env.SMS_WEBHOOK_URL = prevSmsWebhook;
      if (prevSmsRequired === undefined) delete process.env.SMS_REQUIRED;
      else process.env.SMS_REQUIRED = prevSmsRequired;
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  // PERF-002: production boot must refuse while TRUST_PROXY is unset or
  // malformed (an unset proxy flag silently collapses every client behind a
  // TLS-terminating proxy into one rate-limit bucket).
  await check('PERF-002: validateRuntimeEnv refuses production boot when TRUST_PROXY unset or not true/false', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    const prevSms = process.env.SMS_GATEWAY_URL;
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'e3b0c44298fc1c149afbf4c8996fb924';
      process.env.DEV_AUTH_ENABLED = 'false';
      process.env.SMS_GATEWAY_URL = 'https://sms.example.test/send';
      delete process.env.TRUST_PROXY;
      assert.throws(() => validateRuntimeEnv(), /TRUST_PROXY/);
      process.env.TRUST_PROXY = '';
      assert.throws(() => validateRuntimeEnv(), /TRUST_PROXY/);
      process.env.TRUST_PROXY = 'yes';
      assert.throws(() => validateRuntimeEnv(), /TRUST_PROXY/);
      process.env.TRUST_PROXY = 'true';
      assert.doesNotThrow(() => validateRuntimeEnv());
      process.env.TRUST_PROXY = 'false';
      assert.doesNotThrow(() => validateRuntimeEnv());
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevSecret;
      if (prevDevAuth === undefined) delete process.env.DEV_AUTH_ENABLED;
      else process.env.DEV_AUTH_ENABLED = prevDevAuth;
      if (prevSms === undefined) delete process.env.SMS_GATEWAY_URL;
      else process.env.SMS_GATEWAY_URL = prevSms;
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  await check('SEC-011: SmsGatewayService.send resolves via console fallback in test mode without a gateway URL', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSms = process.env.SMS_GATEWAY_URL;
    const prevSmsApi = process.env.SMS_API_URL;
    const prevSmsWebhook = process.env.SMS_WEBHOOK_URL;
    try {
      process.env.NODE_ENV = 'test';
      delete process.env.SMS_GATEWAY_URL;
      delete process.env.SMS_API_URL;
      delete process.env.SMS_WEBHOOK_URL;
      const svc = new SmsGatewayService();
      await svc.send('03001234567', 'test code 123456');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSms === undefined) delete process.env.SMS_GATEWAY_URL;
      else process.env.SMS_GATEWAY_URL = prevSms;
      if (prevSmsApi === undefined) delete process.env.SMS_API_URL;
      else process.env.SMS_API_URL = prevSmsApi;
      if (prevSmsWebhook === undefined) delete process.env.SMS_WEBHOOK_URL;
      else process.env.SMS_WEBHOOK_URL = prevSmsWebhook;
    }
  });

  await check('SEC-011: SmsGatewayService.send throws SMS_GATEWAY_URL not configured in production', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSms = process.env.SMS_GATEWAY_URL;
    const prevSmsApi = process.env.SMS_API_URL;
    const prevSmsWebhook = process.env.SMS_WEBHOOK_URL;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.SMS_GATEWAY_URL;
      delete process.env.SMS_API_URL;
      delete process.env.SMS_WEBHOOK_URL;
      const svc = new SmsGatewayService();
      await assert.rejects(() => svc.send('03001234567', 'test'), /SMS_GATEWAY_URL not configured/);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSms === undefined) delete process.env.SMS_GATEWAY_URL;
      else process.env.SMS_GATEWAY_URL = prevSms;
      if (prevSmsApi === undefined) delete process.env.SMS_API_URL;
      else process.env.SMS_API_URL = prevSmsApi;
      if (prevSmsWebhook === undefined) delete process.env.SMS_WEBHOOK_URL;
      else process.env.SMS_WEBHOOK_URL = prevSmsWebhook;
    }
  });

  await check('SEC-011: SmsGatewayService.send POSTs the {channel,recipient,message,payload} envelope with Bearer key and throws on HTTP 502', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSms = process.env.SMS_GATEWAY_URL;
    const prevSmsApi = process.env.SMS_API_URL;
    const prevSmsWebhook = process.env.SMS_WEBHOOK_URL;
    const prevSmsKey = process.env.SMS_API_KEY;
    const prevFetch = globalThis.fetch;
    let capturedBody: Record<string, unknown> | undefined;
    let capturedHeaders: Record<string, string> | undefined;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.SMS_API_URL;
      delete process.env.SMS_WEBHOOK_URL;
      process.env.SMS_GATEWAY_URL = 'https://sms.example.test/send';
      process.env.SMS_API_KEY = 'k-test-123';
      globalThis.fetch = (async (_url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return { ok: false, status: 502, statusText: 'Bad Gateway' } as Response;
      }) as unknown as typeof fetch;
      const svc = new SmsGatewayService();
      await assert.rejects(
        () => svc.send('03001234567', 'Your code is 123456', { payload: { orderId: 'o1' } }),
        /SMS gateway HTTP 502/
      );
      assert.equal(capturedBody?.channel, 'sms');
      assert.equal(capturedBody?.recipient, '03001234567');
      assert.equal(capturedBody?.message, 'Your code is 123456');
      assert.deepEqual(capturedBody?.payload, { orderId: 'o1' });
      assert.equal(capturedHeaders?.Authorization, 'Bearer k-test-123');
    } finally {
      globalThis.fetch = prevFetch;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSms === undefined) delete process.env.SMS_GATEWAY_URL;
      else process.env.SMS_GATEWAY_URL = prevSms;
      if (prevSmsApi === undefined) delete process.env.SMS_API_URL;
      else process.env.SMS_API_URL = prevSmsApi;
      if (prevSmsWebhook === undefined) delete process.env.SMS_WEBHOOK_URL;
      else process.env.SMS_WEBHOOK_URL = prevSmsWebhook;
      if (prevSmsKey === undefined) delete process.env.SMS_API_KEY;
      else process.env.SMS_API_KEY = prevSmsKey;
    }
  });

  await check('SEC-011: OtpService.request fails loud — 502 SMS_SEND_FAILED with challenge and rate window rolled back', async () => {
    const sqls: string[] = [];
    const em = {
      query: async (sql: string) => {
        sqls.push(sql);
        // SEC-011: the rate-window INSERT returns the inserted timestamp so
        // rollbackChallenge can delete exactly this request's row.
        if (sql.includes('RETURNING requested_at')) return [{ requested_at: new Date().toISOString() }];
        return [];
      }
    };
    const stub = {
      isInitialized: true,
      query: async (sql: string) => void sqls.push(sql),
      // SEC-011: withTx calls dataSource.transaction; the cb receives the em.
      transaction: async (cb: (m: unknown) => Promise<unknown>) => cb(em)
    };
    const otp = new OtpService(
      {
        send: async () => {
          throw new Error('SMS gateway HTTP 502');
        }
      },
      stub as unknown as DataSource
    );
    await assert.rejects(
      () => otp.request('03001234599', 'login'),
      (err: unknown) =>
        err instanceof HttpException &&
        err.getStatus() === 502 &&
        (err.getResponse() as { code?: string }).code === 'SMS_SEND_FAILED'
    );
    assert.equal(sqls.some((s) => s.includes('DELETE FROM otp_challenges')), true);
    assert.equal(sqls.some((s) => s.includes('DELETE FROM otp_rate_windows')), true);
    assert.equal(sqls.some((s) => s.includes('requested_at = $2::timestamptz')), true);
  });

  // PERF-007: reads run on one pooled connection without BEGIN/COMMIT; the
  // RLS GUC is set once and reset before release.
  await check('PERF-007: withRead sets the RLS context once, never opens a transaction, resets before release', async () => {
    const sqls: string[] = [];
    const params: unknown[][] = [];
    let released = false;
    const qr = {
      connect: async () => {},
      query: async (sql: string, p: unknown[] = []) => {
        sqls.push(sql);
        params.push(p);
        return [];
      },
      manager: { query: async () => [] },
      release: async () => {
        released = true;
      }
    };
    const ds = {
      createQueryRunner: () => qr,
      transaction: async () => {
        throw new Error('withRead must not open a transaction');
      }
    };
    await withRead(ds as unknown as DataSource, 'tenant-1', async (em) => {
      await em.query('SELECT 1');
      await em.query('SELECT 1');
    });
    assert.equal(sqls.filter((s) => s === 'SELECT set_config($1, $2, false)').length, 1);
    assert.deepEqual(params[0], ['app.tenant_id', 'tenant-1']);
    assert.equal(sqls[sqls.length - 1], "SELECT set_config('app.tenant_id', '', false)");
    assert.equal(released, true);
  });

  await check('PERF-007: withRead joins an ambient transaction instead of acquiring a connection', async () => {
    let acquired = false;
    const em = { query: async () => [] };
    const ds = {
      createQueryRunner: () => {
        acquired = true;
        throw new Error('unused');
      },
      transaction: async (cb: (m: unknown) => Promise<unknown>) => cb(em)
    };
    await withTx(ds as unknown as DataSource, async (outer) => {
      const out = await withRead(ds as unknown as DataSource, 'tenant-1', async (inner) => inner === outer);
      assert.equal(out, true);
    });
    assert.equal(acquired, false);
  });

  // 3b. Host binding policy (SEC-001)
  await check('resolveListenHost defaults to 127.0.0.1 and only widens for tunnels or explicit HOST', () => {
    assert.equal(resolveListenHost({}), '127.0.0.1');
    assert.equal(resolveListenHost({ ALLOW_TUNNEL_HOSTS: '' }), '127.0.0.1');
    assert.equal(resolveListenHost({ ALLOW_TUNNEL_HOSTS: ' demo.trycloudflare.com , other.trycloudflare.com ' }), '0.0.0.0');
    assert.equal(resolveListenHost({ HOST: '0.0.0.0' }), '0.0.0.0');
    assert.equal(resolveListenHost({ HOST: '  ' }), '127.0.0.1');
    assert.equal(resolveListenHost({ HOST: '::' }), '::');
  });

  // 4. Webhook SSRF protection (F-07)
  await check('isPrivateOrReservedAddr blocks IPv4-mapped IPv6, CGNAT, and bogon ranges (ipaddr.js)', () => {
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
    // SEC-012 additions: NAT64, Teredo, 6to4, multicast, unspecified, and
    // doc ranges are blocked; public v6 unicast and DNS names are not.
    assert.equal(isPrivateOrReservedAddr('64:ff9b::1'), true);
    assert.equal(isPrivateOrReservedAddr('2001:0:4136:e378:8000:63bf:3fff:fdd2'), true);
    assert.equal(isPrivateOrReservedAddr('2002::1'), true);
    assert.equal(isPrivateOrReservedAddr('2001:db8::1'), true);
    assert.equal(isPrivateOrReservedAddr('ff00::1'), true);
    assert.equal(isPrivateOrReservedAddr('::'), true);
    assert.equal(isPrivateOrReservedAddr('0.0.0.0'), true);
    assert.equal(isPrivateOrReservedAddr('192.0.2.1'), true);
    assert.equal(isPrivateOrReservedAddr('2606:4700:4700::1111'), false);
    assert.equal(isPrivateOrReservedAddr('example.com'), false, 'DNS name is not a literal IP — resolution check handles it');
    assert.equal(isPrivateOrReservedAddr('[::1]'), true, 'bracketed loopback still blocked');
  });

  // APIDB-014: webhook delivery contract — tenant_slug payload, signed timestamp.
  await check('buildWebhookBody carries tenant_slug + additive tenant_id/v with ISO occurred_at', () => {
    const body = buildWebhookBody({
      event: 'order.created',
      tenantId: '11111111-1111-4111-8111-111111111111',
      tenantSlug: 'my-shop',
      data: { order: 'INV-1' }
    });
    const parsed = JSON.parse(body);
    assert.equal(parsed.event, 'order.created');
    assert.equal(parsed.tenant_slug, 'my-shop');
    assert.equal(parsed.tenant_id, '11111111-1111-4111-8111-111111111111');
    assert.equal(parsed.v, 1);
    assert.deepEqual(parsed.data, { order: 'INV-1' });
    assert.ok(!Number.isNaN(Date.parse(parsed.occurred_at)));
  });

  await check('signWebhookBody emits t=,v1= HMAC over t.body (replay-safe)', () => {
    const body = '{"event":"order.created"}';
    const t = 1_752_000_000;
    const sig = signWebhookBody(body, 'secret', t);
    const expected = createHmac('sha256', 'secret').update(String(t) + '.' + body).digest('hex');
    assert.equal(sig, 't=' + t + ',v1=' + expected);
    assert.ok(/^t=\d+,v1=[0-9a-f]{64}$/.test(sig), sig);
    // A different timestamp or body yields a different MAC: a captured
    // delivery cannot be replayed outside the tolerance window.
    assert.notEqual(signWebhookBody(body, 'secret', t + 1), sig);
    assert.notEqual(signWebhookBody('{"event":"other"}', 'secret', t), sig);
    assert.equal(WEBHOOK_SIGNATURE_TOLERANCE_SECONDS, 300);
  });

  await check('renderTemplate renders the webhook_disabled owner alert', () => {
    const out = renderTemplate('webhook_disabled', 'en', { url: 'https://hooks.example.com/x' });
    assert.ok(out.includes('https://hooks.example.com/x'), out);
    assert.ok(out.includes('20'), out);
    assert.ok(renderTemplate('webhook_disabled', 'ur', { url: 'x' }).length > 0);
  });

  // 5. Static 4-6 digit Manager PIN & Single-Use Elevation Token (F-17, F-18)
  await check('SEC-010: verifyManagerPinHash accepts scrypt, rejects tampering and legacy v1 hashes', () => {
    // scrypt roundtrip: correct PIN verifies, wrong PIN does not.
    const stored = hashManagerPin('4829');
    assert.equal(stored.startsWith('scryptv1:'), true);
    assert.equal(verifyManagerPinHash('4829', stored), true);
    assert.equal(verifyManagerPinHash('9999', stored), false);
    // Tampered salt/derived hex fails closed.
    const parts = stored.split(':');
    const tamperedSalt = '00'.repeat(16) + ':' + parts[2];
    assert.equal(verifyManagerPinHash('4829', 'scryptv1:' + tamperedSalt), false);
    assert.equal(verifyManagerPinHash('4829', 'scryptv1:zz:' + parts[2]), false);
    assert.equal(verifyManagerPinHash('4829', 'scryptv1:'), false);
    // Legacy v1 unsalted SHA-256 (and the seeded default '1234') is rejected
    // outright — no crackable fallback remains.
    const legacy = createHash('sha256').update('cm_pin_v1:4829').digest('hex');
    assert.equal(verifyManagerPinHash('4829', legacy), false);
    assert.equal(verifyManagerPinHash('1234', createHash('sha256').update('cm_pin_v1:1234').digest('hex')), false);
    // Null/absent hashes never verify.
    assert.equal(verifyManagerPinHash('4829', null), false);
    assert.equal(verifyManagerPinHash('4829', undefined), false);
  });

  // 5. Static 4-6 digit Manager PIN & Single-Use Elevation Token (F-17, F-18)
  await check('PinService verifies 4-6 digit Manager PIN and enforces single-use elevation tokens', async () => {
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    // SEC-011: env-independent resolving stub (never depends on NODE_ENV).
    const otp = new OtpService({ send: async () => {} });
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

  await check('APIDB-019: shop_register OTP round-trip (in-memory store)', async () => {
    const otp = new OtpService({ send: async () => {} });
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    process.env.NODE_ENV = 'development';
    process.env.DEV_AUTH_ENABLED = 'true';
    try {
      const req = await otp.request('03001234567', 'shop_register');
      assert.ok(req.devCode && /^\d{6}$/.test(req.devCode));
      assert.equal(await otp.peekVerify('03001234567', 'shop_register', req.devCode), true);
      await otp.consume('03001234567', 'shop_register');
      assert.equal(await otp.peekVerify('03001234567', 'shop_register', req.devCode), false);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.DEV_AUTH_ENABLED = prevDevAuth;
    }
  });

  // AUD-C1-004: TOTP has no lockout of its own, so a valid SMS code previously
  // enabled unlimited 6-digit guessing for the code's 5-minute lifetime. Every
  // TOTP_INVALID now charges the purpose-scoped otp_challenges.attempts counter
  // the existing 3-attempt SMS lockout already enforces.
  await check('AUD-C1-004: failed TOTP attempts lock the SMS challenge after 3 but keep a correct code usable before then', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    process.env.NODE_ENV = 'development';
    process.env.DEV_AUTH_ENABLED = 'true';
    try {
      const otp = new OtpService({ send: async () => {} });
      const phone = '03001239991';
      const req = await otp.request(phone, 'login');
      const code = req.devCode ?? '';
      assert.equal(await otp.peekVerify(phone, 'login', code), true, 'correct code verifies before any TOTP failure');
      // Two TOTP failures keep the correct SMS code usable (not consumed).
      await otp.recordFailedTotpAttempt(phone, 'login');
      await otp.recordFailedTotpAttempt(phone, 'login');
      assert.equal(await otp.peekVerify(phone, 'login', code), true, 'correct code still verifies after 2 TOTP failures');
      // The third failure trips the existing 3-attempt lockout.
      await otp.recordFailedTotpAttempt(phone, 'login');
      assert.equal(await otp.peekVerify(phone, 'login', code), false, 'challenge locked after 3 TOTP failures');
      // Missing/consumed challenge is a no-op (pending-admin branch safety).
      await assert.doesNotReject(() => otp.recordFailedTotpAttempt(phone, 'login'));
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.DEV_AUTH_ENABLED = prevDevAuth;
    }
  });

  await check('AUD-C1-004: /auth/otp/verify charges TOTP_INVALID to the challenge; correct OTP+TOTP still verifies', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    process.env.NODE_ENV = 'development';
    process.env.DEV_AUTH_ENABLED = 'true';
    try {
      const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
      const otp = new OtpService({ send: async () => {} });
      const totp = {
        verifyWithStep: (_secret: string, code: string) =>
          code === 'GOOD01' ? { valid: true, step: 5000 } : { valid: false }
      };
      const auth = {
        getTotpSecret: async () => 'JBSWY3DPEHPK3PXP',
        checkAndRecordTotpStep: async () => true,
        resolveIdentity: async (rawPhone: string) => ({
          userId: '11111111-1111-4111-8111-111111111111',
          phone: rawPhone,
          name: 'Owner',
          email: null,
          locale: 'en',
          role: 'owner',
          isPlatformAdmin: false,
          memberships: []
        }),
        issueRefreshToken: async () => 'refresh-token'
      };
      const controller = new AuthController(
        otp,
        jwt,
        { record: () => undefined } as any,
        auth as any,
        {} as any,
        totp as any
      );

      // One failed TOTP does not consume the SMS code: the same code plus a
      // correct TOTP still verifies.
      const phoneA = '03001239992';
      const a = await otp.request(phoneA, 'login');
      await assert.rejects(
        () => controller.verify({ phone: phoneA, purpose: 'login', code: a.devCode, totp: 'BADBAD' } as any),
        (err: unknown) =>
          err instanceof HttpException && (err.getResponse() as { code?: string }).code === 'TOTP_INVALID'
      );
      const ok = await controller.verify({
        phone: phoneA,
        purpose: 'login',
        code: a.devCode,
        totp: 'GOOD01'
      } as any);
      assert.ok(ok.access_token, 'correct OTP+TOTP verifies after one failed TOTP attempt');

      // Three failed TOTPs trip the existing 3-attempt lockout; the SMS code
      // can no longer be paired with a correct TOTP.
      const phoneB = '03001239993';
      const b = await otp.request(phoneB, 'login');
      for (let i = 0; i < 3; i++) {
        await assert.rejects(
          () => controller.verify({ phone: phoneB, purpose: 'login', code: b.devCode, totp: 'BADBAD' } as any),
          (err: unknown) =>
            err instanceof HttpException && (err.getResponse() as { code?: string }).code === 'TOTP_INVALID'
        );
      }
      await assert.rejects(
        () => controller.verify({ phone: phoneB, purpose: 'login', code: b.devCode, totp: 'GOOD01' } as any),
        (err: unknown) =>
          err instanceof HttpException && (err.getResponse() as { code?: string }).code === 'PIN_INVALID'
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.DEV_AUTH_ENABLED = prevDevAuth;
    }
  });

  await check('AUD-C1-004: pending-secret admin TOTP failures are charged to the live challenge', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    process.env.NODE_ENV = 'development';
    process.env.DEV_AUTH_ENABLED = 'true';
    try {
      const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
      const otp = new OtpService({ send: async () => {} });
      const totp = {
        verifyWithStep: (_secret: string, code: string) =>
          code === 'GOOD01' ? { valid: true, step: 6000 } : { valid: false }
      };
      let confirmed = 0;
      const auth = {
        getTotpSecret: async () => null,
        getPlatformAdminTotpState: async () => ({ active: null, pending: 'JBSWY3DPEHPK3PXP' }),
        checkAndRecordTotpStep: async () => true,
        confirmTotpSecret: async () => {
          confirmed += 1;
        },
        resolveIdentity: async (rawPhone: string) => ({
          userId: '00000000-0000-4000-8000-000000000099',
          phone: rawPhone,
          name: 'Admin',
          email: null,
          locale: 'en',
          role: 'admin',
          isPlatformAdmin: true,
          memberships: []
        }),
        issueRefreshToken: async () => 'refresh-token'
      };
      const controller = new AuthController(
        otp,
        jwt,
        { record: () => undefined } as any,
        auth as any,
        {} as any,
        totp as any
      );

      // One failed TOTP, then the same SMS code + correct TOTP verifies.
      const phoneA = '03001239994';
      const a = await otp.request(phoneA, 'login');
      await assert.rejects(
        () => controller.verify({ phone: phoneA, purpose: 'login', code: a.devCode, totp: 'BADBAD' } as any),
        (err: unknown) =>
          err instanceof HttpException && (err.getResponse() as { code?: string }).code === 'TOTP_INVALID'
      );
      const ok = await controller.verify({
        phone: phoneA,
        purpose: 'login',
        code: a.devCode,
        totp: 'GOOD01'
      } as any);
      assert.ok(ok.access_token, 'pending admin verifies after one failed TOTP');
      assert.equal(confirmed, 1, 'enrollment confirmed exactly once');

      // Three failed TOTPs lock the challenge for a pending-secret admin too.
      const phoneB = '03001239995';
      const b = await otp.request(phoneB, 'login');
      for (let i = 0; i < 3; i++) {
        await assert.rejects(
          () => controller.verify({ phone: phoneB, purpose: 'login', code: b.devCode, totp: 'BADBAD' } as any),
          (err: unknown) =>
            err instanceof HttpException && (err.getResponse() as { code?: string }).code === 'TOTP_INVALID'
        );
      }
      await assert.rejects(
        () => controller.verify({ phone: phoneB, purpose: 'login', code: b.devCode, totp: 'GOOD01' } as any),
        (err: unknown) =>
          err instanceof HttpException && (err.getResponse() as { code?: string }).code === 'PIN_INVALID'
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.DEV_AUTH_ENABLED = prevDevAuth;
    }
  });

  // 5b. DB-005: OTP rate limit serializes per phone with an advisory lock inside
  // one transaction, so concurrent requests cannot all pass the read-then-write check.
  await check('DB-005: enforceRateLimit takes the per-phone advisory lock before any window query', async () => {
    const txCalls: { sql: string; params: unknown[] }[] = [];
    const em = {
      query: async (sql: string, params: unknown[]) => {
        txCalls.push({ sql, params });
        if (sql.includes('WITH recent AS')) return [{ status: 'OK' }];
        return [];
      }
    };
    const stub = {
      isInitialized: true,
      query: async () => [],
      transaction: async (cb: (m: unknown) => Promise<unknown>) => cb(em)
    };
    const otp = new OtpService({ send: async () => {} }, stub as unknown as DataSource);
    await otp.request('03001234567', 'login');
    assert.equal(txCalls[0].sql.includes('pg_advisory_xact_lock(hashtextextended($1, 0))'), true);
    assert.deepEqual(txCalls[0].params, ['otp_rate:03001234567']);
    assert.equal(txCalls[1].sql.includes('DELETE FROM otp_rate_windows'), true);
    assert.equal(txCalls[2].sql.includes('WITH recent AS'), true);
    // SYS3-SEC-004: the daily send budget is checked after the window status,
    // before the window row is inserted.
    assert.equal(txCalls[3].sql.includes("interval '24 hours'"), true);
    assert.equal(txCalls[4].sql.includes('INSERT INTO otp_rate_windows'), true);
  });

  await check('DB-005: COOLDOWN_ACTIVE inside the lock transaction throws 429 and inserts nothing', async () => {
    const sqls: string[] = [];
    const em = {
      query: async (sql: string) => {
        sqls.push(sql);
        if (sql.includes('WITH recent AS')) return [{ status: 'COOLDOWN_ACTIVE' }];
        return [];
      }
    };
    const stub = {
      isInitialized: true,
      query: async () => [],
      transaction: async (cb: (m: unknown) => Promise<unknown>) => cb(em)
    };
    const otp = new OtpService({ send: async () => {} }, stub as unknown as DataSource);
    await assert.rejects(
      () => otp.request('03001234562', 'login'),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 429
    );
    assert.equal(sqls.some((s) => s.includes('INSERT INTO otp_rate_windows')), false);
  });

  await check('DB-005: RATE_LIMITED inside the lock transaction throws 429 and inserts nothing', async () => {
    const sqls: string[] = [];
    const em = {
      query: async (sql: string) => {
        sqls.push(sql);
        if (sql.includes('WITH recent AS')) return [{ status: 'RATE_LIMITED' }];
        return [];
      }
    };
    const stub = {
      isInitialized: true,
      query: async () => [],
      transaction: async (cb: (m: unknown) => Promise<unknown>) => cb(em)
    };
    const otp = new OtpService({ send: async () => {} }, stub as unknown as DataSource);
    await assert.rejects(
      () => otp.request('03001234563', 'login'),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 429
    );
    assert.equal(sqls.some((s) => s.includes('INSERT INTO otp_rate_windows')), false);
  });

  await check('DB-005: DB failure falls back to the in-memory limiter (cooldown on 2nd request)', async () => {
    const stub = {
      isInitialized: true,
      query: async () => {
        throw new Error('db down');
      },
      transaction: async () => {
        throw new Error('db down');
      }
    };
    const otp = new OtpService({ send: async () => {} }, stub as unknown as DataSource);
    await otp.request('03001234564', 'login');
    await assert.rejects(
      () => otp.request('03001234564', 'login'),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 429
    );
  });

  // PERF-001: standard tier must never touch the database on the request path.
  await check('PERF-001: standard tier performs zero DB queries on the request path', async () => {
    const queries: unknown[][] = [];
    const ds = {
      isInitialized: true,
      query: async (...args: unknown[]) => {
        queries.push(args as unknown[]);
        return [{ count: 1, reset_at: new Date(Date.now() + 60000) }];
      }
    };
    const rl = new RateLimitMiddleware(ds as never);
    let allowed = false;
    rl.use({ originalUrl: '/categories', ip: '192.168.1.7' }, {}, () => {
      allowed = true;
    });
    assert.equal(allowed, true);
    assert.equal(queries.length, 0);
  });
  await check('PERF-001: strict tier keeps the per-request persisted upsert', async () => {
    const queries: unknown[][] = [];
    const ds = {
      isInitialized: true,
      query: async (...args: unknown[]) => {
        queries.push(args as unknown[]);
        return [{ count: 1, reset_at: new Date(Date.now() + 60000) }];
      }
    };
    const rl = new RateLimitMiddleware(ds as never);
    let allowed = false;
    rl.use({ originalUrl: '/auth/otp/request', ip: '192.168.1.7' }, {}, () => {
      allowed = true;
    });
    // enforceDbRateLimit is async: next() fires in a microtask after the
    // upsert promise resolves, so yield one tick before asserting.
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(allowed, true);
    assert.equal(queries.length, 1);
    assert.equal(String(queries[0]?.[0]).includes('INSERT INTO rate_limit_buckets'), true);
  });
  await check('PERF-001: standard bucket 429s locally once drained, with Retry-After and no DB call', async () => {
    const queries: unknown[][] = [];
    const ds = {
      isInitialized: true,
      query: async (...args: unknown[]) => {
        queries.push(args as unknown[]);
        return [{ count: 1, reset_at: new Date(Date.now() + 60000) }];
      }
    };
    const rl = new RateLimitMiddleware(ds as never);
    process.env.RATE_LIMIT_MAX = '3';
    let status = 0;
    let retryAfter = '';
    const res = {
      status(n: number) {
        status = n;
        return this;
      },
      setHeader(k: string, v: string) {
        if (k === 'Retry-After') retryAfter = v;
        return this;
      },
      json() {}
    };
    for (let i = 0; i < 3; i++) rl.use({ originalUrl: '/categories', ip: '192.168.1.8' }, {}, () => {});
    rl.use({ originalUrl: '/categories', ip: '192.168.1.8' }, res, () => {});
    assert.equal(status, 429);
    assert.ok(Number(retryAfter) >= 1);
    assert.equal(queries.length, 0);
    delete process.env.RATE_LIMIT_MAX;
  });
  await check('PERF-001: delta sync clamps the local bucket on global overage', async () => {
    const ds = {
      isInitialized: true,
      query: async (...args: unknown[]) => [{ count: 999, reset_at: new Date(Date.now() + 30000) }]
    };
    const rl = new RateLimitMiddleware(ds as never);
    rl.use({ originalUrl: '/categories', ip: '192.168.1.9' }, {}, () => {});
    (rl as unknown as { lastFlushAt: number }).lastFlushAt = 0;
    await (rl as unknown as { flushStandardDeltas: (max: number, windowMs: number) => Promise<void> }).flushStandardDeltas(120, 60000);
    let status = 0;
    rl.use(
      { originalUrl: '/categories', ip: '192.168.1.9' },
      {
        status(n: number) {
          status = n;
          return this;
        },
        setHeader() {
          return this;
        },
        json() {}
      },
      () => {}
    );
    assert.equal(status, 429); // clamped until the global reset_at
  });

  await check('withTx retries serialization failures and withRead resets its tenant GUC (cycle-4 reliability)', async () => {
    // tx-context 68-69: the 40001 retry path (transient serialization).
    let attempts = 0;
    const fakeEm = { query: async () => undefined } as never;
    const fakeDs = {
      transaction: async (fn: (em: never) => Promise<unknown>) => {
        attempts += 1;
        if (attempts < 3) {
          const err = new Error('could not serialize access') as Error & { code: string };
          err.code = '40001';
          throw err;
        }
        return fn(fakeEm);
      }
    } as never;
    const result = await withTx(fakeDs, async () => 'retried-ok');
    assert.equal(result, 'retried-ok');
    assert.equal(attempts, 3, 'two retries then success');
    // tx-context 107-108: the GUC reset failure is logged, never thrown.
    const failResetEm = {
      query: async (sql: string) => {
        if (sql.includes("set_config('app.tenant_id'") && sql.includes('false')) {
          throw new Error('reset failed');
        }
        return undefined;
      }
    } as never;
    const readDs = {
      transaction: async (fn: (em: unknown) => Promise<unknown>) => fn(failResetEm),
      createQueryRunner: () => ({
        connect: async () => undefined,
        query: (sql: string) => (failResetEm as { query: (s: string) => Promise<unknown> }).query(sql),
        release: async () => undefined
      })
    } as never;
    const readRes = await withRead(readDs, '11111111-1111-4111-8111-111111111111', async () => 'read-ok');
    assert.equal(readRes, 'read-ok');
  });

  await check('SYS3-TST-004: the CORS origin checker allows the allowlist + tunnel hosts and denies strangers', async () => {
    const { buildCorsOriginChecker, buildUploadsSetHeaders } = await import('../src/main');
    const checkOrigin = (origin: string | undefined): boolean => {
      let ok = false;
      buildCorsOriginChecker()(origin, (_e, o) => { ok = o === true; });
      return ok;
    };
    // Default allowlist + no-Origin requests.
    assert.equal(checkOrigin(undefined), true);
    assert.equal(checkOrigin('http://localhost:3001'), true);
    assert.equal(checkOrigin('http://localhost:3003'), true);
    assert.equal(checkOrigin('https://evil.example'), false);
    // Explicit tunnel-host list (cloudflared quick tunnels).
    const prev = process.env.ALLOW_TUNNEL_HOSTS;
    process.env.ALLOW_TUNNEL_HOSTS = 'demo.trycloudflare.com';
    try {
      assert.equal(checkOrigin('https://demo.trycloudflare.com'), true);
      assert.equal(checkOrigin('https://other.trycloudflare.com'), false, 'only the explicit host, never a wildcard');
    } finally {
      if (prev === undefined) delete process.env.ALLOW_TUNNEL_HOSTS; else process.env.ALLOW_TUNNEL_HOSTS = prev;
    }
    // /uploads immutable-cache + cross-origin headers.
    const headers: Record<string, string> = {};
    buildUploadsSetHeaders()({ setHeader: (n, v) => { headers[n] = v; } });
    assert.equal(headers['Cross-Origin-Resource-Policy'], 'cross-origin');
    assert.equal(headers['Cache-Control'], 'public, max-age=31536000, immutable');
  });

  await check('FR-AUTH-LOGIN: scryptv1 password verification round-trips and rejects tampering', () => {
    const { scryptSync, randomBytes } = require('node:crypto') as typeof import('node:crypto');
    const salt = randomBytes(16).toString('hex');
    const hash = 'scryptv1:' + salt + ':' + scryptSync('Lawn@12345', 'cm_pin_v2:' + salt, 32).toString('hex');
    const svc = new AuthService();
    assert.equal(svc.verifyPasswordHash('Lawn@12345', hash), true);
    assert.equal(svc.verifyPasswordHash('wrong', hash), false);
    assert.equal(svc.verifyPasswordHash('Lawn@12345', null), false);
    assert.equal(svc.verifyPasswordHash('Lawn@12345', 'legacy-sha'), false);
  });

  await check('FR-AUTH-LOGIN: email-2FA challenge verifies once, caps attempts, and honors remember-me TTLs', async () => {
    // SYS5-API-006: the dev-code double gate requires development +
    // DEV_AUTH_ENABLED=true. CI runs this suite under NODE_ENV=test (the
    // mutation-sample job and the coverage/test steps), where the gate
    // fails closed and devCode is undefined — set the gate explicitly for
    // this check and restore the ambient env afterwards.
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDevAuth = process.env.DEV_AUTH_ENABLED;
    process.env.NODE_ENV = 'development';
    process.env.DEV_AUTH_ENABLED = 'true';
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    const { scryptSync, randomBytes } = require('node:crypto') as typeof import('node:crypto');
    const salt = randomBytes(16).toString('hex');
    const pwHash = 'scryptv1:' + salt + ':' + scryptSync('Lawn@12345', 'cm_pin_v2:' + salt, 32).toString('hex');
    const fakeDs = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('FROM users')) return [{ id: 'u-owner', phone: '03011110001', email: 'owner@lawn-arena.pk', password_hash: pwHash }];
        if (sql.includes('platform_user_primary_membership')) return [{ tenant_id: 't-lawn', role: 'owner' }];
        return [];
      }
    } as never;
    const svc = new AuthService(fakeDs);
    const req = await svc.requestLogin2fa('03011110001', 'Lawn@12345');
    assert.ok(req.challengeId);
    assert.equal(req.emailMasked, 'o***@lawn-arena.pk');
    assert.match(req.devCode ?? '', /^\d{6}$/);
    // wrong code rejects + caps attempts
    await assert.rejects(() => svc.verifyLogin2fa(req.challengeId, '000000', true), (e: unknown) => (e as { response?: { code?: string } })?.response?.code === 'LOGIN_CODE_INVALID');
    const ok = await svc.verifyLogin2fa(req.challengeId, req.devCode!, true);
    assert.equal(ok.user.role, 'owner');
    // SYS5-XSYS-007: snake_case tenant_id on the login/verify response.
    assert.equal(ok.user.tenant_id, 't-lawn');
    assert.ok(ok.refreshToken.length > 20);
    // a used challenge cannot be replayed
    await assert.rejects(() => svc.verifyLogin2fa(req.challengeId, req.devCode!, true), (e: unknown) => (e as { response?: { code?: string } })?.response?.code === 'LOGIN_CHALLENGE_EXPIRED');

    // wrong password / missing email / blocked user / attempt cap branches
    await assert.rejects(() => svc.requestLogin2fa('03011110001', 'wrong'), (e: unknown) => (e as { response?: { code?: string } })?.response?.code === 'INVALID_CREDENTIALS');
    const noEmailDs = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('FROM users')) return [{ id: 'u-2', phone: '03022220002', email: null, password_hash: pwHash }];
        if (sql.includes('platform_user_primary_membership')) return [{ tenant_id: 't-2', role: 'owner' }];
        return [];
      }
    } as never;
    const svc2 = new AuthService(noEmailDs);
    await assert.rejects(() => svc2.requestLogin2fa('03022220002', 'Lawn@12345'), (e: unknown) => (e as { response?: { code?: string } })?.response?.code === 'EMAIL_NOT_CONFIGURED');

    const capDs = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('FROM users')) return [{ id: 'u-3', phone: '03033330003', email: 'owner@kids.pk', password_hash: pwHash }];
        if (sql.includes('platform_user_primary_membership')) return [{ tenant_id: 't-3', role: 'staff' }];
        return [];
      }
    } as never;
    const svc3 = new AuthService(capDs);
    const req3 = await svc3.requestLogin2fa('03033330003', 'Lawn@12345');
    for (let i = 0; i < 5; i++) {
      await assert.rejects(() => svc3.verifyLogin2fa(req3.challengeId, '000000', false), (e: unknown) => (e as { response?: { code?: string } })?.response?.code === 'LOGIN_CODE_INVALID');
    }
    await assert.rejects(() => svc3.verifyLogin2fa(req3.challengeId, req3.devCode!, false), (e: unknown) => (e as { response?: { code?: string } })?.response?.code === 'LOGIN_TOO_MANY_ATTEMPTS');

    // no-DataSource branch + the notification delivery failure path
    const memSvc = new AuthService();
    await assert.rejects(() => memSvc.requestLogin2fa('03011110001', 'x'), (e: unknown) => (e as { response?: { code?: string } })?.response?.code === 'INVALID_CREDENTIALS');
    const throwDs = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('FROM users')) return [{ id: 'u-4', phone: '03044440004', email: 'owner@silk.pk', password_hash: pwHash }];
        if (sql.includes('platform_user_primary_membership')) return [{ tenant_id: 't-4', role: 'owner' }];
        return [];
      }
    } as never;
    const throwNotif = { send: async () => { throw new Error('smtp down'); } } as never;
    const svc4 = new AuthService(throwDs, throwNotif);
    const req4 = await svc4.requestLogin2fa('03044440004', 'Lawn@12345');
    assert.ok(req4.challengeId, 'email delivery failure is best-effort — the challenge still issues');
    process.env.NODE_ENV = prevNodeEnv;
    process.env.DEV_AUTH_ENABLED = prevDevAuth;
  });

  await check('SYS3-API-002: the rate limiter warns at boot when the standard tier is per-process in production', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const { RateLimitMiddleware } = await import('../src/common/http/rate-limit.middleware');
      // Construction alone must not throw; the warning is emitted via logJson.
      const mw = new RateLimitMiddleware(undefined, undefined);
      assert.ok(mw);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await check('SYS3-SEC-004: per-phone daily OTP budget rejects with OTP_DAILY_LIMIT once exhausted', async () => {
    const otp = new OtpService({ send: async () => {} });
    const phone = '03009990001';
    // Seed 20 in-memory daily sends spread beyond the 60s cooldown + 5/10min
    // window so ONLY the daily cap trips.
    const now = Date.now();
    (otp as unknown as { requestTimes: Map<string, number[]> }).requestTimes.set(
      phone,
      Array.from({ length: 20 }, (_, i) => now - (i + 1) * 120_000)
    );
    let code: string | undefined;
    try {
      await otp.request(phone, 'login');
    } catch (e) {
      code = (e as { response?: { code?: string } })?.response?.code ?? (e as { message?: string })?.message;
    }
    assert.equal(code, 'OTP_DAILY_LIMIT');
  });

  // 6. Notification template rendering (E12: bilingual EN/UR catalogue)
  await check('renderTemplate substitutes EN placeholders', () => {
    assert.equal(
      renderTemplate('order_placed', 'en', { order: 'ORD-42', total: 1500, track: 'https://clothmarket.pk/track?t=abc' }),
      'Order ORD-42 placed — total 1500. Track: https://clothmarket.pk/track?t=abc'
    );
    // SYS3-WEB-004: without a track payload the placeholder renders empty
    // (missing placeholders are tolerated by design).
    assert.equal(
      renderTemplate('order_placed', 'en', { order: 'ORD-42', total: 1500 }),
      'Order ORD-42 placed — total 1500. Track: '
    );
  });

  await check('renderTemplate renders the Pakistani Urdu template', () => {
    assert.equal(
      renderTemplate('order_placed', 'ur', { order: 'ORD-42', total: 1500, track: 'https://clothmarket.pk/track?t=abc' }),
      'آرڈر ORD-42 درج ہو گیا — کل رقم 1500۔ ٹریکنگ: https://clothmarket.pk/track?t=abc'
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

  // adm-17: bilingual admin decision templates.
  await check('renderTemplate covers shop_approved in EN and UR', () => {
    assert.equal(renderTemplate('shop_approved', 'en', { shop: 'Demo Store' }), 'Good news — your shop Demo Store has been approved and is live!');
    assert.equal(renderTemplate('shop_approved', 'ur', { shop: 'Demo Store' }), 'خوشخبری! آپ کی دکان Demo Store منظور ہو گئی ہے اور اب لائیو ہے!');
  });

  await check('renderTemplate covers shop_suspended/shop_rejected with reasons', () => {
    assert.equal(renderTemplate('shop_suspended', 'en', { shop: 'Demo Store', reason: 'Terms violation' }), 'Your shop Demo Store has been suspended. Terms violation');
    assert.equal(renderTemplate('shop_rejected', 'ur', { shop: 'Demo Store', reason: 'نامکمل دستاویزات' }), 'آپ کی دکان Demo Store کی درخواست مسترد کر دی گئی۔ نامکمل دستاویزات');
  });

  await check('renderTemplate covers shop_reactivated and dispute outcomes', () => {
    assert.equal(renderTemplate('shop_reactivated', 'en', { shop: 'Demo Store' }), 'Your shop Demo Store is active again.');
    assert.equal(renderTemplate('dispute_resolved', 'en', { target: 'ORD-9', resolution: 'Refund issued' }), 'Dispute about ORD-9 was resolved. Refund issued');
    assert.equal(renderTemplate('dispute_dismissed', 'ur', { target: 'ORD-9', resolution: 'ناقص ثبوت' }), 'ORD-9 کا تنازع خارج کر دیا گیا۔ ناقص ثبوت');
  });

  // 7. Code 128 encoder (E5: FR-BAR-005)
  await check('Code 128 "1234" START C vector: checkDigit 82, values [105,12,34] + STOP', () => {
    const enc = encodeCode128('1234');
    assert.equal(enc.checkDigit, 82);
    assert.equal(checksum([105, 12, 34]), 82); // (105 + 12*1 + 34*2) % 103
    const values = [...enc.encodedText].map((c) => c.charCodeAt(0));
    assert.equal(values[0], CODE128_START_C);
    assert.deepEqual(values.slice(0, -2), [105, 12, 34]);
    assert.equal(values[values.length - 1], CODE128_STOP_CODE);
    // Start + two digit pairs + check symbol (4 x 11 modules) + 13-module stop.
    assert.equal(enc.widths.reduce((a, b) => a + b, 0), 4 * 11 + 13);
    // renderBars emits one rect per bar element (3 per symbol, 4 in the stop).
    const bars = renderBars(enc.widths);
    assert.ok(bars.includes('<rect'));
    assert.equal((bars.match(/<rect/g) ?? []).length, 4 * 3 + 4);
  });

  await check('Code 128 "AB-12 34567" round-trips: re-derived value sequence matches checksum formula', () => {
    const enc = encodeCode128('AB-12 34567');
    const values = [...enc.encodedText].map((c) => c.charCodeAt(0));
    assert.equal(values[values.length - 1], CODE128_STOP_CODE);
    const checkVal = values[values.length - 2];
    assert.equal(checkVal, enc.checkDigit);
    assert.equal(checksum(values.slice(0, -2)), checkVal);
    // The string mixes letters, '-', space and digits: a code-set switch must appear.
    const dataPart = values.slice(1, -2);
    assert.ok(dataPart.some((v) => v === 99 || v === 100), 'expected a code-set switch');
  });

  await check('Code 128 "00123456789012" (EAN-13) starts in C and checksums', () => {
    const enc = encodeCode128('00123456789012');
    const values = [...enc.encodedText].map((c) => c.charCodeAt(0));
    assert.equal(values[0], CODE128_START_C);
    assert.equal(values[1], 0); // first pair "00"
    assert.equal(checksum(values.slice(0, -2)), enc.checkDigit);
  });

  await check('Code 128 rejects empty input and non-printable/non-ASCII chars', () => {
    assert.throws(() => encodeCode128(''), /CODE128_EMPTY/);
    assert.throws(() => encodeCode128('héllo'), /CODE128_CHARSET/);
    assert.throws(() => encodeCode128('a\u0001b'), /CODE128_CHARSET/);
  });

  // 8. Label SVG + PDF generation (E5: FR-BAR-006)
  await check('generateLabelSvg: svg shell, truncated name, sku, price, bars, deterministic', () => {
    const data: LabelData = {
      name: 'Embroidered Kameez Summer Collection Lahore',
      sku: 'E5-ABC-123',
      code: '8964001234567',
      priceRs: 'Rs 2,999.00'
    };
    const svg = generateLabelSvg(data);
    assert.ok(svg.startsWith('<svg '));
    assert.ok(svg.includes('viewBox="0 0 300 120"'));
    assert.ok(svg.includes('E5-ABC-123'));
    assert.ok(svg.includes('Rs 2,999.00'));
    assert.ok(svg.includes('<rect'));
    assert.ok(svg.includes('Embroidered Kameez Summ')); // truncated to 26 incl '...'
    assert.ok(!svg.includes('Lahore'), 'over-long name must be truncated');
    assert.equal(svg, generateLabelSvg(data)); // deterministic
  });

  await check('stackLabelsSvg stacks N labels with gap in one document', () => {
    const d: LabelData = { name: 'X', sku: 'S-1', code: '1234', priceRs: 'Rs 10.00' };
    const sheet = stackLabelsSvg([d, d, d]);
    assert.ok(sheet.includes('height="376"')); // 3*120 + 2*8
    assert.ok(sheet.includes('viewBox="0 0 300 376"'));
    assert.equal((sheet.match(/<g transform="translate\(0,/g) ?? []).length, 3);
  });

  await check('generatePdf: %PDF- header, %%EOF, xref/trailer, exact /Length values', () => {
    const labels: LabelData[] = [
      { name: 'Label One', sku: 'SKU-1', code: '1234567890', priceRs: 'Rs 1,000.00' },
      { name: 'Label Two', sku: 'SKU-2', code: 'AB-12', priceRs: 'Rs 500.00' }
    ];
    const pdf = generatePdf(labels).toString('latin1');
    assert.ok(pdf.startsWith('%PDF-'));
    assert.ok(pdf.endsWith('%%EOF\n'));
    assert.ok(pdf.includes('/Type /Catalog'));
    assert.ok(pdf.includes('/Count 1')); // page count object
    assert.ok(pdf.includes('/Size 6')); // 0..5: catalog, pages, page, stream, font
    assert.ok(pdf.includes('/BaseFont /Helvetica'));
    assert.ok(pdf.includes('startxref'));
    assert.ok(pdf.includes('SKU-1'));
    assert.ok(pdf.includes('SKU-2'));
    const lengthRe = /\/Length (\d+) >>\s*stream\n/g;
    let m: RegExpExecArray | null;
    let streamsChecked = 0;
    while ((m = lengthRe.exec(pdf)) !== null) {
      const bodyStart = m.index + m[0].length;
      const endIdx = pdf.indexOf('endstream', bodyStart);
      assert.ok(endIdx > 0, 'stream terminator present');
      const stream = pdf.slice(bodyStart, endIdx - 1);
      assert.equal(stream.length, Number(m[1]), 'stream /Length matches actual bytes');
      streamsChecked += 1;
    }
    assert.equal(streamsChecked, 1); // one page
  });

  await check('generatePdf paginates 25 labels across two pages', () => {
    const many = generatePdf(
      Array.from({ length: 25 }, (_, i) => ({
        name: 'Label ' + i,
        sku: 'S-' + i,
        code: String(1000 + i),
        priceRs: 'Rs 100.00'
      }))
    ).toString('latin1');
    assert.ok(many.includes('/Count 2'));
    assert.ok(many.includes('/Size 8'));
    assert.ok(many.endsWith('%%EOF\n'));
  });

  // 9. Invoice PDF generation (E7: FR-INV-003)
  const invoicePdfData: InvoicePdfData = {
    invoice: {
      number: 'INV-2026-000007',
      type: 'sale',
      totalPaisa: 540000,
      taxBreakdown: [{ taxClass: 'zero', rateBps: 0, amountPaisa: 0 }],
      voided: false,
      createdAt: '2026-11-24T09:30:00.000Z'
    },
    shop: { name: 'E7 Test Shop', city: 'Lahore', phone: '03001234567' },
    order: { number: 'ORD-2026-000010', customerName: 'Asma Khan', customerPhone: '03009990000' },
    items: [
      { name: 'Embroidered Kameez', sku: 'E7-SKU-1', qty: 2, unitPricePaisa: 300000 },
      { name: 'Cotton Dupatta', sku: 'E7-SKU-2', qty: 1, unitPricePaisa: 50000 }
    ]
  };

  await check('buildInvoicePdf: %PDF- header, %%EOF footer, single A4 page, Helvetica, exact /Length', () => {
    const pdf = buildInvoicePdf(invoicePdfData).toString('latin1');
    assert.ok(pdf.startsWith('%PDF-'));
    assert.ok(pdf.endsWith('%%EOF\n'));
    assert.ok(pdf.includes('/Type /Catalog'));
    assert.ok(pdf.includes('/MediaBox [0 0 595 842]'));
    assert.ok(pdf.includes('/Count 1'));
    assert.ok(pdf.includes('/Size 6'));
    assert.ok(pdf.includes('/BaseFont /Helvetica'));
    assert.ok(pdf.includes('startxref'));
    const lengthRe = /\/Length (\d+) >>\s*stream\n/g;
    let m: RegExpExecArray | null;
    let streamsChecked = 0;
    while ((m = lengthRe.exec(pdf)) !== null) {
      const bodyStart = m.index + m[0].length;
      const endIdx = pdf.indexOf('endstream', bodyStart);
      assert.ok(endIdx > 0, 'stream terminator present');
      const stream = pdf.slice(bodyStart, endIdx - 1);
      assert.equal(stream.length, Number(m[1]), 'stream /Length matches actual bytes');
      streamsChecked += 1;
    }
    assert.equal(streamsChecked, 1);
  });

  await check('buildInvoicePdf content stream contains shop, title, invoice number, items, rupee amounts, footer', () => {
    const pdf = buildInvoicePdf(invoicePdfData).toString('latin1');
    assert.ok(pdf.includes('E7 Test Shop'));
    assert.ok(pdf.includes('INVOICE'));
    assert.ok(pdf.includes('INV-2026-000007'));
    assert.ok(pdf.includes('Embroidered Kameez'));
    assert.ok(pdf.includes('E7-SKU-1'));
    assert.ok(pdf.includes('Rs 5,400.00')); // formatPaisa(540000)
    assert.ok(pdf.includes('Rs 3,000.00')); // unit price
    assert.ok(pdf.includes('Powered by ClothMarket'));
    assert.ok(pdf.includes('Asma Khan'));
    assert.ok(pdf.includes('03009990000'));
  });

  await check('buildInvoicePdf renders VOID watermark and void reason for voided invoices', () => {
    const pdf = buildInvoicePdf({
      ...invoicePdfData,
      invoice: { ...invoicePdfData.invoice, voided: true, voidReason: 'Duplicate entry' }
    }).toString('latin1');
    assert.ok(pdf.includes('(VOID) Tj')); // rotated watermark glyph run
    assert.ok(pdf.includes('VOIDED'));
    assert.ok(pdf.includes('Duplicate entry'));
  });

  await check('buildInvoicePdf renders CREDIT NOTE title for credit invoices', () => {
    const pdf = buildInvoicePdf({
      ...invoicePdfData,
      invoice: { ...invoicePdfData.invoice, type: 'credit', totalPaisa: 650000 }
    }).toString('latin1');
    assert.ok(pdf.includes('CREDIT NOTE'));
    assert.ok(pdf.includes('Rs 6,500.00')); // credit note grand total
  });

  await check('buildInvoicePdf survives empty items and non-latin1 text (latin1 fallback)', () => {
    const pdf = buildInvoicePdf({
      ...invoicePdfData,
      shop: { name: 'Caf\u00e9 \u2615 Shop' },
      order: undefined,
      items: []
    }).toString('latin1');
    assert.ok(pdf.startsWith('%PDF-'));
    assert.ok(pdf.endsWith('%%EOF\n'));
    assert.ok(!pdf.includes('\u2615'), 'non-latin1 chars must be mapped out of the stream');
  });

  // 10. Sales report CSV/PDF export (E13: FR-RPT-002)
  const salesRows: SalesReportRow[] = [
    {
      number: 'ORD-2026-000001',
      source: 'pos',
      status: 'delivered',
      total_paisa: 540000,
      paid_paisa: 540000,
      created_at: '2026-11-24T09:30:00.000Z'
    },
    {
      number: 'ORD-2026-000002',
      source: 'storefront',
      status: 'pending',
      total_paisa: 123456,
      paid_paisa: 0,
      created_at: '2026-11-23T21:05:00.000Z'
    },
    {
      number: 'ORD-2026-000003',
      source: 'marketplace',
      status: 'delivered',
      total_paisa: 100,
      paid_paisa: 100,
      created_at: '2026-11-22T12:00:00.000Z'
    }
  ];

  await check('buildSalesCsv: RFC 4180 header, one line per row in order, PKT timestamps, CRLF endings', () => {
    const csv = buildSalesCsv(salesRows);
    const lines = csv.trimEnd().split('\r\n');
    assert.equal(lines[0], 'number,source,status,total_paisa,paid_paisa,created_at');
    assert.equal(lines.length, 1 + salesRows.length);
    assert.equal(lines[1], 'ORD-2026-000001,pos,delivered,540000,540000,2026-11-24 14:30');
    assert.equal(lines[2], 'ORD-2026-000002,storefront,pending,123456,0,2026-11-24 02:05');
    assert.ok(csv.endsWith('\r\n'));
  });

  await check('buildSalesCsv: fields containing commas and quotes are RFC 4180 escaped', () => {
    const csv = buildSalesCsv([
      {
        number: 'ORD-1, "A"',
        source: 'pos',
        status: 'shipped',
        total_paisa: 1,
        paid_paisa: 0,
        created_at: '2026-11-24T00:00:00.000Z'
      }
    ]);
    assert.ok(csv.includes('"ORD-1, ""A"""'), 'comma+quote field must be double-quoted with quotes doubled');
  });

  await check('formatPktYmdHm: known UTC instants render in PKT YYYY-MM-DD HH:mm', () => {
    assert.equal(formatPktYmdHm('2026-11-24T09:30:00.000Z'), '2026-11-24 14:30');
    assert.equal(formatPktYmdHm('2026-11-23T21:05:00.000Z'), '2026-11-24 02:05');
    assert.equal(formatPktYmdHm(new Date('2026-11-22T12:00:00.000Z')), '2026-11-22 17:00');
    assert.equal(formatPktYmdHm('not-a-date'), '');
  });

  await check('buildSalesPdf: %PDF- header, %%EOF footer, title, row numbers, formatPaisa totals row', () => {
    const pdf = buildSalesPdf(salesRows, '2026-11-22', '2026-11-24').toString('latin1');
    assert.ok(pdf.startsWith('%PDF-'));
    assert.ok(pdf.endsWith('%%EOF\n'));
    assert.ok(pdf.includes('/Type /Catalog'));
    assert.ok(pdf.includes('/MediaBox [0 0 595 842]'));
    assert.ok(pdf.includes('/Count 1'));
    assert.ok(pdf.includes('Sales report 2026-11-22 to 2026-11-24'));
    assert.ok(pdf.includes('ORD-2026-000001'));
    assert.ok(pdf.includes('ORD-2026-000003'));
    assert.ok(pdf.includes('TOTAL'));
    assert.ok(pdf.includes('Rs 6,635.56')); // 540000 + 123456 + 100
    assert.ok(pdf.includes('Rs 5,401.00')); // 540000 + 0 + 100
  });

  await check('buildSalesPdf: empty rows still yields a valid PDF with the empty-state line', () => {
    const pdf = buildSalesPdf([], '2026-11-24', '2026-11-24').toString('latin1');
    assert.ok(pdf.startsWith('%PDF-'));
    assert.ok(pdf.endsWith('%%EOF\n'));
    assert.ok(pdf.includes('No sales in this period'));
    assert.ok(pdf.includes('Rs 0.00'));
  });

  await check('buildSalesPdf: paginates long reports across pages with valid xref', () => {
    const many: SalesReportRow[] = Array.from({ length: 60 }, (_, i) => ({
      number: 'ORD-2026-' + String(100000 + i),
      source: 'pos',
      status: 'delivered',
      total_paisa: 1000,
      paid_paisa: 1000,
      created_at: '2026-11-24T09:30:00.000Z'
    }));
    const pdf = buildSalesPdf(many, '2026-11-24', '2026-11-24').toString('latin1');
    assert.ok(pdf.includes('/Count 2'));
    assert.ok(pdf.includes('/Size 8'));
    assert.ok(pdf.endsWith('%%EOF\n'));
    assert.ok(pdf.includes('Rs 600.00')); // 60 x 1000 paisa
  });

  // 11. Payment statements (E9: FR-RPT-003)
  const stmtRows: StatementRow[] = [
    {
      order_number: 'ORD-2026-000101',
      date: '2026-11-24 14:30',
      source: 'pos',
      payment_method: 'cash',
      gross_paisa: 540000,
      refunds_paisa: 40000,
      commission_paisa: 0,
      net_paisa: 500000
    },
    {
      order_number: 'ORD-2026-000102',
      date: '2026-11-24 15:05',
      source: 'storefront',
      payment_method: 'cod',
      gross_paisa: 123456,
      refunds_paisa: 0,
      commission_paisa: 12345,
      net_paisa: 111111
    }
  ];

  await check('statements service: gross/refund/commission/net per order, COD method, non-cancelled only, created_at asc', async () => {
    const repo = {
      countSalesOrders: async () => 0,
      // PERF-003: the statements/sales JSON paths consume the scalar projection.
      reportSummary: async () => ({
        orders: [
          {
            id: 'o-cancelled', tenantId: 't', number: 'ORD-1', source: 'pos', status: 'cancelled',
            totalPaisa: 999, paidPaisa: 999, codFlag: false, commissionPaisa: 0, paymentMethod: 'cash',
            createdAt: '2026-11-24T06:00:00.000Z'
          },
          {
            id: 'o-cod', tenantId: 't', number: 'ORD-2', source: 'storefront', status: 'delivered',
            totalPaisa: 200000, paidPaisa: 200000, codFlag: true, commissionPaisa: 0,
            createdAt: '2026-11-24T07:00:00.000Z'
          },
          {
            id: 'o-late', tenantId: 't', number: 'ORD-3', source: 'pos', status: 'confirmed',
            totalPaisa: 300000, paidPaisa: 300000, codFlag: false, commissionPaisa: 25000,
            paymentMethod: 'card', createdAt: '2026-11-24T05:00:00.000Z'
          }
        ],
        creditNotes: [
          { id: 'cn1', tenantId: 't', orderId: 'o-late', number: 'CN-1', invoiceNumber: 'INV-1',
            amountPaisa: 80000, refundMethod: 'cash', createdAt: '2026-11-24T08:00:00.000Z' },
          { id: 'cn2', tenantId: 't', orderId: 'o-late', number: 'CN-2', invoiceNumber: 'INV-1',
            amountPaisa: 40000, refundMethod: 'cash', createdAt: '2026-11-24T09:00:00.000Z' }
        ]
      })
    } as unknown as OrdersRepository;
    const service = new ReportsService(repo, {} as CatalogRepository);
    const rows = await service.statements('t');
    assert.equal(rows.length, 2, 'cancelled order excluded');
    assert.deepEqual(rows.map((r) => r.order_number), ['ORD-3', 'ORD-2'], 'sorted by created_at ascending');
    const late = rows[0];
    assert.equal(late.gross_paisa, 300000);
    assert.equal(late.refunds_paisa, 120000);
    assert.equal(late.commission_paisa, 25000);
    assert.equal(late.net_paisa, 155000); // max(0, 300000 - 120000 - 25000)
    assert.equal(late.date, '2026-11-24 10:00'); // 05:00Z + 5h PKT
    assert.equal(late.payment_method, 'card');
    assert.equal(rows[1].payment_method, 'cod', 'COD order without payment rows reports cod');
    assert.equal(rows[1].date, '2026-11-24 12:00');
    assert.equal(rows[1].net_paisa, 200000);
  });

  await check('buildStatementsCsv: exact eight-column header, RFC 4180 escaping, PKT date passthrough', () => {
    const csv = buildStatementsCsv([
      { ...stmtRows[0], source: 'marketplace, "prime"', payment_method: 'card' }
    ]);
    const lines = csv.trimEnd().split('\r\n');
    assert.equal(
      lines[0],
      'order_number,date,source,payment_method,gross_paisa,refunds_paisa,commission_paisa,net_paisa'
    );
    assert.ok(lines[1].includes('"marketplace, ""prime"""'), 'comma+quote field must be double-quoted with quotes doubled');
    assert.ok(lines[1].startsWith('ORD-2026-000101,2026-11-24 14:30,'));
    assert.ok(csv.endsWith('\r\n'));
  });

  // 11b. PERF-003/PERF-020: streaming CSV + export row cap + worker PDF.
  const collectStream = async (s: AsyncIterable<string>): Promise<string> => {
    let out = '';
    for await (const c of s) out += String(c);
    return out;
  };

  await check('csvLines: header line + per-row CRLF, RFC 4180 quoting, formula-guard prefix, byte-identical to buildCsv', async () => {
    const columns = [
      { key: 'a', label: 'a' },
      { key: 'b', label: 'b' }
    ];
    const rows = [
      { a: '=SUM(A1)', b: 'marketplace, "prime"' },
      { a: 'plain', b: 42 }
    ];
    const streamed = await collectStream(csvLines(columns, rows));
    assert.equal(streamed, buildCsv(columns, rows), 'streamed CSV is byte-identical to the batch writer');
    assert.ok(streamed.startsWith('a,b\r\n'));
    assert.ok(streamed.includes(`'=SUM(A1),"marketplace, ""prime"""`), 'formula guard + RFC 4180 quoting');
    assert.ok(streamed.endsWith('\r\n'));
  });

  await check('salesCsvLines: byte-identical to buildSalesCsv for the same rows (distinct timestamps)', async () => {
    const streamed = await collectStream(salesCsvLines((async function* () {
      yield* salesRows;
    })()));
    assert.equal(streamed, buildSalesCsv(salesRows));
  });

  await check('statementsCsvLines: byte-identical to buildStatementsCsv for the same rows', async () => {
    const streamed = await collectStream(statementsCsvLines((async function* () {
      yield* stmtRows;
    })()));
    assert.equal(streamed, buildStatementsCsv(stmtRows));
  });

  await check('exportRowCap: default 20000, env override, garbage falls back', () => {
    const prev = process.env.REPORT_MAX_EXPORT_ROWS;
    delete process.env.REPORT_MAX_EXPORT_ROWS;
    try {
      assert.equal(exportRowCap(), 20000);
      process.env.REPORT_MAX_EXPORT_ROWS = '5';
      assert.equal(exportRowCap(), 5);
      process.env.REPORT_MAX_EXPORT_ROWS = 'garbage';
      assert.equal(exportRowCap(), 20000);
      process.env.REPORT_MAX_EXPORT_ROWS = '0';
      assert.equal(exportRowCap(), 20000);
    } finally {
      if (prev === undefined) delete process.env.REPORT_MAX_EXPORT_ROWS;
      else process.env.REPORT_MAX_EXPORT_ROWS = prev;
    }
  });

  await check('assertExportUnderCap: passes at cap, throws ExportCapError over cap', () => {
    assert.doesNotThrow(() => assertExportUnderCap(5, 5));
    assert.doesNotThrow(() => assertExportUnderCap(4, 5));
    assert.throws(
      () => assertExportUnderCap(6, 5),
      (err: unknown) => err instanceof ExportCapError && err.count === 6 && err.limit === 5
    );
  });

  await check('kpis: SQL aggregates pass through with P4-M01 method netting, absent method skipped, floor at 0', async () => {
    const aggRepo = {
      salesAggregates: async () => ({
        salesPaisa: 200000,
        orders: 4,
        paymentMix: [
          { method: 'cash', amountPaisa: 100000 },
          { method: 'card', amountPaisa: 100000 }
        ],
        refundsPaisa: 60000,
        refundsByMethod: [
          { method: 'cash', amountPaisa: 10000 },
          { method: 'jazzcash', amountPaisa: 50000 }
        ]
      }),
      report: async () => ({ orders: [], creditNotes: [] })
    } as unknown as OrdersRepository;
    const catalog = {
      countLowStock: async () => 2,
      listLowStock: async () => [
        { sku: 'S1', stock: 1, threshold: 3, productName: 'P1' },
        { sku: 'S2', stock: 2, threshold: 3, productName: 'P2' }
      ]
    } as unknown as CatalogRepository;
    const service = new ReportsService(aggRepo, catalog);
    const k = (await service.kpis('t')) as {
      salesPaisa: number; netSalesPaisa: number; orders: number; avgOrderPaisa: number;
      refundsPaisa: number; lowStockCount: number; paymentMix: Record<string, number>;
    };
    assert.equal(k.salesPaisa, 200000);
    assert.equal(k.netSalesPaisa, 140000);
    assert.equal(k.orders, 4);
    assert.equal(k.avgOrderPaisa, 50000);
    assert.equal(k.refundsPaisa, 60000);
    assert.equal(k.lowStockCount, 2);
    assert.deepEqual(k.paymentMix, { cash: 90000, card: 100000 }, 'cash netted, absent jazzcash skipped');
  });

  await check('trend: zero-fills all safeDays buckets, drops out-of-window points, nets refunds once per PKT day with floor', async () => {
    const days = 3;
    const to = new Date();
    const safeKeys = [];
    for (let i = days - 1; i >= 0; i--) {
      safeKeys.push(toPktDateKey(new Date(to.getTime() - i * 24 * 3600 * 1000)));
    }
    const inDay = new Date(to.getTime() - 24 * 3600 * 1000);
    const inKey = toPktDateKey(inDay);
    const outKey = toPktDateKey(new Date(to.getTime() - 10 * 24 * 3600 * 1000));
    const aggRepo = {
      salesTrend: async () => [
        { date: inKey, salesPaisa: 5000, orders: 2, refundsPaisa: 2000 },
        { date: outKey, salesPaisa: 999999, orders: 1, refundsPaisa: 0 },
        { date: inKey, salesPaisa: 1000, orders: 1, refundsPaisa: 5000 } // nets to floor
      ],
      report: async () => ({ orders: [], creditNotes: [] })
    } as unknown as OrdersRepository;
    const service = new ReportsService(aggRepo, {} as CatalogRepository);
    const rows = (await service.trend('t', days)) as { date: string; salesPaisa: number; orders: number }[];
    assert.equal(rows.length, days, 'exactly safeDays buckets');
    assert.deepEqual(rows.map((r) => r.date), safeKeys);
    const today = rows[rows.length - 1];
    const target = rows.find((r) => r.date === inKey)!;
    assert.equal(target.salesPaisa, 0, '6000 - 7000 floors at 0');
    assert.equal(target.orders, 3);
    assert.equal(today.salesPaisa, 0);
    assert.equal(today.orders, 0);
  });

  // SYS-UX-004: bare YYYY-MM-DD order filters are expanded to Asia/Karachi
  // (UTC+5) day boundaries, not UTC midnight, so an Orders "today" filter
  // reconciles with the PKT Today KPIs.
  await check('SYS-UX-004: order date filters use PKT day boundaries (not UTC)', async () => {
    const repo = new InMemoryOrdersRepository();
    const T = '00000000-0000-4000-8000-00000000c2e4';
    const mk = async (id: string, iso: string) =>
      repo.addOrder({
        id, tenantId: T, number: 'ORD-' + id, source: 'pos', status: 'confirmed',
        customerSnapshot: {}, subtotalPaisa: 0, discountPaisa: 0, taxPaisa: 0, shippingPaisa: 0,
        totalPaisa: 1000, paidPaisa: 1000, codFlag: false, payments: [], items: [], timeline: [], createdAt: iso
      });
    // 2026-11-29T18:30Z = 29 Nov 23:30 PKT (previous PKT day)
    await mk('late-prev', '2026-11-29T18:30:00.000Z');
    // 2026-11-29T19:30Z = 30 Nov 00:30 PKT — must be INCLUDED under PKT but was
    // excluded by the old UTC-midnight window.
    await mk('early-pkt', '2026-11-29T19:30:00.000Z');
    // 2026-11-30T18:30Z = 30 Nov 23:30 PKT — inside the PKT day.
    await mk('late-pkt', '2026-11-30T18:30:00.000Z');
    // 2026-11-30T19:30Z = 1 Dec 00:30 PKT — next PKT day, must be EXCLUDED.
    await mk('next-day', '2026-11-30T19:30:00.000Z');
    const res = await repo.listOrders(T, { from: '2026-11-30', to: '2026-11-30' });
    assert.deepEqual(res.data.map((o) => o.id).sort(), ['early-pkt', 'late-pkt']);
  });

  await check('PERF-003 parity: in-memory salesAggregates/salesTrend equal the old JS algorithm over report()', async () => {
    const repo = new InMemoryOrdersRepository();
    const T = '00000000-0000-4000-8000-00000000c2e0';
    const base = Date.parse('2026-11-24T05:00:00Z');
    const iso = (t: number) => new Date(t).toISOString();
    await repo.addOrder({
      id: 'o1', tenantId: T, number: 'ORD-1', source: 'pos', status: 'delivered',
      customerSnapshot: {}, subtotalPaisa: 0, discountPaisa: 0, taxPaisa: 0, shippingPaisa: 0,
      totalPaisa: 100000, paidPaisa: 100000, codFlag: false,
      payments: [{ method: 'cash', amountPaisa: 100000 }], items: [], timeline: [], createdAt: iso(base)
    });
    await repo.addOrder({
      id: 'o2', tenantId: T, number: 'ORD-2', source: 'storefront', status: 'delivered',
      customerSnapshot: {}, subtotalPaisa: 0, discountPaisa: 0, taxPaisa: 0, shippingPaisa: 0,
      totalPaisa: 50000, paidPaisa: 50000, codFlag: true,
      payments: [{ method: 'card', amountPaisa: 50000 }], items: [], timeline: [], createdAt: iso(base + 3600_000)
    });
    await repo.addOrder({
      id: 'o3', tenantId: T, number: 'ORD-3', source: 'pos', status: 'cancelled',
      customerSnapshot: {}, subtotalPaisa: 0, discountPaisa: 0, taxPaisa: 0, shippingPaisa: 0,
      totalPaisa: 999, paidPaisa: 0, codFlag: false, payments: [], items: [], timeline: [], createdAt: iso(base + 7200_000)
    });
    await repo.addCreditNote({
      id: 'cn1', tenantId: T, orderId: 'o1', number: 'CN-1', invoiceNumber: 'INV-1',
      amountPaisa: 40000, refundMethod: 'original', createdAt: iso(base + 7200_000)
    });
    await repo.addCreditNote({
      id: 'cn2', tenantId: T, orderId: undefined, number: 'CN-2', invoiceNumber: 'INV-2',
      amountPaisa: 5000, refundMethod: 'cash', createdAt: iso(base + 7200_000)
    });
    const from = new Date(base - 1000);
    const to = new Date(base + 86_400_000);
    const agg = await repo.salesAggregates(T, from, to);
    // Old JS algorithm over report() for cross-check.
    const { orders, creditNotes } = await repo.report(T, from, to);
    const sales = orders.filter((o) => o.status !== 'cancelled');
    const oldSalesPaisa = sales.reduce((s, o) => s + o.totalPaisa, 0);
    const oldMix: Record<string, number> = {};
    for (const o of sales) for (const p of o.payments) oldMix[p.method] = (oldMix[p.method] ?? 0) + p.amountPaisa;
    for (const cn of creditNotes) {
      const targetOrder = cn.orderId ? sales.find((o) => o.id === cn.orderId) : undefined;
      const method = cn.refundMethod === 'cash' ? 'cash' : (targetOrder?.payments?.[0]?.method ?? 'cash');
      if (oldMix[method] !== undefined) oldMix[method] = Math.max(0, oldMix[method] - cn.amountPaisa);
    }
    const oldRefundsPaisa = creditNotes.reduce((s, c) => s + c.amountPaisa, 0);
    assert.equal(agg.salesPaisa, oldSalesPaisa);
    assert.equal(agg.orders, sales.length);
    assert.equal(agg.refundsPaisa, oldRefundsPaisa);
    // The repo returns gross mix + refundsByMethod; the service nets them.
    // Apply the service's netting here and compare against the old JS mix.
    const nettedMix: Record<string, number> = {};
    for (const m of agg.paymentMix) nettedMix[m.method] = m.amountPaisa;
    for (const r of agg.refundsByMethod) {
      if (nettedMix[r.method] !== undefined) nettedMix[r.method] = Math.max(0, nettedMix[r.method] - r.amountPaisa);
    }
    // refund:original on o1 (non-cancelled in-window sale) resolves to o1's first payment 'cash'.
    assert.equal(nettedMix['cash'] ?? 0, oldMix['cash'] ?? 0);
    assert.equal(nettedMix['card'] ?? 0, oldMix['card'] ?? 0);
    // salesTrend parity (the old JS bucketing over report()).
    const trend = await repo.salesTrend(T, from, to);
    const oldByDay = new Map<string, { salesPaisa: number; orders: number; refundsPaisa: number }>();
    for (const o of sales) {
      const key = new Date(new Date(o.createdAt).getTime() + 5 * 3600_000).toISOString().slice(0, 10);
      const b = oldByDay.get(key) ?? { salesPaisa: 0, orders: 0, refundsPaisa: 0 };
      b.salesPaisa += o.totalPaisa;
      b.orders += 1;
      oldByDay.set(key, b);
    }
    for (const cn of creditNotes) {
      const key = new Date(new Date(cn.createdAt).getTime() + 5 * 3600_000).toISOString().slice(0, 10);
      const b = oldByDay.get(key) ?? { salesPaisa: 0, orders: 0, refundsPaisa: 0 };
      b.refundsPaisa += cn.amountPaisa;
      oldByDay.set(key, b);
    }
    const oldTrend = Array.from(oldByDay.entries())
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    assert.deepEqual(trend, oldTrend);
  });

  await check('rpt-02/rpt-03: out-of-window refunds attribute to the source order method and periodize by issue date', async () => {
    const repo = new InMemoryOrdersRepository();
    const T = '00000000-0000-4000-8000-00000000c2e1';
    const base = Date.parse('2026-11-24T05:00:00Z');
    const iso = (t: number) => new Date(t).toISOString();
    // Source order created OUTSIDE the report window, paid by card.
    await repo.addOrder({
      id: 'o-old', tenantId: T, number: 'ORD-OLD', source: 'storefront', status: 'delivered',
      customerSnapshot: {}, subtotalPaisa: 0, discountPaisa: 0, taxPaisa: 0, shippingPaisa: 0,
      totalPaisa: 80000, paidPaisa: 80000, codFlag: false,
      payments: [{ method: 'card', amountPaisa: 80000 }], items: [], timeline: [],
      createdAt: iso(base - 30 * 86_400_000)
    });
    // refund:original issued INSIDE the window.
    await repo.addCreditNote({
      id: 'cn-old', tenantId: T, orderId: 'o-old', number: 'CN-OLD', invoiceNumber: 'INV-OLD',
      amountPaisa: 20000, refundMethod: 'original', createdAt: iso(base + 3600_000)
    });
    const from = new Date(base - 1000);
    const to = new Date(base + 86_400_000);
    const agg = await repo.salesAggregates(T, from, to);
    const refundMethods = Object.fromEntries(agg.refundsByMethod.map((r) => [r.method, r.amountPaisa]));
    assert.equal(refundMethods['card'], 20000, 'rpt-02: out-of-window refund attributes to the source order real method');
    assert.equal(refundMethods['cash'], undefined, 'rpt-02: no bogus cash fallback for an attributable refund');
    // Periodization: the sale's day (30d ago) must not appear in the trend;
    // the refund's issue day carries only the refund amount.
    const trend = await repo.salesTrend(T, from, to);
    const days = Object.fromEntries(trend.map((r) => [r.date, r]));
    assert.equal(days[iso(base - 30 * 86_400_000).slice(0, 10)], undefined, 'rpt-03: out-of-window sale absent from trend');
    const refundDay = new Date(base + 3600_000 + 5 * 3600_000).toISOString().slice(0, 10);
    assert.equal(days[refundDay].refundsPaisa, 20000, 'rpt-03: refund periodized by issue day');
    assert.equal(days[refundDay].salesPaisa, 0, 'rpt-03: refund-only day carries no sales');
  });

  await check('zReport: SQL aggregates pass through; gross cash captured BEFORE netting (no double refund subtraction)', async () => {
    let capturedStaff: string | undefined;
    const fakeOrders = {
      posAggregates: async (_t: string, _f: Date, _to: Date, staffId?: string) => {
        capturedStaff = staffId;
        return {
          salesPaisa: 100000,
          orders: 2,
          paymentMix: [{ method: 'cash', amountPaisa: 100000 }],
          refundsCount: 1,
          refundsPaisa: 40000,
          refundsByMethod: [{ method: 'cash', amountPaisa: 40000 }]
        };
      }
    } as unknown as OrdersRepository;
    const svc = new PosService(
      {} as CatalogRepository,
      fakeOrders,
      new NoopUnitOfWork() as unknown as UnitOfWork,
      {} as CatalogService,
      {} as OrdersService,
      {} as unknown as NotificationService,
      {} as CustomerRepository,
      {} as LoyaltyRepository,
      {} as unknown as WebhooksService,
      {} as PinService,
      {} as RefundAccountingService
    );
    const r = (await svc.zReport('t', undefined, undefined, 'staff-9')) as {
      staff_id: string | null;
      sales_count: number;
      sales_paisa: number;
      refunds_count: number;
      refunds_paisa: number;
      cash_collected_paisa: number;
      payment_mix: Record<string, number>;
    };
    assert.equal(capturedStaff, 'staff-9', 'staff filter passes through to the repo');
    assert.equal(r.staff_id, 'staff-9');
    assert.equal(r.sales_count, 2);
    assert.equal(r.sales_paisa, 100000);
    assert.equal(r.refunds_count, 1);
    assert.equal(r.refunds_paisa, 40000);
    // Old formula: max(0, grossCash 100000 - cashRefunds 40000) = 60000.
    assert.equal(r.cash_collected_paisa, 60000);
    assert.equal(r.payment_mix['cash'], 60000, 'mix is netted once');
  });

  await check('SYS4-API-001: zReport expands bare YYYY-MM-DD through getPktDayRange (PKT-anchored)', async () => {
    const captured: { from: Date; to: Date }[] = [];
    const fakeOrders = {
      posAggregates: async (_t: string, from: Date, to: Date) => {
        captured.push({ from, to });
        return { salesPaisa: 0, orders: 0, paymentMix: [], refundsCount: 0, refundsPaisa: 0, refundsByMethod: [] };
      }
    } as unknown as OrdersRepository;
    const svc = new PosService(
      {} as CatalogRepository,
      fakeOrders,
      new NoopUnitOfWork() as unknown as UnitOfWork,
      {} as CatalogService,
      {} as OrdersService,
      {} as unknown as NotificationService,
      {} as CustomerRepository,
      {} as LoyaltyRepository,
      {} as unknown as WebhooksService,
      {} as PinService,
      {} as RefundAccountingService
    );
    await svc.zReport('t', '2026-12-01', '2026-12-02');
    assert.equal(captured.length, 1, 'one aggregate window requested');
    assert.equal(
      captured[0].from.getTime(),
      getPktDayRange('2026-12-01', '2026-12-01').fromDate.getTime(),
      'from anchors to the PKT day start, not UTC midnight'
    );
    assert.equal(
      captured[0].to.getTime(),
      getPktDayRange('2026-12-02', '2026-12-02').toDate.getTime(),
      'to anchors to the PKT day end'
    );
    // inverted range is rejected like the other report surfaces.
    await assert.rejects(
      () => svc.zReport('t', '2026-12-02', '2026-12-01'),
      (err: unknown) =>
        err instanceof HttpException && (err.getResponse() as { code?: string }).code === 'INVALID_DATE_RANGE'
    );
  });

  await check('codReport: refunds derived from collected - paid, statuses, sorting, SQL totals passthrough', async () => {
    const codRepo = {
      countSalesOrders: async () => 0,
      codRows: async () => ({
        rows: [
          { number: 'ORD-B', source: 'pos', createdAt: '2026-11-24T08:00:00.000Z', totalPaisa: 200000, paidPaisa: 180000, collectedPaisa: 180000 },
          { number: 'ORD-A', source: 'storefront', createdAt: '2026-11-24T07:00:00.000Z', totalPaisa: 100000, paidPaisa: 50000, collectedPaisa: 100000 }
        ],
        totals: { orders: 2, totalPaisa: 300000, collectedPaisa: 280000, refundsPaisa: 50000, outstandingPaisa: 20000 }
      })
    } as unknown as OrdersRepository;
    const service = new ReportsService(codRepo, {} as CatalogRepository);
    const r = await service.codReport('t');
    assert.equal(r.data.length, 2);
    assert.deepEqual(r.data.map((d) => d.order_number), ['ORD-A', 'ORD-B'], 'sorted by date ascending');
    const a = r.data[0];
    assert.equal(a.collected_paisa, 100000);
    assert.equal(a.refunds_paisa, 50000, 'collected 100000 - paid 50000');
    // SYS4-XSYS-004: net collected = 50000 < total 100000 — the refunded
    // order is OUTSTANDING again, not 'Collected' with the refund ignored.
    assert.equal(a.outstanding_paisa, 50000);
    assert.equal(a.status, 'outstanding');
    const b = r.data[1];
    assert.equal(b.refunds_paisa, 0);
    assert.equal(b.outstanding_paisa, 20000);
    assert.equal(b.status, 'outstanding');
    assert.deepEqual(r.totals, {
      orders: 2,
      total_paisa: 300000,
      collected_paisa: 280000,
      refunds_paisa: 50000,
      outstanding_paisa: 20000
    });
  });

  await check('salesExport throws 400 REPORT_TOO_LARGE when countSalesOrders exceeds the cap', async () => {
    const prev = process.env.REPORT_MAX_EXPORT_ROWS;
    process.env.REPORT_MAX_EXPORT_ROWS = '5';
    try {
      const repo = {
        countSalesOrders: async () => 6,
        report: async () => ({ orders: [], creditNotes: [] })
      } as unknown as OrdersRepository;
      const service = new ReportsService(repo, {} as CatalogRepository);
      await assert.rejects(
        () => service.salesExport('t', '2026-11-01', '2026-11-02'),
        (err: unknown) =>
          err instanceof HttpException &&
          err.getStatus() === 400 &&
          (err.getResponse() as { code?: string }).code === 'REPORT_TOO_LARGE'
      );
    } finally {
      if (prev === undefined) delete process.env.REPORT_MAX_EXPORT_ROWS;
      else process.env.REPORT_MAX_EXPORT_ROWS = prev;
    }
  });

  await check('PERF-002: codReport JSON is row-capped like codCsvStream (REPORT_TOO_LARGE)', async () => {
    const prev = process.env.REPORT_MAX_EXPORT_ROWS;
    process.env.REPORT_MAX_EXPORT_ROWS = '2';
    const tooLarge = (err: unknown) =>
      err instanceof HttpException &&
      err.getStatus() === 400 &&
      (err.getResponse() as { code?: string }).code === 'REPORT_TOO_LARGE';
    try {
      const rows = Array.from({ length: 3 }, (_, i) => ({
        number: 'ORD-' + i,
        source: 'pos',
        createdAt: '2026-11-24T0' + i + ':00:00.000Z',
        totalPaisa: 1000,
        paidPaisa: 1000,
        collectedPaisa: 1000
      }));
      const totals = { orders: 3, totalPaisa: 3000, collectedPaisa: 3000, refundsPaisa: 0, outstandingPaisa: 0 };
      const overRepo = {
        countSalesOrders: async () => 3,
        codRows: async () => ({ rows, totals })
      } as unknown as OrdersRepository;
      const over = new ReportsService(overRepo, {} as CatalogRepository);
      await assert.rejects(() => over.codReport('t'), tooLarge, 'JSON COD path is now capped');
      await assert.rejects(() => over.codCsvStream('t'), tooLarge, 'CSV COD path stays capped');
      // Under the cap the JSON path returns every row.
      const underRepo = {
        countSalesOrders: async () => 0,
        codRows: async () => ({ rows, totals })
      } as unknown as OrdersRepository;
      const json = await new ReportsService(underRepo, {} as CatalogRepository).codReport('t');
      assert.equal(json.data.length, 3, 'rows returned when under the cap');
    } finally {
      if (prev === undefined) delete process.env.REPORT_MAX_EXPORT_ROWS;
      else process.env.REPORT_MAX_EXPORT_ROWS = prev;
    }
  });

  await check('codCsvStream: 8-column rows (incl. refunds) + verbatim TOTALS footer line', async () => {
    const repo = {
      countSalesOrders: async () => 0,
      codRows: async () => ({
        rows: [
          { number: 'ORD-C', source: 'pos', createdAt: '2026-11-24T08:00:00.000Z', totalPaisa: 123, paidPaisa: 123, collectedPaisa: 123 }
        ],
        totals: { orders: 1, totalPaisa: 123, collectedPaisa: 45, refundsPaisa: 0, outstandingPaisa: 6 }
      })
    } as unknown as OrdersRepository;
    const service = new ReportsService(repo, {} as CatalogRepository);
    const body = await collectStream((await service.codCsvStream('t')).lines);
    const lines = body.trimEnd().split('\r\n');
    assert.equal(lines[0], 'order_number,source,date,total_paisa,collected_paisa,refunds_paisa,outstanding_paisa,status');
    assert.equal(lines[1], 'ORD-C,pos,2026-11-24 13:00,123,123,0,0,collected');
    assert.equal(lines[2], 'TOTALS,,,123,45,0,6,');
  });

  await check('buildSalesPdfOffloaded returns byte-identical PDF to buildSalesPdf (worker thread)', async () => {
    const direct = buildSalesPdf(salesRows, '2026-11-22', '2026-11-24');
    const offloaded = await buildSalesPdfOffloaded(salesRows, '2026-11-22', '2026-11-24');
    assert.ok(Buffer.isBuffer(offloaded), 'worker result is a Buffer');
    assert.equal(offloaded.toString('latin1'), direct.toString('latin1'));
  });

  await check('buildStatementsPdfOffloaded returns byte-identical PDF to buildStatementsPdf (worker thread)', async () => {
    const direct = buildStatementsPdf(stmtRows, '2026-11-24', '2026-11-24');
    const offloaded = await buildStatementsPdfOffloaded(stmtRows, '2026-11-24', '2026-11-24');
    assert.ok(Buffer.isBuffer(offloaded), 'worker result is a Buffer');
    assert.equal(offloaded.toString('latin1'), direct.toString('latin1'));
  });

  await check('catalog day-2 (APIDB-018): in-memory add-variant auto-barcode + append-only ledger', async () => {
    const repo = new InMemoryCatalogRepository();
    const tenant = '00000000-0000-4000-8000-00000000c2d2';
    const seeded = await repo.listProducts(tenant, {});
    const product = seeded.data[0];
    const before = product.variants.length;
    const sku = 'UNIT-ADD-' + Date.now();
    const added = await repo.createVariant(tenant, product.id, { sku, size: 'L', pricePaisa: 100, stock: 3 });
    assert.ok(added, 'variant created');
    assert.equal(added!.barcode, sku, 'barcode auto-assigns to SKU');
    assert.equal((await repo.findProduct(tenant, product.id))!.variants.length, before + 1, 'product gains the variant');
    assert.equal(
      await repo.createVariant(tenant, '11111111-2222-4333-8444-555555555555', { sku: 'GHOST', pricePaisa: 1 }),
      undefined,
      'unknown product returns undefined'
    );
    await repo.adjustStock(tenant, added!.id, 5, 'received', 'unit', 'staff-1');
    const ledger = await repo.listStockMovements(tenant, { variant: added!.id, page: 1, pageSize: 10 });
    assert.equal(ledger.total, 1);
    assert.equal(ledger.data[0].delta, 5);
    assert.equal(ledger.data[0].reason, 'received');
    assert.equal(ledger.data[0].sku, sku);
    assert.equal(ledger.data[0].productName, product.name);
    const future = await repo.listStockMovements(tenant, { variant: added!.id, from: '2030-01-01T00:00:00Z' });
    assert.equal(future.total, 0, 'from-in-future excludes the movement');
    const ghost = await repo.listStockMovements(tenant, { variant: '11111111-2222-4333-8444-555555555555' });
    assert.equal(ghost.total, 0, 'unknown variant filter returns empty');
  });

  // PERF-004 (4.4): set-based checkout lookups and batch stock adjustments.
  await check('PERF-004: findVariantsForCheckout returns stock/price/status and omits unknown ids', async () => {
    const repo = new InMemoryCatalogRepository();
    const tenant = '00000000-0000-4000-8000-00000000c2d3';
    const seeded = await repo.listProducts(tenant, {});
    const v = seeded.data[0].variants[0];
    const map = await repo.findVariantsForCheckout(tenant, [v.id, '11111111-2222-4333-8444-555555555555']);
    assert.equal(map.size, 1, 'unknown id omitted');
    const got = map.get(v.id);
    assert.ok(got, 'known id present');
    assert.equal(got!.variant.stock, v.stock);
    assert.equal(got!.variant.pricePaisa, v.pricePaisa);
    assert.equal(got!.product.status, 'active');
    assert.equal(got!.product.name, seeded.data[0].name);
  });

  await check('PERF-004: adjustStocks applies all deltas with one movement per delta and fails atomically', async () => {
    const repo = new InMemoryCatalogRepository();
    const tenant = '00000000-0000-4000-8000-00000000c2d4';
    const seeded = await repo.listProducts(tenant, {});
    const a = seeded.data[0].variants[0];
    const b = seeded.data[1].variants[0];
    const stockA = a.stock;
    const stockB = b.stock;
    await repo.adjustStocks(
      tenant,
      [
        { variantId: a.id, delta: -2, reason: 'sale', note: 'unit', refType: 'order', refId: '11111111-2222-4333-8444-555555555555' },
        { variantId: b.id, delta: 3, reason: 'received' },
        { variantId: a.id, delta: -1, reason: 'sale', note: 'unit second', refType: 'order', refId: '11111111-2222-4333-8444-555555555555' } // duplicate variantId: merged to -3 for stock
      ],
      'staff-1'
    );
    const after = await repo.listProducts(tenant, {});
    const aAfter = after.data.find((p) => p.id === seeded.data[0].id)!.variants.find((v) => v.id === a.id)!;
    const bAfter = after.data.find((p) => p.id === seeded.data[1].id)!.variants.find((v) => v.id === b.id)!;
    assert.equal(aAfter.stock, stockA - 3, 'duplicate deltas merged by sum');
    assert.equal(bAfter.stock, stockB + 3);
    const ledger = await repo.listStockMovements(tenant, { page: 1, pageSize: 10 });
    assert.equal(ledger.total, 3, 'one movement per original delta');
    const deltas = ledger.data.map((m) => m.delta).sort((x, y) => x - y);
    assert.deepEqual(deltas, [-2, -1, 3]);
    // DB-009 (6.31): refs are recorded per movement row.
    const refd = ledger.data.filter((m) => m.refType === 'order');
    assert.equal(refd.length, 2, 'order movements carry refType order');
    assert.ok(refd.every((m) => m.refId === '11111111-2222-4333-8444-555555555555'), 'order movements carry the order refId');
    const unreferenced = ledger.data.find((m) => m.delta === 3);
    assert.equal(unreferenced!.refType, null, 'ref-less delta stays null');
  });

  await check('PERF-004: adjustStocks throws STOCK_INSUFFICIENT leaving ALL stocks untouched (atomic pre-check)', async () => {
    const repo = new InMemoryCatalogRepository();
    const tenant = '00000000-0000-4000-8000-00000000c2d5';
    const seeded = await repo.listProducts(tenant, {});
    const a = seeded.data[0].variants[0];
    const b = seeded.data[1].variants[0];
    await assert.rejects(
      () =>
        repo.adjustStocks(
          tenant,
          [
            { variantId: a.id, delta: -2, reason: 'sale' },
            { variantId: b.id, delta: -(b.stock + 100), reason: 'sale' }
          ],
          'staff-1'
        ),
      /STOCK_INSUFFICIENT/
    );
    const after = await repo.listProducts(tenant, {});
    assert.equal(after.data.find((p) => p.id === seeded.data[0].id)!.variants.find((v) => v.id === a.id)!.stock, a.stock, 'first delta rolled back');
    assert.equal(after.data.find((p) => p.id === seeded.data[1].id)!.variants.find((v) => v.id === b.id)!.stock, b.stock);
    const ledger = await repo.listStockMovements(tenant, { page: 1, pageSize: 10 });
    assert.equal(ledger.total, 0, 'no movements on failure');
  });

  await check('PERF-004: adjustStock return still carries correct stock after RETURNING change', async () => {
    const repo = new InMemoryCatalogRepository();
    const tenant = '00000000-0000-4000-8000-00000000c2d6';
    const seeded = await repo.listProducts(tenant, {});
    const v = seeded.data[0].variants[0];
    const before = v.stock;
    const updated = await repo.adjustStock(tenant, v.id, -1, 'sale', 'unit', 'staff-1');
    assert.equal(updated.stock, before - 1);
    assert.equal(updated.sku, v.sku);
  });

  await check('DB-007: adjustStock allowNegative override reaches negative stock and records staffId + note marker', async () => {
    const repo = new InMemoryCatalogRepository();
    const tenant = '00000000-0000-4000-8000-00000000c2d7';
    const seeded = await repo.listProducts(tenant, {});
    const v = seeded.data[0].variants[0];
    // Without the override, driving below zero throws and leaves stock untouched.
    await assert.rejects(
      () => repo.adjustStock(tenant, v.id, -(v.stock + 5), 'sale', 'unit', 'staff-1'),
      /STOCK_INSUFFICIENT/
    );
    // With the override, the stock goes negative and the ledger row carries
    // the staff id + the controller's override note marker.
    const updated = await repo.adjustStock(
      tenant,
      v.id,
      -(v.stock + 5),
      'adjustment',
      'clearance [negative-stock override]',
      'staff-1',
      true
    );
    assert.equal(updated.stock, -5);
    const ledger = await repo.listStockMovements(tenant, { page: 1, pageSize: 20 });
    const row = ledger.data.find((m) => m.note === 'clearance [negative-stock override]');
    assert.ok(row, 'override movement row carries the note marker');
    assert.equal(row!.staffId, 'staff-1', 'override movement row records the acting staff id');
  });

  await check('buildStatementsPdf: %PDF- header, %%EOF footer, title, headers, formatPaisa totals row', () => {
    const pdf = buildStatementsPdf(stmtRows, '2026-11-24', '2026-11-24').toString('latin1');
    assert.ok(pdf.startsWith('%PDF-'));
    assert.ok(pdf.endsWith('%%EOF\n'));
    assert.ok(pdf.includes('/Type /Catalog'));
    assert.ok(pdf.includes('/MediaBox [0 0 595 842]'));
    assert.ok(pdf.includes('Payment statement 2026-11-24 to 2026-11-24'));
    assert.ok(pdf.includes('ORDER_NUMBER'));
    assert.ok(pdf.includes('NET_PAISA'));
    assert.ok(pdf.includes('ORD-2026-000101'));
    assert.ok(pdf.includes('TOTAL'));
    assert.ok(pdf.includes('Rs 6,634.56')); // gross 540000 + 123456
    assert.ok(pdf.includes('Rs 400.00')); // refunds 40000 + 0
    assert.ok(pdf.includes('Rs 123.45')); // commission 0 + 12345
    assert.ok(pdf.includes('Rs 6,111.11')); // net 500000 + 111111
  });

  await check('buildStatementsPdf: empty rows still yields a valid PDF with the empty-state line', () => {
    const pdf = buildStatementsPdf([], '2026-11-24', '2026-11-24').toString('latin1');
    assert.ok(pdf.startsWith('%PDF-'));
    assert.ok(pdf.endsWith('%%EOF\n'));
    assert.ok(pdf.includes('No payments in this period'));
    assert.ok(pdf.includes('Rs 0.00'));
  });

  // E14: platform settings masking + key regex
  await check('maskSecretValue: empty → (empty), ≤4 chars → ••••, long → •••• + last4', () => {
    assert.equal(maskSecretValue(''), '(empty)');
    assert.equal(maskSecretValue('a'), '••••');
    assert.equal(maskSecretValue('ab'), '••••');
    assert.equal(maskSecretValue('abcd'), '••••');
    assert.equal(maskSecretValue('secret-value'), '••••alue');
    assert.equal(maskSecretValue('https://sms.example.com/key-4242'), '••••4242');
  });

  await check('PLATFORM_SETTING_KEY_RE / isValidSettingKey accept a-z0-9._- and reject spaces, empties, overlong', () => {
    assert.equal(isValidSettingKey('sms.gateway_url'), true);
    assert.equal(isValidSettingKey('a'), true);
    assert.equal(isValidSettingKey('a'.repeat(64)), true);
    assert.equal(isValidSettingKey('Bad Key!'), false);
    assert.equal(isValidSettingKey(''), false);
    assert.equal(isValidSettingKey('UPPER'), false);
    assert.equal(isValidSettingKey('a'.repeat(65)), false);
    assert.equal(PLATFORM_SETTING_KEY_RE.test('sms.gateway_url'), true);
    assert.equal(PLATFORM_SETTING_KEY_RE.test('sms gateway url'), false);
  });

  // adm-19 (6.48): typed platform settings — whitelist, secret rejection, bounds.
  await check('adm-19 validatePlatformSetting: unknown / secret / reserved keys rejected with stable codes', () => {
    assert.equal(validatePlatformSetting('nope.key', 'x').code, 'SETTING_UNKNOWN');
    assert.equal(validatePlatformSetting('shop.api_key', 'x').code, 'SETTING_IS_SECRET');
    assert.equal(validatePlatformSetting('sms.gateway_token', 'x').code, 'SETTING_IS_SECRET');
    assert.equal(validatePlatformSetting('gateway.password', 'x').code, 'SETTING_IS_SECRET');
    assert.equal(validatePlatformSetting('gateway.mode', 'live').code, 'SETTING_RESERVED');
    assert.equal(validatePlatformSetting('pos.pin_threshold_paisa', '100').code, 'SETTING_RESERVED');
    assert.equal(validatePlatformSetting('announcement.text', 'hi').code, 'SETTING_RESERVED');
    assert.equal(validatePlatformSetting('sms.gateway_url', 'https://sms.example.com/key-4242').code, 'SETTING_RESERVED');
    assert.equal(validatePlatformSetting('Bad Key!', 'x').code, 'SETTING_INVALID_VALUE');
    // Only wired keys are writable.
    assert.equal(PLATFORM_SETTINGS_SCHEMA['shop.auto_approve'].reserved, undefined);
    assert.equal(PLATFORM_SETTINGS_SCHEMA['audit.retention_days'].reserved, undefined);
    assert.equal(PLATFORM_SETTINGS_SCHEMA['sms.gateway_url'].reserved, true);
  });

  await check('adm-19 validatePlatformSetting: boolean/integer/string validation + normalization', () => {
    assert.deepEqual(validatePlatformSetting('shop.auto_approve', 'TRUE'), { ok: true, value: 'true' });
    assert.equal(validatePlatformSetting('shop.auto_approve', 'yes').ok, false);
    assert.equal(validatePlatformSetting('audit.retention_days', '29').ok, false);
    assert.equal(validatePlatformSetting('audit.retention_days', '3651').ok, false);
    assert.equal(validatePlatformSetting('audit.retention_days', '1.5').ok, false);
    assert.deepEqual(validatePlatformSetting('audit.retention_days', ' 365 '), { ok: true, value: '365' });
    // The value-level helper covers the branches the live schema cannot reach
    // today (no writable enum/string keys) so future writable keys keep the
    // rules tested: enum membership, string pattern, oversize and clearing.
    assert.deepEqual(
      validatePlatformSettingValue('mode', { type: 'enum', enum: ['sandbox', 'live'], default: 'sandbox', secret: false, doc: 'test' }, 'live'),
      { ok: true, value: 'live' }
    );
    assert.equal(
      validatePlatformSettingValue('mode', { type: 'enum', enum: ['sandbox', 'live'], default: 'sandbox', secret: false, doc: 'test' }, 'test').code,
      'SETTING_INVALID_VALUE'
    );
    assert.equal(
      validatePlatformSettingValue('url', { type: 'string', pattern: /^https?:\/\/\S+$/, default: '', secret: false, doc: 'test' }, 'ftp://x').code,
      'SETTING_INVALID_VALUE'
    );
    assert.deepEqual(
      validatePlatformSettingValue('url', { type: 'string', pattern: /^https?:\/\/\S+$/, default: '', secret: false, doc: 'test' }, 'https://x').ok,
      true
    );
    assert.equal(validatePlatformSettingValue('long', { type: 'string', default: '', secret: false, doc: 'test' }, 'x'.repeat(513)).code, 'SETTING_INVALID_VALUE');
    assert.deepEqual(validatePlatformSettingValue('any', { type: 'string', default: '', secret: false, doc: 'test' }, ''), { ok: true, value: '' });
    // Empty clears back to the schema default (the console's Reset action).
    assert.deepEqual(validatePlatformSetting('audit.retention_days', ''), { ok: true, value: '' });
  });

  await check('adm-19 resolvePlatformSettingValue: stored non-empty wins, else schema default', () => {
    assert.equal(resolvePlatformSettingValue('audit.retention_days', null), '730');
    assert.equal(resolvePlatformSettingValue('audit.retention_days', ''), '730');
    assert.equal(resolvePlatformSettingValue('audit.retention_days', '365'), '365');
    assert.equal(resolvePlatformSettingValue('shop.auto_approve', undefined), 'false');
    assert.equal(resolvePlatformSettingValue('unknown.key', 'x'), 'x');
  });

  // adm-15 (6.46): in-memory audit filters + keyset pagination (mirrors SQL).
  await check('adm-15 AuditService.listPage (memory): filters, total, keyset cursor, hasMore', async () => {
    const svc = new AuditService();
    const actorA = '00000000-0000-4000-8000-000000000002';
    const tenantX = '00000000-0000-4000-8000-0000000000c1';
    for (let i = 0; i < 5; i += 1) {
      svc.record({
        actor: i % 2 === 0 ? actorA : 'admin-1',
        tenantId: i < 3 ? tenantX : null,
        action: i % 2 === 0 ? 'shop.suspend' : 'shop.approve',
        resource: 'shop/' + i
      });
    }
    const page1 = await svc.listPage({ action: 'shop.approve' }, 1);
    assert.equal(page1.total, 2, 'total counts the filtered range');
    assert.equal(page1.hasMore, true);
    assert.equal(page1.rows.length, 1);
    assert.equal(page1.rows[0].action, 'shop.approve');
    const page2 = await svc.listPage({ action: 'shop.approve' }, 1, page1.nextCursor ?? undefined);
    assert.equal(page2.rows.length, 1);
    assert.equal(page2.hasMore, false);
    assert.notEqual(page2.rows[0].resource, page1.rows[0].resource, 'cursor advances');
    // actor + tenant filters mirror the SQL predicates.
    assert.equal((await svc.listPage({ actor: actorA }, 10)).total, 3);
    assert.equal((await svc.listPage({ tenantId: tenantX }, 10)).total, 3);
    assert.equal((await svc.count({ action: 'shop.suspend' })), 3);
    // from/to bounds: everything since a minute ago; nothing before it.
    assert.equal((await svc.listPage({ from: new Date(Date.now() - 60_000).toISOString() }, 10)).total, 5);
    assert.equal((await svc.listPage({ to: new Date(Date.now() - 60_000).toISOString() }, 10)).total, 0);
  });

  // adm-09 (6.50): in-memory shops filter/sort/paginate parity with SQL.
  await check('adm-09 AdminService.listShops (memory): newest-first keyset pagination + filters', async () => {
    const stub = {} as never;
    const shopSvc = new AdminShopService(undefined, stub, stub, stub);
    const svc = new AdminService(stub, stub, stub, shopSvc, stub, stub, stub, undefined);
    shopSvc.fallbackShops.push(
      {
        id: '00000000-0000-4000-8000-0000000000a1', tenantId: '00000000-0000-4000-8000-0000000000a1',
        slug: 'pending-one', name: 'Pending One', city: 'Lahore', status: 'pending',
        suspendedReason: null, createdAt: '2026-11-02T00:00:00.000Z'
      },
      {
        id: '00000000-0000-4000-8000-0000000000a3', tenantId: '00000000-0000-4000-8000-0000000000a3',
        slug: 'pending-three', name: 'Pending Three', city: 'Karachi', status: 'pending',
        suspendedReason: null, createdAt: '2026-11-03T00:00:00.000Z'
      }
    );
    const page1 = await svc.listShops({ limit: 1 });
    assert.equal(page1.meta.total, 3, 'demo shop + two pushed shops');
    assert.equal(page1.data.length, 1);
    assert.equal(page1.meta.has_more, true);
    assert.ok(page1.meta.next_cursor, 'cursor returned while more rows remain');
    const page2 = await svc.listShops({ limit: 10, cursor: page1.meta.next_cursor ?? undefined });
    assert.equal(page2.meta.has_more, false);
    assert.equal(page2.data.length, 2);
    assert.equal(new Set([...page1.data, ...page2.data].map((s) => s.id)).size, 3, 'no duplicate/omitted rows');
    // status + q + plan filters.
    const pending = await svc.listShops({ status: 'pending' });
    assert.equal(pending.meta.total, 2);
    assert.ok(pending.data.every((s) => s.status === 'pending'));
    assert.equal((await svc.listShops({ q: 'demo' })).meta.total, 1);
    assert.equal((await svc.listShops({ q: 'karachi' })).meta.total, 1);
    assert.equal((await svc.listShops({ plan: 'None' })).meta.total, 3);
    assert.equal((await svc.listShops({ plan: 'Pro' })).meta.total, 0);
    // Invalid cursors are a 400, never a silent full page.
    await assert.rejects(
      () => svc.listShops({ cursor: 'not-a-cursor' }),
      (err: unknown) => (err as HttpException).getStatus?.() === 400
    );
    // Fallback KPIs match the in-memory rows.
    const kpis = await svc.getPlatformKpis();
    assert.equal(kpis.total_shops, 3);
    assert.equal(kpis.pending_shops, 2);
  });

  // E3: shop onboarding checklist step rules
  await check('buildOnboardingSummary: empty shop → all four steps false, stable order, complete false', () => {
    const s = buildOnboardingSummary({ activeZoneCount: 0, productCount: 0 });
    assert.equal(s.complete, false);
    assert.deepEqual(
      s.steps.map((x) => x.key),
      ['profile', 'tax', 'zones', 'catalog']
    );
    assert.ok(s.steps.every((x) => x.done === false));
  });

  await check('buildOnboardingSummary: profile requires trimmed non-empty city AND phone strings', () => {
    const profile = (input: Record<string, unknown>) =>
      buildOnboardingSummary({ activeZoneCount: 0, productCount: 0, ...input }).steps[0].done;
    assert.equal(profile({ city: 'Lahore', phone: '   ' }), false, 'whitespace-only phone');
    assert.equal(profile({ city: ' ', phone: '03001234567' }), false, 'whitespace-only city');
    assert.equal(profile({ city: ' Lahore ', phone: ' 03001234567 ' }), true, 'trimmed values count');
    assert.equal(profile({ city: 42, phone: '03001234567' }), false, 'non-string city never counts');
    assert.equal(profile({ city: 'Lahore' }), false, 'missing phone');
  });

  await check('buildOnboardingSummary: tax/zones/catalog thresholds + complete only when all done', () => {
    const s = (input: Record<string, unknown>) => buildOnboardingSummary({ activeZoneCount: 0, productCount: 0, ...input });
    assert.equal(s({ taxClasses: [] }).steps[1].done, false, 'empty array');
    assert.equal(s({ taxClasses: 'std' }).steps[1].done, false, 'non-array never counts');
    assert.equal(s({ taxClasses: [{ code: 'std', rate_bps: 1700 }] }).steps[1].done, true, 'one entry counts');
    assert.equal(s({ activeZoneCount: 0 }).steps[2].done, false, 'zero zones');
    assert.equal(s({ activeZoneCount: 1 }).steps[2].done, true, 'one active zone counts');
    assert.equal(s({ productCount: 0 }).steps[3].done, false, 'zero products');
    assert.equal(s({ productCount: 1 }).steps[3].done, true, 'one product of any status counts');
    const all = buildOnboardingSummary({
      city: 'Lahore',
      phone: '03001234567',
      taxClasses: [{ code: 'std', rate_bps: 1700 }],
      activeZoneCount: 1,
      productCount: 1
    });
    assert.equal(all.complete, true);
  });

  // 11b. APIDB-005: TOTP lookups fail closed on DB error outside development.
  await check('getTotpSecret retries once on a fresh connection and succeeds', async () => {
    let calls = 0;
    const stub = {
      isInitialized: true,
      query: async () => {
        calls += 1;
        if (calls === 1) throw new Error('connection reset by peer');
        return [{ totp_secret: 'JBSWY3DPEHPK3PXP' }];
      }
    };
    const auth = new AuthService(stub as unknown as DataSource);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      assert.equal(await auth.getTotpSecret('03001234567'), 'JBSWY3DPEHPK3PXP');
      assert.equal(calls, 2, 'exactly one retry');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await check('getTotpSecret throws 503 TOTP_UNAVAILABLE when both attempts fail in production', async () => {
    const stub = {
      isInitialized: true,
      query: async () => {
        throw new Error('statement timeout');
      }
    };
    const auth = new AuthService(stub as unknown as DataSource);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await assert.rejects(
        () => auth.getTotpSecret('03001234567'),
        (err: unknown) => {
          if (!(err instanceof HttpException)) return false;
          const res = err.getResponse() as { code?: string };
          return err.getStatus() === 503 && res.code === 'TOTP_UNAVAILABLE';
        }
      );
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await check('getTotpSecret keeps the in-memory fallback in development (missing users table)', async () => {
    const stub = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('totp_secret FROM users')) throw new Error('relation "users" does not exist');
        return [];
      }
    };
    const auth = new AuthService(stub as unknown as DataSource);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      await auth.setTotpSecret('03001234567', 'SEEDSECRET');
      await auth.confirmTotpSecret('03001234567');
      assert.equal(await auth.getTotpSecret('03001234567'), 'SEEDSECRET');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await check('getTotpSecret returns null with no DB configured, even in production', async () => {
    const auth = new AuthService();
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      assert.equal(await auth.getTotpSecret('03001234567'), null);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await check('getPendingOrActiveTotpSecret throws 503 when both attempts fail in production', async () => {
    const stub = {
      isInitialized: true,
      query: async () => {
        throw new Error('pool exhausted');
      }
    };
    const auth = new AuthService(stub as unknown as DataSource);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await assert.rejects(
        () => auth.getPendingOrActiveTotpSecret('03001234567'),
        (err: unknown) => err instanceof HttpException && err.getStatus() === 503
      );
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await check('AUD-C4-007: a present users row with NULL TOTP columns wins over the stale in-memory cache', async () => {
    let mode: 'seed' | 'reset' = 'seed';
    const stub = {
      isInitialized: true,
      query: async (sql: string) => {
        if (mode === 'seed') {
          if (sql.includes('SELECT id::text AS id')) return [{ id: 'u1' }];
          return [];
        }
        // Post-reset state: the row EXISTS but every TOTP column is NULL.
        if (sql.includes('totp_secret AS active')) return [{ active: null, pending: null }];
        if (sql.includes('COALESCE(pending_totp_secret, totp_secret) AS secret')) return [{ secret: null }];
        if (sql.includes('totp_secret FROM users')) return [{ totp_secret: null }];
        return [];
      }
    };
    const auth = new AuthService(stub as unknown as DataSource);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      // Populate the in-process cache as a live enrollment would.
      await auth.setTotpSecret('03001234567', 'STALEACTIVE');
      await auth.confirmTotpSecret('03001234567', 'STALEACTIVE');
      mode = 'reset';
      assert.equal(await auth.getTotpSecret('03001234567'), null, 'NULL DB column must beat the cached active secret');
      assert.deepEqual(
        await auth.getTotpState('03001234567'),
        { active: null, pending: null },
        'reset state must not resurrect the cached factor'
      );
      assert.equal(await auth.getPendingOrActiveTotpSecret('03001234567'), null);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await check('AUD-C4-029: reset-totp guard decisions are pure, ordered and pinned', () => {
    const env = { PG_SUPER_URL: 'postgres://super@db:5432/clothmarket' };
    const okArgv = ['--reset-totp', '+923001234567', '--confirm'];
    assert.deepEqual(decideResetTotp('+923001234567', okArgv, env), {
      ok: true,
      phone: '03001234567',
      superUrl: env.PG_SUPER_URL
    });

    // 1. missing phone / a stray flag in the phone position -> usage error.
    for (const missing of [undefined, '--confirm', '--reset-totp']) {
      const decision = decideResetTotp(missing, okArgv, env);
      assert.equal(decision.ok, false);
      assert.equal((decision as { message: string }).message, RESET_TOTP_USAGE);
    }

    // 2. missing --confirm -> refusal (even with a valid phone + super URL).
    const noConfirm = decideResetTotp('+923001234567', ['--reset-totp', '+923001234567'], env);
    assert.equal(noConfirm.ok, false);
    assert.match((noConfirm as { message: string }).message, /--confirm/);

    // 3. PG_SUPER_URL unset WITH DATABASE_URL set -> still refused (no fallback).
    const noSuper = decideResetTotp('+923001234567', okArgv, {
      PG_SUPER_URL: undefined,
      DATABASE_URL: 'postgres://app@db/clothmarket'
    } as never);
    assert.equal(noSuper.ok, false);
    assert.match((noSuper as { message: string }).message, /PG_SUPER_URL/);

    // 4. phone that cannot normalize to a valid number -> invalid.
    for (const bad of ['   ', 'not-a-phone', '+92300']) {
      const decision = decideResetTotp(bad, okArgv, env);
      assert.equal(decision.ok, false, bad);
      assert.match((decision as { message: string }).message, /Invalid phone number/);
    }

    // Audit actor label: --operator wins, otherwise 'admin-tool'.
    assert.equal(resetOperatorLabel([]), DEFAULT_RESET_OPERATOR);
    assert.equal(resetOperatorLabel(['--operator']), DEFAULT_RESET_OPERATOR);
    assert.equal(resetOperatorLabel(['--operator', 'alice']), 'alice');
    const audit = resetTotpAuditPayload('admin-tool', true, false);
    assert.deepEqual(audit.before, { factor: 'totp', had_active: true, had_pending: false });
    assert.equal(audit.after.actor_label, 'admin-tool');
    assert.equal(audit.after.pending_issued, true);
    assert.ok(!/secret/i.test(JSON.stringify(audit)), 'audit payload must never carry secret material');
  });

  // AUD-C4-016: a released runner is produced after COMMIT *and* after
  // ROLLBACK. The audit sink may only fall back to audit_pending when the
  // transaction actually committed — never fabricate a row for a rollback.
  await check('AUD-C4-016: audit fallback on a released runner only when the UoW committed', async () => {
    const entry = {
      actor: '11111111-1111-4111-8111-111111111111',
      tenantId: null,
      action: 'test.action',
      resource: 'user/x'
    };
    const releasedEm = () => ({
      query: async (sql: string) => {
        if (/INSERT INTO audit_log/i.test(sql)) throw new Error('Query runner already released');
        return [];
      }
    });

    // (a) committed: transaction resolves normally, its runner is released.
    {
      const dataSource = {
        isInitialized: true,
        transaction: async (cb: (em: unknown) => Promise<unknown>) => cb(releasedEm())
      } as unknown as DataSource;
      const svc = new AuditService(dataSource);
      let enqueued = 0;
      (svc as unknown as { fallbackToPending: () => Promise<void>; record: (e: unknown) => void }).fallbackToPending =
        async () => {
          enqueued += 1;
        };
      await withTx(dataSource, async () => {
        (svc as unknown as { record: (e: unknown) => void }).record(entry);
      });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(enqueued, 1, 'a COMMITTED transaction must keep the audit row (fallback)');
    }

    // (b) rolled back: the same released-runner error must NOT enqueue a row.
    {
      const dataSource = {
        isInitialized: true,
        transaction: async (cb: (em: unknown) => Promise<unknown>) => {
          await cb(releasedEm());
          throw new Error('mutation rolled back');
        }
      } as unknown as DataSource;
      const svc = new AuditService(dataSource);
      let enqueued = 0;
      (svc as unknown as { fallbackToPending: () => Promise<void> }).fallbackToPending = async () => {
        enqueued += 1;
      };
      await assert.rejects(
        () =>
          withTx(dataSource, async () => {
            (svc as unknown as { record: (e: unknown) => void }).record(entry);
          }),
        /mutation rolled back/
      );
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(enqueued, 0, 'a ROLLED-BACK transaction must not fabricate an audit row');
    }
  });

  await check('checkAndRecordTotpStep throws 503 on DB write failure in production', async () => {
    const stub = {
      isInitialized: true,
      query: async () => {
        throw new Error('read-only transaction');
      }
    };
    const auth = new AuthService(stub as unknown as DataSource);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await assert.rejects(
        () => auth.checkAndRecordTotpStep('03001234567', 12345678),
        (err: unknown) => err instanceof HttpException && err.getStatus() === 503
      );
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await check('checkAndRecordTotpStep keeps in-memory replay protection in development', async () => {
    const stub = {
      isInitialized: true,
      query: async () => {
        throw new Error('db down');
      }
    };
    const auth = new AuthService(stub as unknown as DataSource);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      assert.equal(await auth.checkAndRecordTotpStep('03001234567', 100), true);
      assert.equal(await auth.checkAndRecordTotpStep('03001234567', 100), false, 'replay rejected');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  // 12b. Migration runner guards (audit DB-013)
  await check('migrate: isSuperMigration splits at 013', () => {
    assert.equal(isSuperMigration('012_checkout_idempotency.sql'), false);
    assert.equal(isSuperMigration('013_least_privilege_grants.sql'), true);
    assert.equal(isSuperMigration('030_reports.sql'), true);
    assert.equal(isSuperMigration('002_dev_setup.sql'), false);
    assert.equal(isSuperMigration('README.txt'), false);
  });

  await check('migrate: missingFromLedger skips dev seed and splits classes', () => {
    const all = [
      '001_initial_schema.sql',
      '002_dev_setup.sql',
      '012_checkout_idempotency.sql',
      '013_least_privilege_grants.sql'
    ];
    const m1 = missingFromLedger(all, ['001_initial_schema.sql', '012_checkout_idempotency.sql']);
    assert.deepEqual(m1, { super: ['013_least_privilege_grants.sql'], regular: [] });
    const m2 = missingFromLedger(all, []);
    assert.deepEqual(m2.regular, ['001_initial_schema.sql', '012_checkout_idempotency.sql']);
    assert.equal(m2.regular.includes('002_dev_setup.sql'), false);
    assert.deepEqual(missingFromLedger(all, all), { super: [], regular: [] });
  });

  await check('migrate: resolveConnectionString refuses --super without PG_SUPER_URL', () => {
    assert.throws(
      () => resolveConnectionString({ DATABASE_URL: 'postgres://app' }, true),
      /PG_SUPER_URL/
    );
    assert.equal(
      resolveConnectionString({ PG_SUPER_URL: 'postgres://super', DATABASE_URL: 'postgres://app' }, true),
      'postgres://super'
    );
    assert.equal(resolveConnectionString({ DATABASE_URL: 'postgres://app' }, false), 'postgres://app');
    // DEV-024: no silent hardcoded fallback.
    assert.throws(
      () => resolveConnectionString({}, false),
      /No DATABASE_URL configured/
    );
    // DEV-024: localhost target refused in production unless --allow-local.
    assert.throws(
      () => resolveConnectionString({ DATABASE_URL: 'postgres://u@localhost:5432/db' }, false),
      /Refusing to migrate a localhost database/
    );
    const prevAllow = process.argv.includes('--allow-local');
    if (!prevAllow) process.argv.push('--allow-local');
    try {
      assert.equal(
        resolveConnectionString({ DATABASE_URL: 'postgres://u@localhost:5432/db' }, false),
        'postgres://u@localhost:5432/db'
      );
      assert.equal(
        resolveConnectionString({ NODE_ENV: 'development', DATABASE_URL: 'postgres://u@localhost:5432/db' }, false),
        'postgres://u@localhost:5432/db'
      );
    } finally {
      if (!prevAllow) process.argv.pop();
    }
  });

  await check('migrate: CLI exits non-zero for --super without PG_SUPER_URL (no DB needed)', () => {
    const tsNodeBin = join(__dirname, '..', 'node_modules', 'ts-node', 'dist', 'bin.js');
    const r = spawnSync(
      process.execPath,
      [tsNodeBin, join(__dirname, 'migrate.ts'), '--super'],
      {
        cwd: join(__dirname, '..'),
        env: { ...process.env, DATABASE_URL: 'postgres://ignored', PG_SUPER_URL: '' },
        encoding: 'utf8',
        timeout: 30000
      }
    );
    assert.notEqual(r.status, 0);
    assert.match(String(r.stdout ?? '') + String(r.stderr ?? ''), /PG_SUPER_URL/);
  });

  // 13. DB-001 / adm-01 / adm-04: platform-admin provisioning + TOTP gate + TTL
  function totpCode(base32Secret: string, stepOffset = 0): string {
    // Mirrors tests/e2e/harness/auth.ts generateTotp (RFC 6238, HMAC-SHA1).
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const clean = base32Secret.replace(/=+$/, '').toUpperCase();
    let bits = 0;
    let value = 0;
    const bytes: number[] = [];
    for (const ch of clean) {
      const idx = alphabet.indexOf(ch);
      if (idx < 0) continue;
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        bytes.push((value >>> (bits - 8)) & 0xff);
        bits -= 8;
      }
    }
    const counter = Math.floor(Date.now() / 30000) + stepOffset;
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(counter));
    const hmac = createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const code = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
    return String(code % 1000000).padStart(6, '0');
  }

  await check('parseProvisionedAdminPhones splits and normalizes phone lists', () => {
    assert.deepEqual(
      parseProvisionedAdminPhones('+92 300-1234567, 03009999999, ,'),
      ['03001234567', '03009999999']
    );
    assert.deepEqual(parseProvisionedAdminPhones(undefined), []);
  });

  await check('assertProvisionedPlatformAdmins passes when every admin is provisioned', async () => {
    const ds = { query: async () => [{ phone: '+923001234567' }] };
    await assertProvisionedPlatformAdmins(ds, {
      NODE_ENV: 'production',
      PLATFORM_ADMIN_PHONES: '+923001234567'
    });
  });

  await check('assertProvisionedPlatformAdmins throws for unprovisioned admins in production', async () => {
    const ds = { query: async () => [{ phone: '+923000000000' }] };
    await assert.rejects(
      () => assertProvisionedPlatformAdmins(ds, { NODE_ENV: 'production', PLATFORM_ADMIN_PHONES: '+923001234567' }),
      /not listed in PLATFORM_ADMIN_PHONES/
    );
  });

  await check('assertProvisionedPlatformAdmins throws when PLATFORM_ADMIN_PHONES is empty', async () => {
    const ds = { query: async () => [{ phone: '+923000000000' }] };
    await assert.rejects(
      () => assertProvisionedPlatformAdmins(ds, { NODE_ENV: 'production', PLATFORM_ADMIN_PHONES: '' }),
      /not listed in PLATFORM_ADMIN_PHONES/
    );
  });

  await check('assertProvisionedPlatformAdmins is a no-op outside production', async () => {
    let queried = false;
    const ds = { query: async () => { queried = true; return []; } };
    await assertProvisionedPlatformAdmins(ds, { NODE_ENV: 'development' });
    assert.equal(queried, false);
  });

  await check('adminAccessTtl falls back to JWT_EXPIRES_IN and normalizes numeric values', () => {
    assert.equal(adminAccessTtl({}), '12h');
    assert.equal(adminAccessTtl({ JWT_EXPIRES_IN: '900' }), '900s');
    assert.equal(adminAccessTtl({ JWT_ADMIN_EXPIRES_IN: '900' }), '900s');
    assert.equal(adminAccessTtl({ JWT_ADMIN_EXPIRES_IN: '30m', JWT_EXPIRES_IN: '1h' }), '30m');
    assert.throws(() => adminAccessTtl({ JWT_ADMIN_EXPIRES_IN: 'abc' }));
  });

  await check('validateRuntimeEnv rejects garbage or oversized admin TTL in production', () => {
    // SEC-011: base must carry a gateway URL so the SMS boot check passes and
    // the TTL assertions below reach their target errors. PERF-002: it must
    // also carry an explicit TRUST_PROXY for the same reason.
    const base = {
      NODE_ENV: 'production',
      JWT_SECRET: 'e3b0c44298fc1c149afbf4c8996fb924',
      SMS_GATEWAY_URL: 'https://sms.example.test/send',
      TRUST_PROXY: 'true'
    };
    assert.throws(
      () => validateRuntimeEnv({ ...base, JWT_EXPIRES_IN: '900', JWT_ADMIN_EXPIRES_IN: 'abc' }),
      /JWT_ADMIN_EXPIRES_IN must be a duration/
    );
    assert.throws(
      () => validateRuntimeEnv({ ...base, JWT_EXPIRES_IN: '900', JWT_ADMIN_EXPIRES_IN: '1h' }),
      /must be <= JWT_EXPIRES_IN/
    );
    assert.doesNotThrow(() =>
      validateRuntimeEnv({ ...base, JWT_EXPIRES_IN: '900', JWT_ADMIN_EXPIRES_IN: '900' })
    );
    assert.equal(parseTtlSeconds('900'), 900);
    assert.equal(parseTtlSeconds('15m'), 900);
    assert.equal(parseTtlSeconds('abc'), null);
  });

  const ADMIN_ID = '00000000-0000-4000-8000-000000000099';

  await check('ADM-01: admin without TOTP gets 403 TOTP_ENROLL_REQUIRED; enroll token scoped to 2fa endpoints', async () => {
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    let consumed = false;
    const fakeOtp = {
      peekVerify: async () => true,
      consume: async () => { consumed = true; },
      recordFailedTotpAttempt: async () => {},
      request: async () => ({ expiresIn: 300 })
    };
    const auth = new AuthService() as any;
    auth.resolveIdentity = async () => ({
      userId: ADMIN_ID, phone: '+923000000000', name: 'Admin', email: null, locale: 'en',
      role: 'admin', isPlatformAdmin: true, memberships: []
    });
    auth.getPlatformAdminTotpState = async () => ({ active: null, pending: null });
    auth.getPlatformAdminFlag = async () => true;
    auth.setTotpSecret = async () => {};
    auth.getPendingOrActiveTotpSecret = async () => null;
    const controller = new AuthController(
      fakeOtp as any, jwt, { record: () => undefined } as any, auth, {} as any, new TotpService()
    );
    let enrollToken = '';
    await assert.rejects(
      () => controller.verify({ phone: '+923000000000', purpose: 'login', code: '123456' } as any),
      (err: unknown) => {
        if (!(err instanceof HttpException)) return false;
        const body = err.getResponse() as Record<string, unknown>;
        enrollToken = String(body.enroll_token ?? '');
        return err.getStatus() === 403 &&
          body.code === 'TOTP_ENROLL_REQUIRED' &&
          enrollToken.length > 20 &&
          body.expires_in === 900;
      }
    );
    assert.equal(consumed, true, 'OTP consumed before the gate (existing ordering)');
    // Enroll token accepted on enrollment endpoints...
    const enrollRes = await controller.enroll2fa({ phone: '+923000000000' } as any, 'Bearer ' + enrollToken);
    assert.equal(typeof enrollRes.secret, 'string');
    // Accepted by 2fa/verify (fails later on the missing secret, NOT on the
    // token scope): the enroll token passed the default-deny gate.
    await assert.rejects(
      () => controller.verify2fa({ phone: '+923000000000', code: '000000' } as any, 'Bearer ' + enrollToken),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 404
    );
    // ...and rejected everywhere else.
    await assert.rejects(
      () => controller.pinSet({ pin: '1234' } as any, 'Bearer ' + enrollToken),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 403
    );
    await assert.rejects(
      () => controller.disable2fa({ code: '123456' } as any, 'Bearer ' + enrollToken),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 403
    );
    await assert.rejects(
      () => controller.logout({ refresh_token: 'x' } as any, 'Bearer ' + enrollToken),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 403
    );
  });

  await check('ADM-01: provisioned admin with pending secret confirms enrollment at first login', async () => {
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    let consumed = false;
    const fakeOtp = {
      peekVerify: async () => true,
      consume: async () => { consumed = true; },
      recordFailedTotpAttempt: async () => {},
      request: async () => ({ expiresIn: 300 })
    };
    const auth = new AuthService() as any;
    auth.resolveIdentity = async () => ({
      userId: ADMIN_ID, phone: '+923000000000', name: 'Admin', email: null, locale: 'en',
      role: 'admin', isPlatformAdmin: true, memberships: []
    });
    auth.getPlatformAdminTotpState = async () => {
      const st = (await (auth as AuthService).getTotpStatus('+923000000000'));
      return { active: st.enabled ? 'JBSWY3DPEHPK3PXP' : null, pending: st.pending ? 'JBSWY3DPEHPK3PXP' : null };
    };
    auth.issueRefreshToken = async () => 'rt';
    const events: { action?: string; reason?: string }[] = [];
    const controller = new AuthController(
      fakeOtp as any, jwt, { record: (e: { action?: string; reason?: string }) => events.push(e) } as any, auth, {} as any, new TotpService()
    );
    await auth.setTotpSecret('+923000000000', 'JBSWY3DPEHPK3PXP'); // pending until confirmed
    await assert.rejects(
      () => controller.verify({ phone: '+923000000000', purpose: 'login', code: '123456' } as any),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 401
    );
    const res = await controller.verify({
      phone: '+923000000000', purpose: 'login', code: '123456', totp: totpCode('JBSWY3DPEHPK3PXP')
    } as any);
    assert.equal((res.user as { is_platform_admin: boolean }).is_platform_admin, true);
    const status = await (auth as AuthService).getTotpStatus('+923000000000');
    assert.deepEqual(status, { enabled: true, pending: false });
    // AUD-C3-009: the login-path pending -> active promotion must leave a
    // distinct audit event (not just the generic auth.otp.verify).
    assert.ok(
      events.some((e) => e.action === 'auth.2fa.confirm' && e.reason === 'totp_activated'),
      'login-path TOTP activation audited as auth.2fa.confirm'
    );
  });

  await check('ADM-01: ProblemFilter preserves enroll_token and expires_in end-to-end', () => {
    const filter = new ProblemFilter();
    let responseBody: unknown;
    const res = {
      status: () => res,
      setHeader: () => res,
      json: (b: unknown) => {
        responseBody = b;
        return res;
      }
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ method: 'POST', originalUrl: '/api/v1/auth/otp/verify' })
      })
    } as unknown as ArgumentsHost;
    filter.catch(
      new HttpException(
        {
          code: 'TOTP_ENROLL_REQUIRED',
          message: 'Platform admin must enroll TOTP before sign in',
          enroll_token: 'totp-enroll-jwt',
          expires_in: 900
        },
        403
      ),
      host
    );
    const body = responseBody as Record<string, unknown>;
    assert.equal(body.code, 'TOTP_ENROLL_REQUIRED');
    assert.equal(body.enroll_token, 'totp-enroll-jwt');
    assert.equal(body.expires_in, 900);
  });

  // AUD-C3-008: the C2-005 recommendation required unit coverage of the
  // re-enrollment guard itself (the prior tests mocked it away). These cover
  // the real guard branches against an in-memory AuthService (no dataSource).
  await check('AUD-C2-005: enroll2fa requires proof of the CURRENT factor before replacing it', async () => {
    const PHONE = '+923001112233';
    const ACTIVE = 'JBSWY3DPEHPK3PXP';
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    const bearer = 'Bearer ' + jwt.sign({ sub: ADMIN_ID, phone: PHONE, typ: 'access', role: 'owner' });
    const events: { action?: string; reason?: string }[] = [];
    const auth = new AuthService() as any; // no dataSource -> in-memory TOTP store
    await auth.setTotpSecret(PHONE, ACTIVE); // staged pending
    await auth.confirmTotpSecret(PHONE, ACTIVE); // promote to active
    const controller = new AuthController(
      {} as any, jwt, { record: (e: { action?: string; reason?: string }) => events.push(e) } as any, auth, {} as any, new TotpService()
    );
    await assert.rejects(
      () => controller.enroll2fa({ phone: PHONE } as any, bearer),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 401 &&
        (err.getResponse() as Record<string, unknown>).code === 'TOTP_REQUIRED'
    );
    await assert.rejects(
      () => controller.enroll2fa({ phone: PHONE, current_code: 'zzzzzz' } as any, bearer),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 401 &&
        (err.getResponse() as Record<string, unknown>).code === 'TOTP_INVALID'
    );
    const res = await controller.enroll2fa({ phone: PHONE, current_code: totpCode(ACTIVE) } as any, bearer);
    assert.equal(typeof res.secret, 'string');
    assert.notEqual(res.secret, ACTIVE, 'a fresh pending secret is issued');
    const state = await auth.getTotpState(PHONE);
    assert.equal(state.active, ACTIVE, 'active factor unchanged by re-enroll');
    assert.equal(state.pending, res.secret, 'new pending secret staged');
    assert.ok(events.some((e) => e.action === 'auth.2fa.enroll'), 'enroll audited');
  });

  await check('AUD-C5-003: a pending out-of-band reset enrollment cannot be overwritten by an access token', async () => {
    const PHONE = '+923001112255';
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    const bearer = 'Bearer ' + jwt.sign({ sub: ADMIN_ID, phone: PHONE, typ: 'access', role: 'owner' });
    const auth = new AuthService() as any;
    const orig = auth.hasPendingResetEnrollment.bind(auth);
    auth.hasPendingResetEnrollment = async () => true;
    try {
      const controller = new AuthController(
        {} as any, jwt, { record: () => undefined } as any, auth, {} as any, new TotpService()
      );
      await assert.rejects(
        () => controller.enroll2fa({ phone: PHONE, current_code: '123456' } as any, bearer),
        (err: unknown) => err instanceof HttpException && err.getStatus() === 409 &&
          (err.getResponse() as Record<string, unknown>).code === 'TOTP_ENROLLMENT_PENDING'
      );
    } finally {
      auth.hasPendingResetEnrollment = orig;
    }
  });

  await check('AUD-C2-005: verify2fa needs pending code AND current active code to replace a factor; logs auth.2fa.confirm', async () => {
    const PHONE = '+923001112244';
    const ACTIVE = 'JBSWY3DPEHPK3PXP';
    const PENDING = 'KRSXG5CTMVRXEZLU';
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    const bearer = 'Bearer ' + jwt.sign({ sub: ADMIN_ID, phone: PHONE, typ: 'access', role: 'owner' });
    const events: { action?: string; reason?: string }[] = [];
    const auth = new AuthService() as any;
    await auth.setTotpSecret(PHONE, ACTIVE);
    await auth.confirmTotpSecret(PHONE, ACTIVE); // active = ACTIVE
    await auth.setTotpSecret(PHONE, PENDING); // stage replacement alongside active
    const controller = new AuthController(
      {} as any, jwt, { record: (e: { action?: string; reason?: string }) => events.push(e) } as any, auth, {} as any, new TotpService()
    );
    await assert.rejects(
      () => controller.verify2fa({ phone: PHONE, code: totpCode(PENDING) } as any, bearer),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 401 &&
        (err.getResponse() as Record<string, unknown>).code === 'TOTP_REQUIRED'
    );
    await assert.rejects(
      () => controller.verify2fa({ phone: PHONE, code: totpCode(PENDING), current_code: 'zzzzzz' } as any, bearer),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 401 &&
        (err.getResponse() as Record<string, unknown>).code === 'TOTP_INVALID'
    );
    const res = await controller.verify2fa({ phone: PHONE, code: totpCode(PENDING), current_code: totpCode(ACTIVE) } as any, bearer);
    assert.deepEqual(res, { valid: true });
    const state = await auth.getTotpState(PHONE);
    assert.equal(state.active, PENDING, 'pending promoted to active only after proof');
    assert.equal(state.pending, null);
    assert.ok(
      events.some((e) => e.action === 'auth.2fa.confirm' && e.reason === 'totp_replaced'),
      'AUD-C3-009: promotion audited as totp_replaced'
    );
  });

  await check('AUD-C2-005: confirmTotpSecret refuses a stale verified pending secret (no promotion)', async () => {
    const PHONE = '+923001112255';
    const PENDING = 'JBSWY3DPEHPK3PXP';
    const auth = new AuthService() as any;
    await auth.setTotpSecret(PHONE, PENDING);
    // A concurrent re-enroll changed the pending secret between verify and confirm.
    await auth.confirmTotpSecret(PHONE, 'STALEDOESNOTMATCH');
    const state = await auth.getTotpState(PHONE);
    assert.equal(state.active, null, 'stale secret must not be promoted to active');
    assert.equal(state.pending, PENDING, 'current pending secret retained');
  });

  await check('ADM-01: refresh refuses platform-admin tokens once TOTP is removed and revokes sessions', async () => {
    const auth = new AuthService() as any;
    const revoked: (string | undefined)[] = [];
    auth.rotateRefreshToken = async () => ({
      identity: {
        userId: ADMIN_ID, phone: '+923000000000', name: 'Admin', email: null, locale: 'en',
        role: 'admin', isPlatformAdmin: true, memberships: []
      },
      refreshToken: 'rotated'
    });
    auth.revokeRefreshToken = async (_raw?: string, userId?: string) => { revoked.push(userId); };
    const controller = new AuthController(
      {} as any, new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' }),
      { record: () => undefined } as any, auth, {} as any, new TotpService()
    );
    await assert.rejects(
      () => controller.refresh({ refresh_token: 'x' } as any),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 403
    );
    assert.deepEqual(revoked, [ADMIN_ID]);
  });

  // 12c. Migration runner expand/contract discipline (audit DB-012)
  await check('migrate: non-transactional marker must be in the file header', () => {
    assert.equal(isNonTransactional('CREATE INDEX CONCURRENTLY idx ON t (c)'), false);
    assert.equal(
      isNonTransactional('-- migrate: non-transactional\nCREATE INDEX CONCURRENTLY IF NOT EXISTS idx ON t (c)'),
      true
    );
    const buried = Array.from({ length: 11 }, (_, i) => '-- filler ' + i)
      .concat(['-- migrate: non-transactional'])
      .join('\n');
    assert.equal(isNonTransactional(buried), false);
    assert.equal(isExpandContractExempt('-- migrate: expand-contract-exempt see DB-012 review\nSELECT 1'), true);
    assert.equal(isExpandContractExempt('SELECT 1'), false);
  });

  await check('migrate: non-transactional files must be CONCURRENTLY and idempotent', () => {
    // Both violations fire for a bare index build.
    assert.deepEqual(
      nonTransactionalViolations('CREATE INDEX idx ON variants (sku)'),
      [
        'non-transactional files must contain CREATE INDEX CONCURRENTLY (nothing else needs to leave the transaction)',
        'non-transactional files must be idempotent (use IF NOT EXISTS) because a failure keeps earlier statements applied'
      ]
    );
    assert.deepEqual(
      nonTransactionalViolations('CREATE INDEX CONCURRENTLY IF NOT EXISTS variants_sku_trgm_idx ON variants USING gin (sku gin_trgm_ops)'),
      []
    );
    assert.deepEqual(
      nonTransactionalViolations('CREATE INDEX CONCURRENTLY idx ON variants (sku)'),
      ['non-transactional files must be idempotent (use IF NOT EXISTS) because a failure keeps earlier statements applied']
    );
  });

  await check('migrate: expand/contract flags CHECK constraints and index builds', () => {
    assert.deepEqual(expandContractViolations('SELECT 1'), []);
    const plainCheck = expandContractViolations(
      'ALTER TABLE order_items ADD CONSTRAINT order_items_returned_qty_check CHECK (returned_qty >= 0 AND returned_qty <= qty)'
    );
    assert.ok(plainCheck.some((m) => m.includes('NOT VALID')));
    assert.ok(plainCheck.some((m) => m.includes('VALIDATE CONSTRAINT')));
    assert.deepEqual(
      expandContractViolations(
        'ALTER TABLE order_items ADD CONSTRAINT order_items_returned_qty_check CHECK (returned_qty >= 0 AND returned_qty <= qty) NOT VALID;\n' +
          'ALTER TABLE order_items VALIDATE CONSTRAINT order_items_returned_qty_check;'
      ),
      []
    );
    assert.ok(
      expandContractViolations('CREATE INDEX IF NOT EXISTS idx_orders_public_lookup ON orders (number)').some((m) => m.includes('CONCURRENTLY'))
    );
    assert.deepEqual(
      expandContractViolations(
        '-- migrate: non-transactional\nCREATE INDEX CONCURRENTLY IF NOT EXISTS variants_sku_trgm_idx ON variants USING gin (sku gin_trgm_ops)'
      ),
      []
    );
    assert.ok(
      expandContractViolations('CREATE INDEX CONCURRENTLY idx ON variants (sku)').some((m) => m.includes('non-transactional'))
    );
  });

  await check('migrate: 046_customer_lifecycle.sql complies with expand/contract (DB-012)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '046_customer_lifecycle.sql'), 'utf8');
    assert.deepEqual(expandContractViolations(sql), []);
    assert.equal(isNonTransactional(sql), false);
  });

  await check('migrate: 048 pending-capture migration passes expand/contract checks', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '048_pending_payment_capture.sql'), 'utf8');
    assert.deepEqual(expandContractViolations(sql), []);
    assert.equal(sql.includes("ADD VALUE IF NOT EXISTS 'pending_payment'"), true);
    assert.equal(sql.includes("s.status::text IN ('active', 'trial', 'dunning', 'pending_payment')"), true);
  });

  await check('migrate: 054 phone expression indexes are non-transactional and compliant (PERF-015)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '054_phone_expression_indexes.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), true);
    assert.deepEqual(nonTransactionalViolations(sql), []);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('orders_tenant_normphone_idx'));
    assert.ok(sql.includes('customers_tenant_normphone_idx'));
    assert.ok(sql.includes('return_requests_tenant_normphone_idx'));
  });

  await check('migrate: 055 notifications sort index + retention is non-transactional and compliant (PERF-016)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '055_notifications_sort_and_retention.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), true);
    assert.deepEqual(nonTransactionalViolations(sql), []);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('notifications_tenant_sort_idx'));
    assert.ok(sql.includes('prune_notifications'));
    assert.ok(sql.includes('INVALID; DROP INDEX CONCURRENTLY'));
  });

  await check('migrate: 056 loyalty ledger phone indexes are non-transactional and compliant (DB-006)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '056_loyalty_ledger_phone_idx.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), true);
    assert.deepEqual(nonTransactionalViolations(sql), []);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('loyalty_ledger_tenant_phone_created_idx'));
    assert.ok(sql.includes('loyalty_ledger_tenant_norm_phone_idx'));
    assert.ok(sql.includes("ON loyalty_ledger (tenant_id, (normalize_pk_phone(customer_phone)))"));
  });

  await check('migrate: 057 invoices tenant/order index is non-transactional and compliant (DB-015)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '057_invoices_tenant_order_idx.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), true);
    assert.deepEqual(nonTransactionalViolations(sql), []);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('invoices_tenant_order_idx'));
    assert.ok(sql.includes('ON invoices (tenant_id, order_id)'));
  });

  await check('migrate: 058 retention pruners are transactional with one DECLARE section per function (DB-019)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '058_retention_prune.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), false);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('prune_outbox_events'));
    assert.ok(sql.includes('prune_read_notifications'));
    assert.ok(sql.includes('prune_audit_log'));
    // CRITICAL review fix: PL/pgSQL allows exactly one DECLARE section per block.
    assert.equal((sql.match(/\bDECLARE\b/g) ?? []).length, 3, 'one DECLARE per function');
    assert.ok(!/DECLARE\s+total\s+int\s*:=\s*0;\s*DECLARE/.test(sql.replace(/\n/g, ' ')), 'no double-DECLARE');
  });

  await check('migrate: 059 outbox/audit/notifications retention indexes are non-transactional and compliant (DB-019)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '059_outbox_retention_indexes.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), true);
    assert.deepEqual(nonTransactionalViolations(sql), []);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('outbox_events_created_at_idx'));
    assert.ok(sql.includes('outbox_events_terminal_prune_idx'));
    assert.ok(sql.includes('audit_log_created_at_idx'));
    assert.ok(sql.includes('notifications_read_prune_idx'));
  });

  await check('migrate: 060 marketplace keyset search is non-transactional and compliant (PERF-009/022)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '060_marketplace_search_keyset.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), true);
    assert.deepEqual(nonTransactionalViolations(sql), []);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('products_marketplace_created_idx'));
    assert.ok(sql.includes('marketplace_search('));
    // PERF-022 review fix: the new overload must declare NO defaults so
    // 2/3/4-arg calls stay unambiguous against the legacy 4-arg overload.
    assert.ok(!/p_limit integer\s+DEFAULT/i.test(sql), 'no DEFAULTs on the new overload');
    // PERF-009 review fixes: q predicate inside the LATERAL (any-variant SKU
    // match semantics) and a full-precision cursor column.
    assert.ok(sql.includes('to_char(p.created_at AT TIME ZONE'));
    assert.ok(sql.includes('cursor text'));
    const lateral = sql.split('JOIN LATERAL (')[1] ?? '';
    assert.ok(lateral.includes("p.name ILIKE '%' || p_q"), 'q predicate moved into the LATERAL');
    const outerWhere = sql.split("WHERE p.status = 'active'")[1] ?? '';
    assert.ok(!outerWhere.includes('p_q'), 'q predicate not in the outer WHERE');
  });

  await check('migrate: 061 drops legacy marketplace_search overloads (PERF-009 contract)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '061_marketplace_search_drop_legacy.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), false);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('DROP FUNCTION IF EXISTS marketplace_search(text, integer, text, integer)'));
    assert.ok(sql.includes('DROP FUNCTION IF EXISTS marketplace_search(text, integer, text)'));
    assert.ok(sql.includes('DROP FUNCTION IF EXISTS marketplace_search(text, integer)'));
  });

  await check('migrate: 062 tenant product_count trigger is transactional and compliant (PERF-010)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '062_tenant_product_count.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), false);
    assert.deepEqual(expandContractViolations(sql), []);
    // PERF-010 review fix: block concurrent product writers for the
    // sub-second migration so no committed write can escape both the
    // backfill snapshot and the (not-yet-visible) trigger.
    assert.ok(sql.includes('LOCK TABLE products IN SHARE ROW EXCLUSIVE MODE'));
    assert.ok(sql.includes('maintain_tenant_product_count()'));
    assert.ok(sql.includes('CREATE TRIGGER products_tenant_count_trg'));
    assert.ok(sql.includes('SELECT t.slug, t.name, NULLIF(t.settings->>\'city\', \'\'), t.product_count'));
  });

  await check('migrate: 063 pos_cart_prune wrapper is transactional and compliant (PERF-014)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '063_pos_cart_prune.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), false);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('pos_expire_stale_carts'));
    assert.ok(sql.includes("status IN ('open', 'held')"));
    assert.ok(sql.includes('SECURITY DEFINER'));
    assert.ok(sql.includes('GRANT EXECUTE ON FUNCTION pos_expire_stale_carts(integer) TO clothmarket'));
  });

  await check('migrate: 064 products/barcodes indexes are non-transactional and compliant (PERF-021)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '064_products_tenant_created_idx.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), true);
    assert.deepEqual(nonTransactionalViolations(sql), []);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(sql.includes('(tenant_id, created_at DESC, id DESC)'));
    assert.ok(sql.includes('barcodes_tenant_variant_idx'));
    assert.ok(sql.includes('ON barcodes (tenant_id, variant_id, is_active DESC, created_at ASC)'));
  });

  await check('migrate: 073 webhook + checkout-idempotency tenant indexes are non-transactional and compliant (AUD-C1-014/015)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '073_webhook_checkout_tenant_indexes.sql'), 'utf8');
    assert.equal(isNonTransactional(sql), true, 'CONCURRENTLY requires the non-transactional marker');
    assert.deepEqual(nonTransactionalViolations(sql), []);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.ok(
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS webhook_endpoints_tenant_idx\s+ON webhook_endpoints \(tenant_id\)/.test(sql),
      'webhook_endpoints tenant index present'
    );
    assert.ok(
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS checkout_idempotency_tenant_created_idx\s+ON checkout_idempotency \(tenant_id, created_at\)/.test(
        sql
      ),
      'composite (tenant_id, created_at) index present'
    );
  });

  // dash-08: repository state machine (no DB — in-memory implementation).
  await check('dash-08: InMemoryBillingRepository pending capture, verify, cancel, supersede', async () => {
    const repo = new InMemoryBillingRepository();
    const T = '66666666-6666-4666-8666-666666666666';
    const active = await repo.subscribe(T, PLAN_IDS.trial, 'monthly');
    assert.equal(active.status, 'active');

    // pending subscribe leaves the active sub intact; /me-style latest shows the pending row
    const pending = await repo.subscribe(T, PLAN_IDS.growth, 'monthly', 'ref-1234', { status: 'pending_payment' });
    assert.equal(pending.status, 'pending_payment');
    const eff = await repo.getSubscription(T);
    assert.equal(eff!.planId, PLAN_IDS.trial, 'effective sub untouched by pending request');
    const latest = await repo.getLatestSubscription(T);
    assert.equal(latest!.status, 'pending_payment');
    assert.equal(latest!.paymentRef, 'ref-1234');

    // cancel of a pending row zeroes its period end; latest falls back to the effective row
    const cancelledPending = await repo.cancel(T, 'changed mind');
    assert.equal(cancelledPending.status, 'cancelled');
    assert.ok(new Date(cancelledPending.currentPeriodEnd).getTime() <= Date.now(), 'period end zeroed');
    const afterCancel = await repo.getLatestSubscription(T);
    assert.equal(afterCancel!.status, 'active');
    assert.equal(afterCancel!.planId, PLAN_IDS.trial);

    // second pending request captures again; verify promotes it and cancels the old effective
    const pending2 = await repo.subscribe(T, PLAN_IDS.growth, 'monthly', 'ref-2222', { status: 'pending_payment' });
    assert.equal(pending2.status, 'pending_payment');
    const verified = await repo.verifySubscriptionPayment(T);
    assert.equal(verified.status, 'active');
    assert.equal(verified.planId, PLAN_IDS.growth);
    const effAfter = await repo.getSubscription(T);
    assert.equal(effAfter!.planId, PLAN_IDS.growth, 'verification replaced the effective plan');

    // verify with no pending throws NO_PENDING_SUBSCRIPTION
    await assert.rejects(() => repo.verifySubscriptionPayment(T), /NO_PENDING_SUBSCRIPTION/);

    // a new pending request supersedes an older one
    const p1 = await repo.subscribe(T, PLAN_IDS.pro, 'monthly', 'ref-aaa', { status: 'pending_payment' });
    const p2 = await repo.subscribe(T, PLAN_IDS.starter, 'yearly', 'ref-bbb', { status: 'pending_payment' });
    assert.equal(p2.status, 'pending_payment');
    // p1 is the same in-memory object the repo mutated: superseded → cancelled.
    assert.equal(p1.status, 'cancelled', 'older pending superseded by the newer request');
    assert.ok(new Date(p1.currentPeriodEnd).getTime() <= Date.now(), 'superseded pending has a past period end');
    const latest2 = await repo.getLatestSubscription(T);
    assert.equal(latest2!.id, p2.id, '/me-style latest returns the newest pending request');
  });

  // =========================================================================
  // shp-03 (2.16): courier catalog, booking persistence, failure surfacing
  // =========================================================================
  await check('migrate: 049_courier_providers.sql complies with expand/contract (DB-012)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '049_courier_providers.sql'), 'utf8');
    assert.deepEqual(expandContractViolations(sql), []);
  });

  await check('shp-03: bookCourier parses booking id and label URL from the gateway response', async () => {
    const originalFetch = (globalThis as { fetch?: unknown }).fetch;
    const service = new ShippingService(
      { findCourierProvider: async () => ({ id: 'p1', code: 'tcs', enabled: true, baseUrl: 'https://gw.example.test/book' }) } as any,
      {} as any, {} as any, {} as any, {} as any,
      { assertSafeUrl: async () => [] } as any,
      {} as any,
      undefined
    );
    (globalThis as { fetch?: unknown }).fetch = async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        trackingNo: 'GW-1',
        bookingId: 'BK-42',
        labelUrl: 'https://labels.example.test/42.pdf',
        status: 'booked'
      })
    });
    try {
      const booking = await service.bookCourier({ tenantId: 't1', orderId: 'o1', courier: 'tcs', trackingNo: 'M-1' });
      assert.equal(booking.booked, true);
      assert.equal(booking.courierTrackingNo, 'GW-1');
      assert.equal(booking.gatewayBookingId, 'BK-42');
      assert.equal(booking.labelUrl, 'https://labels.example.test/42.pdf');
      assert.equal(booking.bookingStatus, 'booked');
      assert.equal(booking.warning, undefined);
    } finally {
      (globalThis as { fetch?: unknown }).fetch = originalFetch;
    }
  });

  await check('shp-03: bookCourier normalizes unknown gateway status and rejects non-http(s) label URLs', async () => {
    const originalFetch = (globalThis as { fetch?: unknown }).fetch;
    const service = new ShippingService(
      { findCourierProvider: async () => ({ id: 'p1', code: 'tcs', enabled: true, baseUrl: 'https://gw.example.test/book' }) } as any,
      {} as any, {} as any, {} as any, {} as any,
      { assertSafeUrl: async () => [] } as any,
      {} as any,
      undefined
    );
    (globalThis as { fetch?: unknown }).fetch = async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        booking_id: 'BK-43',
        status: 'shipped',
        labelUrl: 'javascript:alert(1)',
        trackingNo: 12345
      })
    });
    try {
      const booking = await service.bookCourier({ tenantId: 't1', orderId: 'o1', courier: 'tcs', trackingNo: 'M-1' });
      assert.equal(booking.booked, true);
      // 'shipped' is outside the CHECK-constrained set → normalized to 'booked'.
      assert.equal(booking.bookingStatus, 'booked');
      // javascript: label URL must never persist.
      assert.equal(booking.labelUrl, undefined);
      // Non-string gateway fields are dropped; the merchant number survives.
      assert.equal(booking.gatewayBookingId, 'BK-43');
      assert.equal(booking.courierTrackingNo, 'M-1');
    } finally {
      (globalThis as { fetch?: unknown }).fetch = originalFetch;
    }
  });

  await check('SYS3-SEC-002: bookCourier pins the outbound socket to the validated addresses (no plain fetch re-resolution)', async () => {
    const originalFetch = (globalThis as { fetch?: unknown }).fetch;
    // A plain global fetch reaching the gateway proves the pin was bypassed —
    // it must never be called when the tenant base URL was validated to
    // non-empty addresses.
    let globalFetchCalled = false;
    (globalThis as { fetch?: unknown }).fetch = async () => {
      globalFetchCalled = true;
      return { ok: true, status: 200, json: async () => ({ trackingNo: 'WRONG' }) } as any;
    };
    let pinnedCalls: Array<{ url: string; addresses: string[]; body: string }> = [];
    const service = new ShippingService(
      { findCourierProvider: async () => ({ id: 'p1', code: 'tcs', enabled: true, baseUrl: 'https://gw.example.test/book' }) } as any,
      {} as any, {} as any, {} as any, {} as any,
      {
        assertSafeUrl: async () => ['203.0.113.9'],
        postPinnedJson: async (url: string, addresses: string[], _h: unknown, body: string) => {
          pinnedCalls.push({ url, addresses, body });
          return { status: 200, body: JSON.stringify({ trackingNo: 'PINNED-1', bookingId: 'BK-PIN', status: 'booked' }) };
        }
      } as any,
      {} as any,
      undefined
    );
    try {
      const booking = await service.bookCourier({ tenantId: 't1', orderId: 'o1', courier: 'tcs', trackingNo: 'M-1' });
      assert.equal(booking.booked, true);
      assert.equal(booking.courierTrackingNo, 'PINNED-1');
      assert.equal(booking.gatewayBookingId, 'BK-PIN');
      assert.equal(globalFetchCalled, false, 'plain fetch must not be used when addresses are pinned');
      assert.equal(pinnedCalls.length, 1);
      assert.equal(pinnedCalls[0].url, 'https://gw.example.test/book');
      assert.deepEqual(pinnedCalls[0].addresses, ['203.0.113.9']);
      assert.ok(pinnedCalls[0].body.includes('"orderId":"o1"'), 'booking body carries the order params');
    } finally {
      (globalThis as { fetch?: unknown }).fetch = originalFetch;
    }
  });

  await check('shp-03: bookCourier surfaces HTTP failures as a non-blocking warning with manual tracking', async () => {
    const originalFetch = (globalThis as { fetch?: unknown }).fetch;
    const service = new ShippingService(
      { findCourierProvider: async () => ({ id: 'p1', code: 'tcs', enabled: true, baseUrl: 'https://gw.example.test/book' }) } as any,
      {} as any, {} as any, {} as any, {} as any,
      { assertSafeUrl: async () => [] } as any,
      {} as any,
      undefined
    );
    (globalThis as { fetch?: unknown }).fetch = async () => ({ ok: false, status: 503, statusText: 'Service Unavailable', json: async () => ({}) });
    try {
      const booking = await service.bookCourier({ tenantId: 't1', orderId: 'o1', courier: 'tcs', trackingNo: 'M-1' });
      assert.equal(booking.booked, false);
      assert.equal(booking.courierTrackingNo, 'M-1');
      assert.ok((booking.warning ?? '').includes('503'));
      assert.ok((booking.warning ?? '').includes('manual tracking'));
    } finally {
      (globalThis as { fetch?: unknown }).fetch = originalFetch;
    }
  });

  await check('shp-03: bookCourier refuses tenant gateway URLs rejected by the SSRF guard', async () => {
    const service = new ShippingService(
      { findCourierProvider: async () => ({ id: 'p1', code: 'tcs', enabled: true, baseUrl: 'http://192.168.1.50/book' }) } as any,
      {} as any, {} as any, {} as any, {} as any,
      { assertSafeUrl: async () => { throw new HttpException({ code: 'WEBHOOK_URL_BLOCKED', message: 'blocked' }, 400); } } as any,
      {} as any,
      undefined
    );
    const booking = await service.bookCourier({ tenantId: 't1', orderId: 'o1', courier: 'tcs', trackingNo: 'M-1' });
    assert.equal(booking.booked, false);
    assert.equal(booking.courierTrackingNo, 'M-1');
    assert.ok((booking.warning ?? '').includes('rejected'));
  });

  await check('shp-03: in-memory courier catalog CRUD and booking-ref persistence', async () => {
    const repo = new InMemoryShippingRepository();
    const upserted = await repo.upsertCourierProvider('t1', { code: 'TCS', name: 'TCS', enabled: true, baseUrl: 'https://gw.example.test/book' });
    assert.equal(upserted.code, 'tcs'); // codes are normalized to lowercase
    assert.equal((await repo.findCourierProvider('t1', 'Tcs'))?.name, 'TCS'); // lookup is case-insensitive
    const updated = await repo.updateCourierProvider('t1', upserted.id, { enabled: false });
    assert.equal(updated?.enabled, false);
    const shipment = await repo.createShipment('t1', 'o1', 'tcs', 'TRK-1', {
      gatewayBookingId: 'BK-1',
      labelUrl: 'https://labels.example.test/1.pdf',
      bookingStatus: 'booked'
    });
    assert.equal(shipment.gatewayBookingId, 'BK-1');
    assert.equal(shipment.labelUrl, 'https://labels.example.test/1.pdf');
    assert.equal((await repo.findShipment('t1', 'o1'))?.bookingStatus, 'booked');
  });

  await check('shp-03: pack list assembles order, customer and line items', async () => {
    const shipmentStub = {
      findShipment: async () => ({
        id: 's1', tenantId: 't1', orderId: 'o1', courier: 'tcs', trackingNo: 'TRK-1',
        status: 'in_transit', codAmountPaisa: 0, createdAt: new Date().toISOString()
      })
    };
    const ordersStub = {
      findOrder: async () => ({
        id: 'o1', tenantId: 't1', number: 'ORD-77', status: 'shipped',
        customerSnapshot: { name: 'Ayesha', phone: '03001234567', address: 'Lahore' },
        items: [
          { variantId: 'v1', name: 'Kurta', sku: 'SKU-1', qty: 2, unitPricePaisa: 100000, discountPaisa: 0, taxPaisa: 0, status: 'deducted', returnedQty: 0 }
        ]
      })
    };
    const service = new ShippingService(
      shipmentStub as any, ordersStub as any, {} as any, {} as any, {} as any, {} as any, {} as any, undefined
    );
    const pack = (await service.packList('t1', 'o1')) as any;
    assert.equal(pack.order_number, 'ORD-77');
    assert.equal(pack.shop, 'ClothMarket Shop');
    assert.equal(pack.customer.address, 'Lahore');
    assert.equal(pack.courier, 'tcs');
    assert.equal(pack.tracking_no, 'TRK-1');
    assert.equal(pack.items[0].sku, 'SKU-1');
    assert.equal(pack.items[0].qty, 2);
    assert.equal(pack.total_items, 2);
  });

  await check('migrate: lock timeout config, backoff, and 55P03 detection', () => {
    assert.equal(parseLockTimeoutMs(undefined), 3000);
    assert.equal(parseLockTimeoutMs('0'), 0); // 0 disables the timeout
    assert.equal(parseLockTimeoutMs('10000'), 10000);
    assert.throws(() => parseLockTimeoutMs('abc'), /MIGRATE_LOCK_TIMEOUT/);
    assert.throws(() => parseLockTimeoutMs('-5'), /MIGRATE_LOCK_TIMEOUT/);
    assert.throws(() => parseLockTimeoutMs('1e21'), /MIGRATE_LOCK_TIMEOUT/);
    assert.equal(parseLockRetries(undefined), 5);
    assert.equal(parseLockRetries('0'), 0);
    assert.equal(parseLockRetries('60'), 60);
    assert.throws(() => parseLockRetries('61'), /MIGRATE_LOCK_RETRIES/);
    assert.throws(() => parseLockRetries('2.5'), /MIGRATE_LOCK_RETRIES/);
    assert.equal(nextBackoffMs(0), 1000);
    assert.equal(nextBackoffMs(1), 2000);
    assert.equal(nextBackoffMs(10), 30000);
    assert.equal(isLockTimeoutError({ code: '55P03' }), true);
    assert.equal(isLockTimeoutError(new Error('deadlock')), false);
  });

  await check('migrate: splitSqlStatements keeps literals, comments, and DO bodies intact', () => {
    assert.deepEqual(splitSqlStatements('SELECT 1'), ['SELECT 1']);
    assert.deepEqual(splitSqlStatements('SELECT 1; SELECT 2;'), ['SELECT 1', 'SELECT 2']);
    assert.deepEqual(splitSqlStatements("INSERT INTO t VALUES ('a;b', 'it''s');"), [
      "INSERT INTO t VALUES ('a;b', 'it''s')"
    ]);
    assert.deepEqual(splitSqlStatements('-- line; comment\nSELECT 1; -- trailing; comment'), [
      '-- line; comment\nSELECT 1',
      '-- trailing; comment'
    ]);
    assert.deepEqual(splitSqlStatements('/* block; comment */ SELECT 1;'), [
      '/* block; comment */ SELECT 1'
    ]);
    const doBlock = splitSqlStatements(
      "DO $$\nDECLARE v boolean;\nBEGIN\n  IF v THEN\n    RAISE EXCEPTION 'x;y';\n  END IF;\nEND;\n$$;\nSELECT 2;"
    );
    assert.equal(doBlock.length, 2);
    assert.equal(doBlock[0].includes("RAISE EXCEPTION 'x;y'"), true);
    assert.equal(doBlock[1], 'SELECT 2');
    const dollarTagged = splitSqlStatements("DO $fn$ SELECT ';' $fn$; SELECT 3;");
    assert.equal(dollarTagged.length, 2);
    assert.equal(dollarTagged[0], "DO $fn$ SELECT ';' $fn$");
    assert.equal(dollarTagged[1], 'SELECT 3');
  });

  // 12d. DB-017 (Phase 2 item 2.26): the migration 047 file must satisfy the
  // DB-012 runner checks (runs without a database), and the service must map
  // the dispute unique-index violation to DISPUTE_EXISTS.
  await check('migrate: 047_reports_dispute_dedupe.sql complies with DB-012 discipline', () => {
    const sql = readFileSync(
      resolve(__dirname, '..', 'migrations', '047_reports_dispute_dedupe.sql'),
      'utf8'
    );
    assert.equal(isNonTransactional(sql), true);
    assert.deepEqual(nonTransactionalViolations(sql), []);
    assert.deepEqual(expandContractViolations(sql), []);
    assert.match(sql, /CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS reports_one_open_dispute_uniq/);
    assert.match(sql, /indisvalid/, 'invalid-index silent-skip guard present');
  });

  await check('storefront: dispute INSERT 23505 on reports_one_open_dispute_uniq maps to 409 DISPUTE_EXISTS', async () => {
    const fakeDs: any = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('FROM users')) return []; // resolveCallerIdentity lookup
        if (sql.includes('FROM reports')) return []; // dedupe SELECT fast path
        throw { driverError: { code: '23505', constraint: 'reports_one_open_dispute_uniq', detail: 'Key (tenant_id, target_type, target_id, coalesce)=(...) already exists.' } };
      }
    };
    const svc = new StorefrontService(
      {} as any,
      { findOrderPublic: async () => ({ id: 'o-1', tenantId: '11111111-1111-4111-8111-111111111111', number: 'ORD-2026-000001', status: 'delivered' }) } as any,
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      fakeDs
    );
    await assert.rejects(
      () => svc.createDispute({ orderNumber: 'ORD-2026-000001', reason: 'Not as described', phone: '03001234567' }),
      (err: unknown) =>
        err instanceof HttpException &&
        err.getStatus() === 409 &&
        (err.getResponse() as { code?: string }).code === 'DISPUTE_EXISTS'
    );
  });

  await check('storefront: unrelated 23505 is rethrown, not mapped', async () => {
    const boom = { driverError: { code: '23505', constraint: 'reports_pkey' } };
    const fakeDs: any = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('FROM users')) return [];
        if (sql.includes('FROM reports')) return [];
        throw boom;
      }
    };
    const svc = new StorefrontService(
      {} as any,
      { findOrderPublic: async () => ({ id: 'o-1', tenantId: '11111111-1111-4111-8111-111111111111', number: 'ORD-2026-000001', status: 'delivered' }) } as any,
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      fakeDs
    );
    await assert.rejects(
      () => svc.createDispute({ orderNumber: 'ORD-2026-000001', reason: 'x', phone: '03001234567' }),
      (err: unknown) => err === boom
    );
  });

  // 12e. cs-07: checkout DTO requires customer.address with min 3 chars.
  {
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const { StorefrontCheckoutDto } = await import('../src/modules/storefront/dto/storefront.dto');

    await check('cs-07: DTO rejects missing address', async () => {
      const dto = plainToInstance(StorefrontCheckoutDto, {
        customer: { name: 'A', phone: '03001234567' },
        payment: 'cod',
        items: [{ variantId: '00000000-0000-4000-8000-000000000000', qty: 1 }]
      });
      const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
      assert.ok(errors.some((e) => e.property === 'customer' && e.children?.some((c) => c.property === 'address')));
    });
    await check('cs-07: DTO rejects 2-char address', async () => {
      const dto = plainToInstance(StorefrontCheckoutDto, {
        customer: { name: 'A', phone: '03001234567', address: 'ab' },
        payment: 'cod',
        items: [{ variantId: '00000000-0000-4000-8000-000000000000', qty: 1 }]
      });
      const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
      assert.ok(errors.some((e) => e.property === 'customer' && e.children?.some((c) => c.property === 'address' && c.constraints?.minLength)));
    });
    await check('cs-07: DTO accepts 3-char address', async () => {
      const dto = plainToInstance(StorefrontCheckoutDto, {
        customer: { name: 'A', phone: '03001234567', address: 'abc' },
        payment: 'cod',
        items: [{ variantId: '00000000-0000-4000-8000-000000000000', qty: 1 }]
      });
      assert.equal((await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).length, 0);
    });

    // cms-012 (4.24): cart quote + expected-total DTOs.
    const { StorefrontCartQuoteDto } = await import('../src/modules/storefront/dto/storefront.dto');
    await check('cms-012: cart quote DTO rejects empty items', async () => {
      const dto = plainToInstance(StorefrontCartQuoteDto, { items: [] });
      const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
      assert.ok(errors.some((e) => e.property === 'items'));
    });
    await check('cms-012: cart quote DTO accepts items + zone_id', async () => {
      const dto = plainToInstance(StorefrontCartQuoteDto, {
        items: [{ variantId: '00000000-0000-4000-8000-000000000000', qty: 1 }],
        zone_id: 'z'
      });
      assert.equal((await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).length, 0);
    });
    await check('cms-012: checkout DTO accepts expected_total_paisa, rejects negative', async () => {
      const base = {
        customer: { name: 'A', phone: '03001234567', address: 'abc' },
        payment: 'cod',
        items: [{ variantId: '00000000-0000-4000-8000-000000000000', qty: 1 }]
      };
      const ok = plainToInstance(StorefrontCheckoutDto, { ...base, expected_total_paisa: 50000 });
      assert.equal((await validate(ok, { whitelist: true, forbidNonWhitelisted: true })).length, 0);
      const bad = plainToInstance(StorefrontCheckoutDto, { ...base, expected_total_paisa: -1 });
      const errors = await validate(bad, { whitelist: true, forbidNonWhitelisted: true });
      assert.ok(errors.some((e) => e.property === 'expected_total_paisa'));
    });
    // PERF-009/022: marketplace search query DTO (keyset + max_price).
    const { MarketplaceSearchQueryDto } = await import('../src/modules/storefront/dto/storefront.dto');
    await check('marketplace search DTO accepts q/city/max_price/page_size/before/before_id', async () => {
      const dto = plainToInstance(MarketplaceSearchQueryDto, {
        q: 'Lawn',
        city: 'Lahore',
        max_price: '200000',
        page_size: '3',
        before: '2026-11-29T12:00:00.123456Z',
        before_id: '00000000-0000-4000-8000-000000000000'
      });
      assert.equal((await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).length, 0);
      assert.equal(dto.page_size, 3, 'page_size transformed to number');
    });
    await check('marketplace search DTO rejects float max_price and invalid cursor', async () => {
      const bad = plainToInstance(MarketplaceSearchQueryDto, { max_price: '1.5' });
      let errors = await validate(bad, { whitelist: true, forbidNonWhitelisted: true });
      assert.ok(errors.some((e) => e.property === 'max_price'));
      const badCursor = plainToInstance(MarketplaceSearchQueryDto, { before: 'not-a-date' });
      errors = await validate(badCursor, { whitelist: true, forbidNonWhitelisted: true });
      assert.ok(errors.some((e) => e.property === 'before'));
    });
  }

  // 12. Fail-closed DATABASE_URL boot (DEV-002)
  const withDbEnv = (setup: () => void, fn: () => void) => {
    const keys = ['NODE_ENV', 'DATABASE_URL', 'ALLOW_IN_MEMORY_DB'] as const;
    const prev: Record<string, string | undefined> = {};
    for (const k of keys) prev[k] = process.env[k];
    try {
      setup();
      fn();
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };

  await check('forRoot throws outside dev/test when DATABASE_URL is unset', () => {
    withDbEnv(() => {
      process.env.NODE_ENV = 'production';
      delete process.env.DATABASE_URL;
      delete process.env.ALLOW_IN_MEMORY_DB;
    }, () => {
      assert.throws(() => DatabaseModule.forRoot(), /DATABASE_URL is required/);
    });
  });

  await check('forRoot defaults to fail-closed when NODE_ENV is unset', () => {
    withDbEnv(() => {
      delete process.env.NODE_ENV;
      delete process.env.DATABASE_URL;
      delete process.env.ALLOW_IN_MEMORY_DB;
    }, () => {
      assert.throws(() => DatabaseModule.forRoot(), /DATABASE_URL is required/);
    });
  });

  await check('forRoot honours ALLOW_IN_MEMORY_DB=true in a non-dev mode', () => {
    withDbEnv(() => {
      process.env.NODE_ENV = 'production';
      delete process.env.DATABASE_URL;
      process.env.ALLOW_IN_MEMORY_DB = 'true';
    }, () => {
      const mod = DatabaseModule.forRoot();
      assert.equal(mod.module, DatabaseModule);
      assert.equal(mod.imports, undefined);
    });
  });

  await check('forRoot ignores ALLOW_IN_MEMORY_DB values other than "true"', () => {
    withDbEnv(() => {
      process.env.NODE_ENV = 'production';
      delete process.env.DATABASE_URL;
      process.env.ALLOW_IN_MEMORY_DB = '1';
    }, () => {
      assert.throws(() => DatabaseModule.forRoot(), /DATABASE_URL is required/);
    });
  });

  await check('forRoot rejects an unparseable DATABASE_URL outside dev/test', () => {
    withDbEnv(() => {
      process.env.NODE_ENV = 'production';
      process.env.DATABASE_URL = 'not a url';
      delete process.env.ALLOW_IN_MEMORY_DB;
    }, () => {
      assert.throws(() => DatabaseModule.forRoot(), /not a valid connection URL/);
    });
  });

  await check('forRoot builds the TypeORM module for a valid DATABASE_URL', () => {
    withDbEnv(() => {
      process.env.NODE_ENV = 'production';
      process.env.DATABASE_URL = 'postgres://u:p@localhost:5432/db';
      delete process.env.ALLOW_IN_MEMORY_DB;
    }, () => {
      const mod = DatabaseModule.forRoot();
      assert.equal(mod.module, DatabaseModule);
      assert.ok(mod.imports && mod.imports.length >= 1);
    });
  });

  // DB-003: with migration 033 the claim no longer increments attempts, so a
  // row claimed at attempts = 7 is on its 8th and final delivery attempt and
  // the give-up predicate must be attempts + 1 >= MAX_ATTEMPTS.
  await check('outbox worker gives up at attempts + 1 >= MAX_ATTEMPTS (DB-003)', async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const fakeDs = {
      query: async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [];
      }
    } as unknown as DataSource;
    const svc = new OutboxService(fakeDs);
    svc.registerHandler('boom', async () => {
      throw new Error('boom');
    });
    await (svc as unknown as { processBatch: (b: unknown[]) => Promise<void> }).processBatch([
      { id: 'e6', tenant_id: null, kind: 'boom', payload: {}, attempts: 6 },
      { id: 'e7', tenant_id: null, kind: 'boom', payload: {}, attempts: 7 },
      { id: 'e8', tenant_id: null, kind: 'boom', payload: {}, attempts: 8 }
    ]);
    const mark = (sql: string) => queries.filter((q) => q.sql.includes(sql));
    assert.equal(mark('outbox_mark_retry').length, 1);
    assert.deepEqual(mark('outbox_mark_retry')[0].params, ['e6', 160, 'boom']);
    assert.equal(mark('outbox_mark_failed').length, 2);
    assert.deepEqual(mark('outbox_mark_failed')[0].params, ['e7', 'boom']);
    assert.deepEqual(mark('outbox_mark_failed')[1].params, ['e8', 'boom']);
  });

  // PERF-005: the worker must claim only free semaphore capacity so a slow
  // receiver cannot accumulate unbounded in-flight deliveries.
  await check('outbox worker claims only free semaphore capacity (PERF-005)', async () => {
    const claimed: number[] = [];
    const pending = new Map<number, () => void>();
    let concurrent = 0;
    let peak = 0;
    const fakeDs = {
      transaction: async (
        fn: (em: { query: (sql: string, params?: unknown[]) => Promise<unknown[]> }) => Promise<unknown[]>
      ) =>
        fn({
          query: async (sql: string, params: unknown[] = []) => {
            if (sql.includes('outbox_claim_batch')) {
              claimed.push(params[0] as number);
              if (claimed.length === 1) {
                return Array.from({ length: params[0] as number }, (_, i) => ({
                  id: 'e' + i,
                  tenant_id: null,
                  kind: 'slow',
                  payload: {},
                  attempts: 0
                }));
              }
              return [];
            }
            return [];
          }
        }),
      query: async () => []
    } as unknown as DataSource;
    const svc = new OutboxService(fakeDs);
    svc.registerHandler('slow', async (e: OutboxEvent) => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      try {
        await new Promise<void>((r) => pending.set(Number(e.id.slice(1)), r));
      } finally {
        concurrent -= 1;
      }
    });
    const one = svc as unknown as {
      pollOnce: () => Promise<void>;
      activeDeliveries: number;
      inFlight: Set<Promise<void>>;
    };
    await one.pollOnce(); // free budget = MAX_CONCURRENT_DELIVERIES
    assert.equal(claimed[0], MAX_CONCURRENT_DELIVERIES);
    assert.equal(one.activeDeliveries, MAX_CONCURRENT_DELIVERIES);
    assert.equal(peak, MAX_CONCURRENT_DELIVERIES);
    await one.pollOnce(); // semaphore full: no claim attempted
    assert.equal(claimed.length, 1);
    pending.get(0)!(); // one handler settles
    // PERF-005: capped spin-wait so a decrement regression fails this test
    // instead of hanging the whole suite (the check harness has no timeout).
    let spins = 0;
    while ((one.activeDeliveries as number) !== MAX_CONCURRENT_DELIVERIES - 1 && spins < 200) {
      await new Promise((r) => setTimeout(r, 0));
      spins += 1;
    }
    assert.equal(one.activeDeliveries, MAX_CONCURRENT_DELIVERIES - 1);
    await one.pollOnce(); // claims exactly the one freed slot
    assert.equal(claimed[1], 1);
    for (const release of pending.values()) release();
    spins = 0;
    while (((one.activeDeliveries as number) !== 0 || one.inFlight.size !== 0) && spins < 200) {
      await new Promise((r) => setTimeout(r, 0));
      spins += 1;
    }
    assert.equal(one.activeDeliveries, 0); // every slot released, no leak
  });

  // SYS-PERF-012: an idle queue backs off exponentially (no claim transaction
  // every tick) and kick() resets the backoff so real work is immediate.
  await check('SYS-PERF-012: outbox idles with backoff and resets on kick', async () => {
    let txs = 0;
    const fakeDs = {
      transaction: async (
        fn: (em: { query: (sql: string, params?: unknown[]) => Promise<unknown[]> }) => Promise<unknown[]>
      ) => {
        txs += 1;
        return fn({ query: async () => [] });
      },
      query: async () => []
    } as unknown as DataSource;
    const svc = new OutboxService(fakeDs);
    const inner = svc as unknown as {
      pollOnce: () => Promise<void>;
      kick: () => void;
      nextClaimAt: number;
      idlePolls: number;
    };
    await inner.pollOnce(); // empty claim -> schedules backoff
    assert.equal(txs, 1);
    assert.ok(inner.nextClaimAt > Date.now(), 'idle backoff scheduled');
    await inner.pollOnce(); // still backing off -> NO claim transaction
    assert.equal(txs, 1, 'no claim transaction while idle');
    inner.kick(); // enqueue/settle resets + polls immediately
    let spins = 0;
    while (txs < 2 && spins < 200) {
      await new Promise((r) => setTimeout(r, 1));
      spins += 1;
    }
    assert.ok(txs >= 2, 'kick resets the backoff and polls');
  });

  // adm-08: dunning scheduler — env-gated timer, on-boot pass, audit actor, alerting.
  await check('dunning scheduler disabled by default: no timer, no pass', async () => {
    const prev = process.env.DUNNING_SCHEDULER_ENABLED;
    delete process.env.DUNNING_SCHEDULER_ENABLED;
    try {
      const auditEvents: unknown[] = [];
      const svc = new DunningSchedulerService(
        { runDunning: async () => ({ dunning: 0, suspended: 0 }) } as unknown as AdminService,
        { record: (e: unknown) => auditEvents.push(e) } as unknown as AuditService
      );
      svc.onApplicationBootstrap();
      svc.onApplicationShutdown();
      assert.equal(auditEvents.length, 0);
    } finally {
      if (prev !== undefined) process.env.DUNNING_SCHEDULER_ENABLED = prev;
    }
  });

  await check('dunning scheduler enabled: boot pass + interval cadence + audit actor system', async () => {
    const prevEnabled = process.env.DUNNING_SCHEDULER_ENABLED;
    const prevHours = process.env.DUNNING_SCHEDULER_INTERVAL_HOURS;
    const origSetInterval = global.setInterval;
    const origClearInterval = global.clearInterval;
    process.env.DUNNING_SCHEDULER_ENABLED = 'true';
    process.env.DUNNING_SCHEDULER_INTERVAL_HOURS = '6';
    let capturedCb: (() => void) | null = null;
    let capturedMs = 0;
    let cleared = false;
    try {
      (global as { setInterval: unknown }).setInterval = ((cb: () => void, ms: number) => {
        capturedCb = cb;
        capturedMs = ms;
        return { fake: true } as unknown as NodeJS.Timeout;
      }) as typeof setInterval;
      (global as { clearInterval: unknown }).clearInterval = (() => {
        cleared = true;
      }) as typeof clearInterval;
      const auditEvents: { action?: string; actor?: string; after?: Record<string, unknown> }[] = [];
      let passCalls = 0;
      const svc = new DunningSchedulerService(
        {
          runDunning: async () => {
            passCalls += 1;
            return { dunning: 2, suspended: 1 };
          }
        } as unknown as AdminService,
        { record: (e: { action?: string; actor?: string; after?: Record<string, unknown> }) => auditEvents.push(e) } as unknown as AuditService
      );
      svc.onApplicationBootstrap();
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(passCalls, 1); // on-boot catch-up pass ran
      assert.equal(capturedMs, 6 * 3600 * 1000);
      assert.ok(capturedCb);
      (capturedCb as () => void)(); // interval tick (closure assignment — TS cannot narrow)
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(passCalls, 2);
      assert.equal(auditEvents.length, 2);
      assert.equal(auditEvents[0].action, 'admin.billing.dunning_run');
      assert.equal(auditEvents[0].actor, 'system');
      assert.equal(auditEvents[0].after?.scheduled, true);
      svc.onApplicationShutdown();
      assert.equal(cleared, true);
    } finally {
      global.setInterval = origSetInterval;
      global.clearInterval = origClearInterval;
      if (prevEnabled === undefined) delete process.env.DUNNING_SCHEDULER_ENABLED;
      else process.env.DUNNING_SCHEDULER_ENABLED = prevEnabled;
      if (prevHours === undefined) delete process.env.DUNNING_SCHEDULER_INTERVAL_HOURS;
      else process.env.DUNNING_SCHEDULER_INTERVAL_HOURS = prevHours;
    }
  });

  await check('dunning scheduler: failing pass is logged, never throws; bad interval falls back to 24h', async () => {
    const prevEnabled = process.env.DUNNING_SCHEDULER_ENABLED;
    const prevHours = process.env.DUNNING_SCHEDULER_INTERVAL_HOURS;
    const origSetInterval = global.setInterval;
    const origError = console.error;
    const origWarn = console.warn;
    process.env.DUNNING_SCHEDULER_ENABLED = 'true';
    process.env.DUNNING_SCHEDULER_INTERVAL_HOURS = 'garbage';
    let capturedMs = 0;
    const errorLogs: string[] = [];
    const warnLogs: string[] = [];
    try {
      (global as { setInterval: unknown }).setInterval = ((_cb: () => void, ms: number) => {
        capturedMs = ms;
        return { fake: true } as unknown as NodeJS.Timeout;
      }) as typeof setInterval;
      console.error = (...args: unknown[]) => {
        errorLogs.push(args.map((a) => String(a)).join(' '));
      };
      console.warn = (msg: unknown) => {
        warnLogs.push(String(msg));
      };
      // DEV-011 (6.23): the scheduler now emits structured JSON lines
      // (logJson) instead of console.warn — capture both surfaces so the
      // content assertions below stay identical.
      const origStdoutWrite = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        const line = String(chunk);
        warnLogs.push(line);
        errorLogs.push(line);
        return true;
      }) as unknown as typeof process.stdout.write;
      const svc = new DunningSchedulerService(
        {
          runDunning: async () => {
            throw new Error('db down');
          }
        } as unknown as AdminService,
        { record: () => undefined } as unknown as AuditService
      );
      svc.onApplicationBootstrap();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(capturedMs, 24 * 3600 * 1000); // fallback interval
      assert.ok(warnLogs.some((w) => w.includes('invalid DUNNING_SCHEDULER_INTERVAL_HOURS')));
      assert.ok(errorLogs.some((e) => e.includes('db down'))); // alerting signal
      const result = await svc.runOnce(); // direct call must not throw
      assert.equal(result, null);
      process.stdout.write = origStdoutWrite;
    } finally {
      global.setInterval = origSetInterval;
      console.error = origError;
      console.warn = origWarn;
      if (prevEnabled === undefined) delete process.env.DUNNING_SCHEDULER_ENABLED;
      else process.env.DUNNING_SCHEDULER_ENABLED = prevEnabled;
      if (prevHours === undefined) delete process.env.DUNNING_SCHEDULER_INTERVAL_HOURS;
      else process.env.DUNNING_SCHEDULER_INTERVAL_HOURS = prevHours;
    }
  });

  // PERF-014 (4.11): cart pruner — env-gated timer, SECURITY DEFINER wrapper
  // call, single-flight, failure logging (house background-loop pattern).
  await check('cart pruner disabled by default: no timer, no query', async () => {
    const prev = process.env.CART_PRUNE_ENABLED;
    delete process.env.CART_PRUNE_ENABLED;
    try {
      let queryCalls = 0;
      const svc = new CartPrunerService({
        isInitialized: true,
        query: async () => {
          queryCalls += 1;
          return [];
        }
      } as unknown as DataSource);
      svc.onApplicationBootstrap();
      svc.onApplicationShutdown();
      assert.equal(queryCalls, 0);
    } finally {
      if (prev !== undefined) process.env.CART_PRUNE_ENABLED = prev;
    }
  });

  await check('cart pruner enabled: boot pass calls pos_expire_stale_carts, interval cadence, single-flight', async () => {
    const prevEnabled = process.env.CART_PRUNE_ENABLED;
    const prevInterval = process.env.CART_PRUNE_INTERVAL_HOURS;
    const prevMaxAge = process.env.CART_PRUNE_MAX_AGE_HOURS;
    const origSetInterval = global.setInterval;
    const origClearInterval = global.clearInterval;
    process.env.CART_PRUNE_ENABLED = 'true';
    process.env.CART_PRUNE_INTERVAL_HOURS = '6';
    process.env.CART_PRUNE_MAX_AGE_HOURS = '48';
    let capturedCb: (() => void) | null = null;
    let capturedMs = 0;
    let cleared = false;
    try {
      (global as { setInterval: unknown }).setInterval = ((cb: () => void, ms: number) => {
        capturedCb = cb;
        capturedMs = ms;
        return { fake: true } as unknown as NodeJS.Timeout;
      }) as typeof setInterval;
      (global as { clearInterval: unknown }).clearInterval = (() => {
        cleared = true;
      }) as typeof clearInterval;
      const calls: unknown[][] = [];
      const svc = new CartPrunerService({
        isInitialized: true,
        query: async (sql: string, params?: unknown[]) => {
          calls.push([sql, params]);
          return [{ expired: 3 }];
        }
      } as unknown as DataSource);
      svc.onApplicationBootstrap();
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(calls.length, 1);
      assert.equal(calls[0][0], 'SELECT pos_expire_stale_carts($1) AS expired');
      assert.deepEqual(calls[0][1], [48]);
      assert.equal(capturedMs, 6 * 3600 * 1000);
      assert.ok(capturedCb);
      // Single-flight: a pass already running returns 0 immediately.
      const inFlight = svc.runOnce();
      const concurrent = await svc.runOnce();
      assert.equal(concurrent, 0);
      const first = await inFlight;
      assert.equal(first, 3);
      (capturedCb as () => void)();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(calls.length, 3); // boot pass + explicit runOnce + interval tick
      svc.onApplicationShutdown();
      assert.equal(cleared, true);
    } finally {
      global.setInterval = origSetInterval;
      global.clearInterval = origClearInterval;
      if (prevEnabled === undefined) delete process.env.CART_PRUNE_ENABLED;
      else process.env.CART_PRUNE_ENABLED = prevEnabled;
      if (prevInterval === undefined) delete process.env.CART_PRUNE_INTERVAL_HOURS;
      else process.env.CART_PRUNE_INTERVAL_HOURS = prevInterval;
      if (prevMaxAge === undefined) delete process.env.CART_PRUNE_MAX_AGE_HOURS;
      else process.env.CART_PRUNE_MAX_AGE_HOURS = prevMaxAge;
    }
  });

  await check('cart pruner: failing pass logs a warning and returns 0; uninitialized DataSource is inert', async () => {
    const prevWarn = console.warn;
    const warnLogs: string[] = [];
    console.warn = (msg: unknown) => {
      warnLogs.push(String(msg));
    };
    // DEV-011 (6.23): the pruner now emits a structured JSON line (logJson) —
    // capture stdout too so the content assertion below stays identical.
    const prevStdoutWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      warnLogs.push(String(chunk));
      return true;
    }) as unknown as typeof process.stdout.write;
    try {
      const svc = new CartPrunerService({
        isInitialized: true,
        query: async () => {
          throw new Error('db down');
        }
      } as unknown as DataSource);
      assert.equal(await svc.runOnce(), 0);
      assert.ok(warnLogs.some((w) => w.includes('db down')));

      const cold = new CartPrunerService({
        isInitialized: false,
        query: async () => {
          throw new Error('must not run');
        }
      } as unknown as DataSource);
      assert.equal(await cold.runOnce(), 0);
      process.stdout.write = prevStdoutWrite;
    } finally {
      console.warn = prevWarn;
    }
  });

  // PERF-016 (4.13): notifications retention scheduler — env-gated timer,
  // on-boot pass, audit actor, alerting (mirrors the dunning tests above).
  await check('SEC-013: notification outbox payload carries only {notificationId, tenantId, lang} (no PII)', async () => {
    let captured: Record<string, unknown> | null = null;
    const em = {
      query: async (sql: string) => {
        if (sql.startsWith('SELECT set_config')) return [];
        if (sql.startsWith('INSERT INTO notifications')) return [{ id: 'notif-1' }];
        return [];
      }
    };
    const fakeDs = {
      transaction: async (cb: (m: unknown) => Promise<unknown>) => cb(em),
      isInitialized: true
    } as unknown as DataSource;
    const fakeOutbox = {
      registerHandler: () => {},
      enqueue: async (_em: unknown, _kind: string, _t: string | null, payload: Record<string, unknown>) => {
        captured = payload;
      },
      kick: () => {}
    } as unknown as OutboxService;
    const svc = new NotificationService(fakeDs, fakeOutbox, undefined);
    await svc.send({
      tenantId: '11111111-1111-4111-8111-111111111111',
      channel: 'sms',
      template: 'otp',
      recipient: '+923001234567',
      payload: { code: '123456' },
      lang: 'en'
    });
    const cap = captured as Record<string, unknown> | null;
    assert.ok(cap, 'outbox enqueue happened');
    assert.equal(cap.notificationId, 'notif-1');
    assert.equal(cap.tenantId, '11111111-1111-4111-8111-111111111111');
    assert.equal(cap.lang, 'en');
    assert.equal('recipient' in cap, false, 'no recipient (phone) in the outbox payload');
    assert.equal('template' in cap, false, 'no template in the outbox payload');
    assert.equal('payload' in cap, false, 'no message body in the outbox payload');
  });
  await check('notifications retention scheduler disabled by default: no timer, no query, no audit', async () => {
    const prev = process.env.NOTIFICATIONS_RETENTION_ENABLED;
    delete process.env.NOTIFICATIONS_RETENTION_ENABLED;
    try {
      const auditEvents: unknown[] = [];
      let queryCalls = 0;
      const svc = new NotificationsRetentionSchedulerService(
        { record: (e: unknown) => auditEvents.push(e) } as unknown as AuditService,
        { query: async () => { queryCalls += 1; return []; } } as unknown as DataSource
      );
      svc.onApplicationBootstrap();
      svc.onApplicationShutdown();
      assert.equal(auditEvents.length, 0);
      assert.equal(queryCalls, 0);
    } finally {
      if (prev !== undefined) process.env.NOTIFICATIONS_RETENTION_ENABLED = prev;
    }
  });

  await check('notifications retention scheduler enabled: boot pass + interval cadence + audit actor system', async () => {
    const prevEnabled = process.env.NOTIFICATIONS_RETENTION_ENABLED;
    const prevHours = process.env.NOTIFICATIONS_RETENTION_INTERVAL_HOURS;
    const origSetInterval = global.setInterval;
    const origClearInterval = global.clearInterval;
    process.env.NOTIFICATIONS_RETENTION_ENABLED = 'true';
    process.env.NOTIFICATIONS_RETENTION_INTERVAL_HOURS = '6';
    let capturedCb: (() => void) | null = null;
    let capturedMs = 0;
    let cleared = false;
    try {
      (global as { setInterval: unknown }).setInterval = ((cb: () => void, ms: number) => {
        capturedCb = cb;
        capturedMs = ms;
        return { fake: true } as unknown as NodeJS.Timeout;
      }) as typeof setInterval;
      (global as { clearInterval: unknown }).clearInterval = (() => {
        cleared = true;
      }) as typeof clearInterval;
      const auditEvents: { action?: string; actor?: string; after?: Record<string, unknown> }[] = [];
      const svc = new NotificationsRetentionSchedulerService(
        { record: (e: { action?: string; actor?: string; after?: Record<string, unknown> }) => auditEvents.push(e) } as unknown as AuditService,
        {
          query: async (sql: string) => {
            assert.equal(sql, 'SELECT prune_notifications()');
            return [{ prune_notifications: '3' }];
          }
        } as unknown as DataSource
      );
      svc.onApplicationBootstrap();
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(capturedMs, 6 * 3600 * 1000);
      assert.ok(capturedCb);
      (capturedCb as () => void)(); // interval tick
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(auditEvents.length, 2);
      assert.equal(auditEvents[0].action, 'notifications.retention_run');
      assert.equal(auditEvents[0].actor, 'system');
      assert.equal(auditEvents[0].after?.scheduled, true);
      assert.equal(auditEvents[0].after?.deleted, 3);
      svc.onApplicationShutdown();
      assert.equal(cleared, true);
    } finally {
      global.setInterval = origSetInterval;
      global.clearInterval = origClearInterval;
      if (prevEnabled === undefined) delete process.env.NOTIFICATIONS_RETENTION_ENABLED;
      else process.env.NOTIFICATIONS_RETENTION_ENABLED = prevEnabled;
      if (prevHours === undefined) delete process.env.NOTIFICATIONS_RETENTION_INTERVAL_HOURS;
      else process.env.NOTIFICATIONS_RETENTION_INTERVAL_HOURS = prevHours;
    }
  });

  await check('notifications retention scheduler: failing pass is logged, never throws; bad interval falls back to 24h', async () => {
    const prevEnabled = process.env.NOTIFICATIONS_RETENTION_ENABLED;
    const prevHours = process.env.NOTIFICATIONS_RETENTION_INTERVAL_HOURS;
    const origSetInterval = global.setInterval;
    const origError = console.error;
    const origWarn = console.warn;
    process.env.NOTIFICATIONS_RETENTION_ENABLED = 'true';
    process.env.NOTIFICATIONS_RETENTION_INTERVAL_HOURS = 'garbage';
    let capturedMs = 0;
    const errorLogs: string[] = [];
    const warnLogs: string[] = [];
    try {
      (global as { setInterval: unknown }).setInterval = ((_cb: () => void, ms: number) => {
        capturedMs = ms;
        return { fake: true } as unknown as NodeJS.Timeout;
      }) as typeof setInterval;
      console.error = (...args: unknown[]) => {
        errorLogs.push(args.map((a) => String(a)).join(' '));
      };
      console.warn = (msg: unknown) => {
        warnLogs.push(String(msg));
      };
      // SYS4-OPS-001: the failing pass now routes through
      // captureBackgroundError -> logJson (stdout) — capture that surface.
      const origStdoutWrite = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        const line = String(chunk);
        warnLogs.push(line);
        errorLogs.push(line);
        return true;
      }) as unknown as typeof process.stdout.write;
      const svc = new NotificationsRetentionSchedulerService(
        { record: () => undefined } as unknown as AuditService,
        {
          query: async () => {
            throw new Error('db down');
          }
        } as unknown as DataSource
      );
      svc.onApplicationBootstrap();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(capturedMs, 24 * 3600 * 1000); // fallback interval
      assert.ok(warnLogs.some((w) => w.includes('invalid NOTIFICATIONS_RETENTION_INTERVAL_HOURS')));
      assert.ok(errorLogs.some((e) => e.includes('db down')));
      const result = await svc.runOnce(); // direct call must not throw
      assert.equal(result, null);
      process.stdout.write = origStdoutWrite;
    } finally {
      global.setInterval = origSetInterval;
      console.error = origError;
      console.warn = origWarn;
      if (prevEnabled === undefined) delete process.env.NOTIFICATIONS_RETENTION_ENABLED;
      else process.env.NOTIFICATIONS_RETENTION_ENABLED = prevEnabled;
      if (prevHours === undefined) delete process.env.NOTIFICATIONS_RETENTION_INTERVAL_HOURS;
      else process.env.NOTIFICATIONS_RETENTION_INTERVAL_HOURS = prevHours;
    }
  });

  // DB-019 (4.21): retention scheduler — env-gated timer, on-boot pass, audit actor.
  await check('retention scheduler disabled by default: no timer, no pass', async () => {
    const prev = process.env.RETENTION_SCHEDULER_ENABLED;
    delete process.env.RETENTION_SCHEDULER_ENABLED;
    try {
      const auditEvents: unknown[] = [];
      let passCalls = 0;
      const svc = new RetentionSchedulerService(
        {
          runRetentionPass: async () => {
            passCalls += 1;
            return { outbox: 0, notifications: 0, audit: 0 };
          }
        } as unknown as AdminService,
        { record: (e: unknown) => auditEvents.push(e) } as unknown as AuditService
      );
      svc.onApplicationBootstrap();
      svc.onApplicationShutdown();
      assert.equal(auditEvents.length, 0);
      assert.equal(passCalls, 0);
    } finally {
      if (prev !== undefined) process.env.RETENTION_SCHEDULER_ENABLED = prev;
    }
  });

  await check('retention scheduler enabled: boot pass + interval cadence + audit actor system', async () => {
    const prevEnabled = process.env.RETENTION_SCHEDULER_ENABLED;
    const prevHours = process.env.RETENTION_SCHEDULER_INTERVAL_HOURS;
    const origSetInterval = global.setInterval;
    const origClearInterval = global.clearInterval;
    process.env.RETENTION_SCHEDULER_ENABLED = 'true';
    process.env.RETENTION_SCHEDULER_INTERVAL_HOURS = '6';
    let capturedCb: (() => void) | null = null;
    let capturedMs = 0;
    let cleared = false;
    try {
      (global as { setInterval: unknown }).setInterval = ((cb: () => void, ms: number) => {
        capturedCb = cb;
        capturedMs = ms;
        return { fake: true } as unknown as NodeJS.Timeout;
      }) as typeof setInterval;
      (global as { clearInterval: unknown }).clearInterval = (() => {
        cleared = true;
      }) as typeof clearInterval;
      const auditEvents: { action?: string; actor?: string; after?: Record<string, unknown> }[] = [];
      let passCalls = 0;
      const svc = new RetentionSchedulerService(
        {
          runRetentionPass: async () => {
            passCalls += 1;
            return { outbox: 2, notifications: 3, audit: 4 };
          }
        } as unknown as AdminService,
        { record: (e: { action?: string; actor?: string; after?: Record<string, unknown> }) => auditEvents.push(e) } as unknown as AuditService
      );
      svc.onApplicationBootstrap();
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(passCalls, 1); // on-boot catch-up pass ran
      assert.equal(capturedMs, 6 * 3600 * 1000);
      assert.ok(capturedCb);
      (capturedCb as () => void)(); // interval tick
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(passCalls, 2);
      assert.equal(auditEvents.length, 2);
      assert.equal(auditEvents[0].action, 'admin.maintenance.retention_pass');
      assert.equal(auditEvents[0].actor, 'system');
      assert.equal(auditEvents[0].after?.scheduled, true);
      svc.onApplicationShutdown();
      assert.equal(cleared, true);
    } finally {
      global.setInterval = origSetInterval;
      global.clearInterval = origClearInterval;
      if (prevEnabled === undefined) delete process.env.RETENTION_SCHEDULER_ENABLED;
      else process.env.RETENTION_SCHEDULER_ENABLED = prevEnabled;
      if (prevHours === undefined) delete process.env.RETENTION_SCHEDULER_INTERVAL_HOURS;
      else process.env.RETENTION_SCHEDULER_INTERVAL_HOURS = prevHours;
    }
  });

  await check('SYS2-DB-005: retention pass prunes terminal POS carts (90-day window)', async () => {
    const { AdminAuditService } = await import('../src/modules/admin/admin-audit.service');
    const queries: string[] = [];
    const fakeDs = {
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.includes('pos_prune_terminal_carts')) return [{ n: '7' }];
        return [{ n: '0' }];
      }
    };
    const svc = new AdminAuditService(
      {} as never,
      { getPlatformSettingValue: async () => null } as never,
      fakeDs as never
    );
    const result = await svc.runRetentionPass();
    assert.ok(queries.some((q) => q.includes('SELECT pos_prune_terminal_carts() AS n')));
    assert.equal(result.carts, 7);
  });

  await check('SYS2-PERF-003/004: uploads are immutable-cached; customer list tiebreaker matches the 078 index', () => {
    const mainSrc = readFileSync(resolve(__dirname, '..', 'src', 'main.ts'), 'utf8');
    assert.ok(
      mainSrc.includes("res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')"),
      'the /uploads static handler sets an immutable Cache-Control header'
    );
    const custSrc = readFileSync(resolve(__dirname, '..', 'src', 'modules', 'customers', 'typeorm-customer.repository.ts'), 'utf8');
    assert.ok(
      /\.orderBy\('c\.totalSpentPaisa', 'DESC'\)\s*\n\s*\.addOrderBy\('c\.id', 'ASC'\)/.test(custSrc),
      'listCustomers requests (totalSpentPaisa DESC, id ASC) — the 078 index order'
    );
  });

  // DB-020 (4.22): sequence allocation happens at document insert, after stock locks.
  await check('DB-020: POS checkout allocates the order number at document insert, after stock locks', async () => {
    const events: string[] = [];
    class RecordingOrders extends InMemoryOrdersRepository {
      async nextNumber(tenantId: string, prefix: string): Promise<string> {
        events.push('nextNumber:' + prefix);
        return super.nextNumber(tenantId, prefix);
      }
    }
    class RecordingCatalog extends InMemoryCatalogRepository {
      async adjustStock(
        tenantId: string,
        variantId: string,
        delta: number,
        reason: string,
        note: string | undefined,
        staffId: string,
        allowNegative?: boolean
      ): Promise<Awaited<ReturnType<InMemoryCatalogRepository['adjustStock']>>> {
        events.push('adjustStock');
        return super.adjustStock(tenantId, variantId, delta, reason, note, staffId, allowNegative);
      }
      // PERF-004: checkout now deduces stock through the batch path.
      async adjustStocks(
        tenantId: string,
        deltas: { variantId: string; delta: number; reason: string; note?: string }[],
        staffId: string
      ): Promise<void> {
        events.push('adjustStocks');
        return super.adjustStocks(tenantId, deltas, staffId);
      }
    }
    const T = '00000000-0000-4000-8000-00000000c2e1';
    const catalog = new RecordingCatalog();
    const orders = new RecordingOrders();
    // ARCH-011 (6.4): the aggregate consumes the domain facades — the
    // recording repositories stay the seams the events are observed on.
    const catalogService = new CatalogService(catalog);
    const ordersService = new OrdersService(orders, catalog, new NoopUnitOfWork() as unknown as UnitOfWork);
    const svc = new PosService(
      catalog,
      orders,
      new NoopUnitOfWork() as unknown as UnitOfWork,
      catalogService,
      ordersService,
      { send: async () => undefined } as unknown as NotificationService,
      new InMemoryCustomerRepository(),
      new InMemoryLoyaltyRepository(),
      { dispatch: async () => undefined } as unknown as WebhooksService,
      {} as PinService,
      {} as RefundAccountingService
    );
    const seeded = await catalog.listProducts(T, {});
    const variant = seeded.data[0].variants.find((v) => v.stock > 0);
    assert.ok(variant, 'seeded variant with stock');
    const cart = await svc.openCart(T, 'db020-device', 'staff-1');
    await svc.addItem(T, cart.id, { variantId: variant!.id }, 1);
    const result = (await svc.checkout(
      T,
      cart.id,
      [{ method: 'cash', amountPaisa: variant!.pricePaisa }],
      undefined,
      undefined,
      'staff-1'
    )) as { order?: { number: string } };
    assert.ok(result.order?.number, 'order number allocated');
    const firstOrd = events.indexOf('nextNumber:ORD');
    const lastStock = events.lastIndexOf('adjustStocks');
    assert.ok(firstOrd !== -1 && lastStock !== -1, 'allocation/adjustStocks ran: ' + events.join(','));
    assert.ok(firstOrd > lastStock, `number allocated before stock locks: ${events.join(',')}`);
  });

  // loy-02: per-tenant loyalty config (rates, enabled, expiry).
  await check('loy-02: parseLoyaltyConfig defaults, partial merge, and validation', () => {
    const D = DEFAULT_LOYALTY_CONFIG;
    assert.deepEqual(parseLoyaltyConfig(undefined), D);
    assert.deepEqual(parseLoyaltyConfig(null), D);
    const partial = parseLoyaltyConfig({ earnDivisorPaisa: 500 });
    assert.equal(partial.earnDivisorPaisa, 500);
    assert.equal(partial.enabled, true);
    assert.equal(partial.paisaPerPoint, 100);
    assert.equal(partial.expiryDays, null);
    assert.throws(() => parseLoyaltyConfig('x'), /must be an object/);
    assert.throws(() => parseLoyaltyConfig([]), /must be an object/);
    assert.throws(() => parseLoyaltyConfig({ enabled: 1 }), /enabled must be a boolean/);
    assert.throws(() => parseLoyaltyConfig({ earnDivisorPaisa: 0 }), /earnDivisorPaisa/);
    assert.throws(() => parseLoyaltyConfig({ earnDivisorPaisa: -1 }), /earnDivisorPaisa/);
    assert.throws(() => parseLoyaltyConfig({ earnDivisorPaisa: 1.5 }), /earnDivisorPaisa/);
    assert.throws(() => parseLoyaltyConfig({ earnDivisorPaisa: 1000001 }), /earnDivisorPaisa/);
    assert.throws(() => parseLoyaltyConfig({ paisaPerPoint: 0 }), /paisaPerPoint/);
    assert.throws(() => parseLoyaltyConfig({ paisaPerPoint: 1.5 }), /paisaPerPoint/);
    assert.throws(() => parseLoyaltyConfig({ paisaPerPoint: 1000001 }), /paisaPerPoint/);
    assert.throws(() => parseLoyaltyConfig({ expiryDays: 0 }), /expiryDays/);
    assert.throws(() => parseLoyaltyConfig({ expiryDays: -3 }), /expiryDays/);
    assert.throws(() => parseLoyaltyConfig({ expiryDays: 1.5 }), /expiryDays/);
    assert.throws(() => parseLoyaltyConfig({ expiryDays: 3651 }), /expiryDays/);
    assert.equal(parseLoyaltyConfig({ expiryDays: null }).expiryDays, null);
    assert.equal(parseLoyaltyConfig({ expiryDays: 3650 }).expiryDays, 3650);
  });

  await check('loy-02: InMemoryLoyaltyRepository expiry, FIFO, disabled gate, and reversal semantics', async () => {
    const TENANT = '00000000-0000-4000-8000-00000000c2d3';
    let now = Date.parse('2026-01-01T00:00:00Z');
    const repo = new InMemoryLoyaltyRepository(() => now);

    // (a) default config: earn stamps remaining, never expires
    await repo.earn(TENANT, '03009999001', 10, 'earn_order');
    assert.equal(await repo.balance(TENANT, '03009999001'), 10);
    const h0 = await repo.history(TENANT, '03009999001');
    assert.equal(h0[0].remaining, 10);
    assert.equal(h0[0].expiresAt, undefined);

    // (b) expiryDays=2: balance drops to 0 after clock advance without any write
    const t2 = '00000000-0000-4000-8000-00000000c2d4';
    repo.setConfig(t2, { ...DEFAULT_LOYALTY_CONFIG, expiryDays: 2 });
    await repo.earn(t2, '03009999002', 10, 'earn_order');
    assert.equal(await repo.balance(t2, '03009999002'), 10);
    now += 3 * 86_400_000;
    assert.equal(await repo.balance(t2, '03009999002'), 0, 'expiry-aware read without a write');
    await repo.earn(t2, '03009999002', 5, 'earn_order');
    assert.equal(await repo.balance(t2, '03009999002'), 5);

    // (c) FIFO: earn batch 2 ten days later so its expiry differs; redeeming
    // consumes batch 1 first and redeemed points are never double-expired.
    const t3 = '00000000-0000-4000-8000-00000000c2d5';
    const start = Date.parse('2026-06-01T00:00:00Z');
    now = start;
    repo.setConfig(t3, { ...DEFAULT_LOYALTY_CONFIG, expiryDays: 30 });
    await repo.earn(t3, '03009999003', 10, 'earn_order');
    now = start + 10 * 86_400_000;
    await repo.earn(t3, '03009999003', 10, 'earn_order');
    assert.equal(await repo.redeem(t3, '03009999003', 15, 'redeem_order'), 5);
    const h3 = await repo.history(t3, '03009999003');
    const earns3 = h3.filter((e) => e.reason === 'earn_order');
    assert.equal(earns3[1].remaining, 0, 'first batch fully consumed');
    assert.equal(earns3[0].remaining, 5, 'second batch partially consumed');
    now = start + 31 * 86_400_000;
    assert.equal(await repo.balance(t3, '03009999003'), 5, 'batch 1 expired with remaining 0; batch 2 live');
    now = start + 41 * 86_400_000;
    assert.equal(await repo.balance(t3, '03009999003'), 0, 'batch 2 expires on its own day');

    // (d) clawback consumes FIFO
    const t4 = '00000000-0000-4000-8000-00000000c2d6';
    now = start;
    repo.setConfig(t4, { ...DEFAULT_LOYALTY_CONFIG, expiryDays: 1 });
    await repo.earn(t4, '03009999004', 10, 'earn_order');
    await repo.clawback(t4, '03009999004', 6, 'pos_return');
    assert.equal(await repo.balance(t4, '03009999004'), 4);
    now = start + 2 * 86_400_000;
    assert.equal(await repo.balance(t4, '03009999004'), 0, 'remaining 4 expired');

    // (e) disabled: earn no-op, redeem rejected
    const t5 = '00000000-0000-4000-8000-00000000c2d7';
    repo.setConfig(t5, { ...DEFAULT_LOYALTY_CONFIG, enabled: false });
    now = start;
    await repo.earn(t5, '03009999005', 10, 'earn_order');
    assert.equal(await repo.balance(t5, '03009999005'), 0, 'earn is a no-op while disabled');
    await assert.rejects(() => repo.redeem(t5, '03009999005', 1, 'redeem_order'), /LOYALTY_DISABLED/);

    // (f) reversal credits never expire
    const t6 = '00000000-0000-4000-8000-00000000c2d8';
    now = start;
    repo.setConfig(t6, { ...DEFAULT_LOYALTY_CONFIG, expiryDays: 1 });
    await repo.earn(t6, '03009999006', 10, 'earn_order');
    await repo.redeem(t6, '03009999006', 4, 'redeem_order');
    await repo.redeemReversal(t6, '03009999006', 4, 'ord-1');
    assert.equal(await repo.balance(t6, '03009999006'), 10);
    now = start + 2 * 86_400_000;
    assert.equal(await repo.balance(t6, '03009999006'), 4, 'reversal credit (4) never expires');
  });

  await check('ARCH-014: RefundAccountingService unifies online-return and POS return accounting', async () => {
    // (a) pure helpers.
    assert.equal(
      prorateLineRefundPaisa({ lineGrossPaisa: 100000, lineDiscountPaisa: 10000, lineTaxPaisa: 0, lineQty: 2, returnQty: 1 }),
      45000
    );
    assert.equal(clampRefundToPaid(40000, 45000), 40000, 'COD under-payment caps the refund');
    assert.equal(clampRefundToPaid(90000, 45000), 45000, 'fully paid order refunds the prorated amount');
    assert.equal(clampRefundToPaid(-1, 45000), 0, 'negative paid clamps to 0');

    const buildSvc = () => {
      const orders = new InMemoryOrdersRepository();
      const customers = new InMemoryCustomerRepository();
      const loyalty = new InMemoryLoyaltyRepository();
      const events: { event: string; payload: Record<string, unknown> }[] = [];
      const webhooks = {
        dispatch: async (_t: string, event: string, payload: Record<string, unknown>) => {
          events.push({ event, payload });
        }
      } as unknown as WebhooksService;
      // AUD-C4-011: observe the payments.status half of a full return.
      const refunded: { orderId: string; reason?: string }[] = [];
      const realMark = orders.markPaymentsRefunded?.bind(orders);
      orders.markPaymentsRefunded = async (tenantId: string, orderId: string, reason?: string) => {
        refunded.push({ orderId, reason });
        return realMark?.(tenantId, orderId);
      };
      const svc = new RefundAccountingService(orders, customers, loyalty, webhooks);
      return { orders, customers, loyalty, events, refunded, svc };
    };

    // (b) full return, prepaid-style paid order, points > 0 and redeemed > 0.
    // Review fix: seed EXTRA earn (15 pts total) before redeeming 5, because
    // InMemoryLoyaltyRepository.clawback clamps to the available balance —
    // with only the 10 pts from a 100000-paisa spend, the clawback history row
    // would record -5 instead of the proportional -10.
    {
      const TENANT = '00000000-0000-4000-8000-00000000a140b';
      const PHONE = '03001112223';
      const { orders, customers, loyalty, events, refunded, svc } = buildSvc();
      const orderId = '11111111-1111-4111-8111-111111111111';
      await customers.upsertByPhone(TENANT, { phone: PHONE, name: 'Test' });
      await customers.touchOnOrder(TENANT, PHONE, 100000);
      await loyalty.earn(TENANT, PHONE, 10, 'earn_order');
      await loyalty.earn(TENANT, PHONE, 5, 'earn_order');
      await loyalty.redeem(TENANT, PHONE, 5, 'redeem_order', orderId);
      const note = await svc.applyRefund({
        tenantId: TENANT,
        orderId,
        orderNumber: 'ORD-1',
        invoiceNumber: 'INV-1',
        amountPaisa: 100000,
        refundMethod: 'original',
        clawbackReason: 'return_refund',
        isFullReturn: true,
        customerPhone: PHONE,
        loyaltyRedeemedPaisa: 500
      });
      assert.ok(note.number.startsWith('CN-'), 'credit note number');
      assert.equal(note.amountPaisa, 100000);
      assert.equal(note.refundMethod, 'original');
      const cust = await customers.findByPhone(TENANT, PHONE);
      assert.equal(cust?.totalOrders, 0, 'full return decrements the order count');
      assert.equal(cust?.totalSpentPaisa, 0, 'full return reverses all recorded spend');
      const hist = await loyalty.history(TENANT, PHONE);
      const claw = hist.find((e) => e.reason === 'return_refund');
      assert.equal(claw?.delta, -10, 'clawback equals floor(100000 / earnDivisorPaisa) = 10');
      const rev = hist.find((e) => e.reason === 'redeem_reversal');
      assert.equal(rev?.delta, 5, 'redeemed 500 paisa credited back as 5 points');
      assert.equal(
        events.some((e) => e.event === 'order.refunded' && e.payload.order === 'ORD-1' && e.payload.amount_paisa === 100000),
        true,
        'refund webhook fires for online returns'
      );
      assert.deepEqual(
        refunded,
        [{ orderId, reason: 'return_refund' }],
        'AUD-C4-011: a full online return flips payments to refunded'
      );
    }

    // (c) partial return with redeemed > 0: clawback proportional, NO
    // redeem_reversal (canonical loy-01 — this is the POS behavior change).
    {
      const TENANT = '00000000-0000-4000-8000-00000000a140c';
      const PHONE = '03001112224';
      const { customers, loyalty, refunded, svc } = buildSvc();
      const orderId = '11111111-1111-4111-8111-111111111112';
      await customers.upsertByPhone(TENANT, { phone: PHONE, name: 'Test' });
      await customers.touchOnOrder(TENANT, PHONE, 100000);
      await loyalty.earn(TENANT, PHONE, 10, 'earn_order');
      await loyalty.earn(TENANT, PHONE, 5, 'earn_order');
      await loyalty.redeem(TENANT, PHONE, 5, 'redeem_order', orderId);
      await svc.applyRefund({
        tenantId: TENANT,
        orderId,
        orderNumber: 'ORD-2',
        invoiceNumber: 'INV-2',
        amountPaisa: 50000,
        refundMethod: 'cash',
        clawbackReason: 'pos_return',
        isFullReturn: false,
        customerPhone: PHONE,
        loyaltyRedeemedPaisa: 500
      });
      const hist = await loyalty.history(TENANT, PHONE);
      assert.equal(hist.find((e) => e.reason === 'pos_return')?.delta, -5, 'partial clawback is proportional');
      assert.equal(hist.some((e) => e.reason === 'redeem_reversal'), false, 'no redeem credit on a partial return');
      const cust = await customers.findByPhone(TENANT, PHONE);
      assert.equal(cust?.totalOrders, 1, 'partial return keeps the order count');
      assert.equal(cust?.totalSpentPaisa, 50000);
      assert.equal(refunded.length, 0, 'AUD-C4-011: a partial return leaves payments captured');
    }

    // (d) full return with a tiny refund (points == 0) and redeemed > 0:
    // redeemReversal STILL fires (closes the old POS skip-on-zero-points gap).
    {
      const TENANT = '00000000-0000-4000-8000-00000000a140d';
      const PHONE = '03001112225';
      const { customers, loyalty, svc } = buildSvc();
      const orderId = '11111111-1111-4111-8111-111111111113';
      await customers.upsertByPhone(TENANT, { phone: PHONE, name: 'Test' });
      await customers.touchOnOrder(TENANT, PHONE, 100000);
      await loyalty.earn(TENANT, PHONE, 10, 'earn_order');
      await loyalty.earn(TENANT, PHONE, 5, 'earn_order');
      await loyalty.redeem(TENANT, PHONE, 5, 'redeem_order', orderId);
      await svc.applyRefund({
        tenantId: TENANT,
        orderId,
        orderNumber: 'ORD-3',
        invoiceNumber: 'INV-3',
        amountPaisa: 5000,
        refundMethod: 'original',
        clawbackReason: 'return_refund',
        isFullReturn: true,
        customerPhone: PHONE,
        loyaltyRedeemedPaisa: 500
      });
      const hist = await loyalty.history(TENANT, PHONE);
      assert.equal(hist.some((e) => e.reason === 'return_refund'), false, 'zero-point refund skips clawback');
      assert.equal(hist.find((e) => e.reason === 'redeem_reversal')?.delta, 5, 'redeem credit still fires on a full return');
    }

    // (e) walk-in POS return without a customer phone: credit note + webhook
    // only, no spend reversal or loyalty corrections.
    {
      const TENANT = '00000000-0000-4000-8000-00000000a140e';
      const { customers, loyalty, events, refunded, svc } = buildSvc();
      const note = await svc.applyRefund({
        tenantId: TENANT,
        orderId: '11111111-1111-4111-8111-111111111114',
        orderNumber: 'ORD-4',
        invoiceNumber: 'INV-4',
        amountPaisa: 80000,
        refundMethod: 'cash',
        clawbackReason: 'pos_return',
        isFullReturn: true,
        customerPhone: undefined,
        loyaltyRedeemedPaisa: 0
      });
      assert.equal(note.amountPaisa, 80000);
      assert.equal((await customers.listCustomers(TENANT)).total, 0, 'no customer rows touched');
      assert.equal((await loyalty.history(TENANT, '03001112226')).length, 0, 'no loyalty ledger rows');
      assert.equal(events.filter((e) => e.event === 'order.refunded').length, 1, 'webhook fires for walk-in returns');
      assert.deepEqual(
        refunded,
        [{ orderId: '11111111-1111-4111-8111-111111111114', reason: 'pos_return' }],
        'AUD-C4-011: a full POS return flips payments to refunded'
      );
    }
  });

  await check('SYS2-backend-api-006: full reversals claw the persisted award; partial reverses stay proportional', async () => {
    const TENANT = '00000000-0000-4000-8000-00000000a6e1';
    const PHONE = '03001112255';
    const buildSvc = () => {
      const orders = new InMemoryOrdersRepository();
      const customers = new InMemoryCustomerRepository();
      const loyalty = new InMemoryLoyaltyRepository();
      const svc = new RefundAccountingService(
        orders,
        customers,
        loyalty,
        { dispatch: async () => undefined } as unknown as WebhooksService
      );
      return { orders, customers, loyalty, svc };
    };

    // FULL return: 25 points were awarded when the divisor was 40; the shop
    // later raises the divisor to 100 (current-rate math would claw only 10).
    {
      const { customers, loyalty, svc } = buildSvc();
      await customers.upsertByPhone(TENANT, { phone: PHONE, name: 'Award' });
      await customers.touchOnOrder(TENANT, PHONE, 100000);
      loyalty.setConfig(TENANT, { enabled: true, earnDivisorPaisa: 100, paisaPerPoint: 100, expiryDays: null });
      await loyalty.earn(TENANT, PHONE, 25, 'earn_order'); // awarded at the sale-time rate
      await svc.applyRefund({
        tenantId: TENANT,
        orderId: '11111111-1111-4111-8111-111111111161',
        orderNumber: 'ORD-AWARD',
        invoiceNumber: 'INV-AWARD',
        amountPaisa: 100000,
        refundMethod: 'original',
        clawbackReason: 'return_refund',
        isFullReturn: true,
        customerPhone: PHONE,
        loyaltyRedeemedPaisa: 0,
        loyaltyEarnedPoints: 25
      });
      const claw = (await loyalty.history(TENANT, PHONE)).find((e) => e.reason === 'return_refund');
      assert.equal(claw?.delta, -25, 'full return claws the persisted award, not floor(100000/100) = 10');
    }

    // PARTIAL return: no per-line earn record — proportional current-rate math
    // (the documented approximation) still applies.
    {
      const { customers, loyalty, svc } = buildSvc();
      await customers.upsertByPhone(TENANT, { phone: PHONE, name: 'Award' });
      await customers.touchOnOrder(TENANT, PHONE, 100000);
      loyalty.setConfig(TENANT, { enabled: true, earnDivisorPaisa: 100, paisaPerPoint: 100, expiryDays: null });
      await loyalty.earn(TENANT, PHONE, 25, 'earn_order');
      await svc.applyRefund({
        tenantId: TENANT,
        orderId: '11111111-1111-4111-8111-111111111162',
        orderNumber: 'ORD-AWARD2',
        invoiceNumber: 'INV-AWARD2',
        amountPaisa: 1000,
        refundMethod: 'original',
        clawbackReason: 'return_refund',
        isFullReturn: false,
        customerPhone: PHONE,
        loyaltyRedeemedPaisa: 0,
        loyaltyEarnedPoints: 25
      });
      const claw = (await loyalty.history(TENANT, PHONE)).find((e) => e.reason === 'return_refund');
      assert.equal(claw?.delta, -10, 'partial return claws floor(1000 / current divisor 100) = 10');
    }

    // Cancel/void helper: persisted award wins; legacy NULL falls back.
    const ordersRepo = new InMemoryOrdersRepository();
    const loyalty = new InMemoryLoyaltyRepository();
    const ordersSvc = new OrdersService(
      ordersRepo,
      new InMemoryCatalogRepository(),
      new NoopUnitOfWork() as unknown as UnitOfWork,
      new InMemoryCustomerRepository(),
      loyalty,
      undefined
    );
    const helper = (o: { loyaltyEarnedPoints?: number | null }, paisa: number) =>
      (ordersSvc as unknown as { earnedPointsToClawBack: (t: string, o: unknown, p: number) => Promise<number> })
        .earnedPointsToClawBack(TENANT, o, paisa);
    assert.equal(await helper({ loyaltyEarnedPoints: 25 }, 100000), 25, 'persisted exact');
    assert.equal(
      await helper({ loyaltyEarnedPoints: null }, 100000),
      10,
      'legacy fallback uses the default EARN_DIVISOR_PAISA (10000 paisa/point)'
    );
  });

  await check('AUD-C4-014: POS return request hash normalizes invoice casing so a re-typed re-entry replays', () => {
    const items = [{ variantId: 'v1', qty: 2, reason: 'damaged' }];
    const lower = posReturnRequestHash({ invoiceId: 'inv-001', items, refundMethod: 'cash' });
    const upper = posReturnRequestHash({ invoiceId: 'INV-001', items, refundMethod: 'cash' });
    const padded = posReturnRequestHash({ invoiceId: '  Inv-001  ', items, refundMethod: 'cash' });
    assert.equal(lower, upper, 'case differs but hash matches (replay, not 409)');
    assert.equal(lower, padded, 'surrounding whitespace is ignored');
    assert.notEqual(
      lower,
      posReturnRequestHash({ invoiceId: 'INV-001', items, refundMethod: 'original' }),
      'a real payload difference still changes the hash'
    );
    assert.notEqual(
      lower,
      posReturnRequestHash({ invoiceId: 'INV-002', items, refundMethod: 'cash' }),
      'a different invoice still changes the hash'
    );
  });

  await check('PERF-006: parseDbPoolConfig applies defaults, env overrides, rejects garbage', () => {
    assert.deepEqual(parseDbPoolConfig({}), {
      max: 20,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 60_000
    });
    assert.deepEqual(parseDbPoolConfig({ DB_POOL_MAX: '40', DB_STATEMENT_TIMEOUT_MS: '5000' }), {
      max: 40,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 5000,
      idle_in_transaction_session_timeout: 60_000
    });
    assert.throws(() => parseDbPoolConfig({ DB_POOL_MAX: 'abc' }), /DB_POOL_MAX must be a positive integer/);
    assert.throws(() => parseDbPoolConfig({ DB_POOL_IDLE_TIMEOUT_MS: '-5' }), /DB_POOL_IDLE_TIMEOUT_MS must be a positive integer/);
    assert.doesNotThrow(() => parseDbPoolConfig({ DB_POOL_MAX: '1' }));
  });

  // ---- qa-08 (6.10): pure pricing logic extracted from pos.service.ts ----
  await check('allocateChange deducts change from cash tenders in list order and drops zero rows (F-29)', () => {
    const payments = [
      { method: 'cash' as const, amountPaisa: 100000 },
      { method: 'cash' as const, amountPaisa: 50000 }
    ];
    assert.deepEqual(allocateChange(payments, 120000), [{ method: 'cash', amountPaisa: 30000 }]);
    assert.deepEqual(allocateChange(payments, 0), payments, 'no change keeps every tender');
    assert.deepEqual(allocateChange(payments, 150000), [], 'exact cover drops every zero row');
    assert.deepEqual(allocateChange([], 500), []);
  });

  await check('selectApplicableDiscount enforces BR-10 with the NaN-safe threshold parser (SEC-006)', () => {
    assert.equal(parseDiscountThresholdPercent(undefined), 20);
    assert.equal(parseDiscountThresholdPercent('25'), 25);
    assert.equal(parseDiscountThresholdPercent('NaN'), 20, 'malformed env fails closed to 20');
    assert.equal(parseDiscountThresholdPercent('-5'), 0);
    // percent: value must exceed the threshold
    assert.equal(selectApplicableDiscount({ type: 'percent', value: 15 }, 20, 999999), false);
    assert.equal(selectApplicableDiscount({ type: 'percent', value: 25 }, 20, 999999), true);
    // amount: compared against the threshold share of the subtotal
    assert.equal(selectApplicableDiscount({ type: 'amount', value: 20001 }, 20, 100000), true);
    assert.equal(selectApplicableDiscount({ type: 'amount', value: 20000 }, 20, 100000), false);
    assert.equal(selectApplicableDiscount({ type: 'amount', value: 999999 }, 20, 0), false, 'zero-subtotal cart can never exceed');
  });

  // ---- DEV-011 (6.23): request-id middleware + JSON logs + gated /metrics ----

  await check('request-id: echoes the client X-Request-Id and exposes it in the request context', () => {
    let sawId: string | undefined;
    const headers: Record<string, string> = {};
    const req: any = { headers: { 'x-request-id': 'req-abc-123' }, method: 'GET', originalUrl: '/api/v1/pos/carts' };
    const res: any = {
      statusCode: 200,
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
      on: () => undefined
    };
    requestIdMiddleware(req, res, () => {
      sawId = getRequestId();
    });
    assert.equal(sawId, 'req-abc-123');
    assert.equal(headers['X-Request-Id'], 'req-abc-123');
  });

  await check('request-id: mints and echoes a UUID when the header is missing or smuggled', () => {
    const seen: string[] = [];
    const run = (rawHeader: unknown) => {
      const headers: Record<string, string> = {};
      const req: any = { headers: rawHeader === undefined ? {} : { 'x-request-id': rawHeader }, method: 'POST', originalUrl: '/api/v1/s/demo/checkout' };
      const res: any = {
        statusCode: 0,
        setHeader: (name: string, value: string) => {
          headers[name] = value;
        },
        on: () => undefined
      };
      requestIdMiddleware(req, res, () => {
        seen.push(getRequestId() ?? '');
        seen.push(headers['X-Request-Id'] ?? '');
      });
    };
    run(undefined);
    run('a,b');
    run('evil\r\nSet-Cookie: x');
    assert.equal(seen.length, 6, 'three runs each recorded context + header');
    for (const id of seen) {
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'fresh UUID minted: ' + id);
    }
    // The context id and the echoed header are the same string per request —
    // one fresh UUID per run, three runs, three unique ids.
    assert.equal(new Set(seen).size, 3, 'every request gets its own id');
    assert.equal(seen[0], seen[1]);
    assert.equal(seen[2], seen[3]);
    assert.equal(seen[4], seen[5]);
  });

  await check('metrics: counters increment on finish with route normalization and 4xx/5xx classification', () => {
    const before = getMetricsSnapshot();
    const finish = (method: string, path: string, code: number) => requestFinished(method, path, code);
    finish('GET', '/api/v1/health', 200);
    finish('POST', '/api/v1/pos/carts/00000000-0000-4000-8000-00000000c2e1/checkout', 409);
    finish('POST', '/api/v1/pos/carts/00000000-0000-4000-8000-00000000c2e1/checkout?x=1', 201);
    finish('GET', '/api/v1/orders/123', 500);
    const after = getMetricsSnapshot();
    assert.equal(after.requestsTotal - before.requestsTotal, 4);
    assert.equal(after.status4xx - before.status4xx, 1);
    assert.equal(after.status5xx - before.status5xx, 1);
    const routeCount = after.byRoute['POST /api/v1/pos/carts/:id/checkout'] ?? 0;
    const beforeRoute = before.byRoute['POST /api/v1/pos/carts/:id/checkout'] ?? 0;
    assert.equal(routeCount - beforeRoute, 2, 'uuid ids and query strings normalize into one route series');
    const orderRouteCount = after.byRoute['GET /api/v1/orders/:id'] ?? 0;
    const orderRouteBefore = before.byRoute['GET /api/v1/orders/:id'] ?? 0;
    assert.equal(orderRouteCount - orderRouteBefore, 1, 'numeric segments normalize too');
  });

  await check('AUD-C3-030/032: /s/<slug>, doc-number prefixes and by-token ids collapse to one metrics series', () => {
    const before = getMetricsSnapshot();
    const token = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; // 32 hex -> md5 segment
    requestFinished('GET', '/api/v1/s/random-slug-a1/products', 404);
    requestFinished('GET', '/api/v1/s/random-slug-a1/zones', 404);
    requestFinished('GET', '/api/v1/s/another-shop/checkout', 404);
    requestFinished('GET', '/api/v1/s/demo-shop/products', 404);
    requestFinished('GET', '/api/v1/track/ACME-2026-000123', 404);
    requestFinished('GET', '/api/v1/track/ZZ-2026-000999', 404);
    requestFinished('GET', '/api/v1/track/by-token/' + token, 404);
    const after = getMetricsSnapshot();
    const delta = (route: string): number => (after.byRoute[route] ?? 0) - (before.byRoute[route] ?? 0);
    assert.equal(delta('GET /api/v1/s/:slug/products'), 2, 'slug rows normalize to one products series');
    assert.equal(delta('GET /api/v1/s/:slug/zones'), 1);
    assert.equal(delta('GET /api/v1/s/:slug/checkout'), 1);
    assert.equal(delta('GET /api/v1/track/:id'), 2, 'arbitrary uppercase prefixes collapse (tenant invoice_prefix covered)');
    assert.equal(delta('GET /api/v1/track/by-token/:id'), 1, 'md5 token collapses');
    for (const route of Object.keys(after.byRoute)) {
      assert.ok(
        !route.includes('random-slug-a1') &&
          !route.includes('another-shop') &&
          !route.includes('demo-shop') &&
          !route.includes('ACME-2026') &&
          !route.includes('ZZ-2026') &&
          !route.includes(token),
        'raw identifier leaked into a metrics route key: ' + route
      );
    }
  });

  await check('AUD-C4-028: percent-encoded and unicode slug variants collapse to one /s/:slug series', () => {
    const routes = [
      '/api/v1/s/demo%2dshop/products',
      '/api/v1/s/demo%20shop/products',
      '/api/v1/s/d%C3%A9mo/products',
      '/api/v1/s/demo-shop%2Fextra/products'
    ];
    const before = getMetricsSnapshot();
    for (const r of routes) requestFinished('GET', r, 404);
    const after = getMetricsSnapshot();
    const delta =
      (after.byRoute['GET /api/v1/s/:slug/products'] ?? 0) -
      (before.byRoute['GET /api/v1/s/:slug/products'] ?? 0);
    assert.equal(delta, routes.length, 'every encoded slug variant shares the collapsed series');
    for (const route of Object.keys(after.byRoute)) {
      assert.ok(
        !/%2d|%2D|%20|%C3|%2F/i.test(route),
        'encoded/unicode slug segment leaked into a metrics route key: ' + route
      );
    }
  });

  await check('AUD-C5-008: slug position matches case-insensitively and after decoding', () => {
    const routes = ['/api/v1/S/x/products', '/api/v1/%73/x/products', '/api/v1/s/%2Fetc'];
    const before = getMetricsSnapshot();
    for (const r of routes) requestFinished('GET', r, 404);
    const after = getMetricsSnapshot();
    const delta =
      (after.byRoute['GET /api/v1/S/:slug/products'] ?? 0) -
      (before.byRoute['GET /api/v1/S/:slug/products'] ?? 0);
    assert.equal(delta, 1, 'capital-S form collapses to the S/:slug series');
    const deltaLower =
      (after.byRoute['GET /api/v1/s/:slug/products'] ?? 0) -
      (before.byRoute['GET /api/v1/s/:slug/products'] ?? 0);
    assert.equal(deltaLower, 1, 'encoded-s form collapses to the decoded s/:slug series');
    const deltaEncodedSlash =
      (after.byRoute['GET /api/v1/s/:slug'] ?? 0) -
      (before.byRoute['GET /api/v1/s/:slug'] ?? 0);
    assert.equal(deltaEncodedSlash, 1, 'encoded-slash slug collapses');
  });

  await check('AUD-C5-007: byRoute is capped at 1000 series with a catch-all', () => {
    for (let i = 0; i < 1050; i++) {
      requestFinished('GET', '/api/v1/odd/' + i + '/free-form-' + i, 404);
    }
    const snap = getMetricsSnapshot();
    const keys = Object.keys(snap.byRoute);
    assert.ok(keys.length <= 1001, 'series count capped (was ' + keys.length + ')');
    assert.ok(keys.includes('<other>'), 'overflow folds into <other>');
    assert.ok((snap.byRoute['<other>'] ?? 0) >= 50, 'catch-all accumulated the overflow');
  });

  await check('AUD-C2-036/032/C4-027: ProblemFilter masks the by-token capability on every prefix and strips the query string', () => {
    const filter = new ProblemFilter();
    const token = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const res = {
      status: () => res,
      setHeader: () => res,
      json: () => res
    };
    // AUD-C4-027: the mask is prefix-agnostic — /returns/by-token must be
    // scrubbed exactly like /track/by-token (same capability token).
    for (const prefix of ['/api/v1/track/by-token/', '/api/v1/returns/by-token/']) {
      let logged = '';
      const original = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        logged += chunk.toString();
        return true;
      }) as unknown as typeof process.stdout.write;
      const host = {
        switchToHttp: () => ({
          getResponse: () => res,
          getRequest: () => ({ method: 'GET', originalUrl: prefix + token + '?phone=03001234567' })
        })
      } as unknown as ArgumentsHost;
      try {
        filter.catch(new Error('boom'), host);
      } finally {
        process.stdout.write = original;
      }
      assert.ok(logged.includes('/by-token/:token'), 'token path segment masked for ' + prefix + ': ' + logged);
      assert.ok(!logged.includes(token), 'raw tracking capability must never reach logs: ' + prefix);
      assert.ok(!logged.includes('03001234567') && !logged.includes('?phone='), 'query string stripped from logged URL');
    }
  });

  // SYS-TST-002: the ratchet tracks src/common/<area>/, src/database/ and the
  // root bootstrap files too — not just src/modules/*/.
  await check('SYS-TST-002: coverage ratchet covers common areas, database and root files', () => {
    const nonModule = nonModulePatterns();
    assert.ok(nonModule.includes('common/tenant/'), 'common/tenant/ ratcheted');
    assert.ok(nonModule.includes('common/refunds/'), 'common/refunds/ ratcheted');
    assert.ok(nonModule.includes('common/audit/'), 'common/audit/ ratcheted');
    assert.ok(nonModule.includes('database/'), 'database/ ratcheted');
    assert.ok(nonModule.includes('src/main.ts') && nonModule.includes('src/app.module.ts'), 'root files ratcheted');
    const expected = expectedPatterns();
    assert.ok(expected.some((p) => p.startsWith('modules/')), 'module patterns still included');
    assert.deepEqual(missingPatterns(['modules/pos/', 'common/tenant/'], ['modules/pos/']), ['common/tenant/']);
    assert.deepEqual(missingPatterns(['modules/pos/'], ['modules/pos/']), []);
  });

  // SYS-TST-003: the TypeORM persistence layer gets its own instrumented floor.
  await check('SYS-TST-003: TypeORM coverage ratchet summarizes and enforces per-file floors', () => {
    const summary = {
      total: {},
      'C:/x/src/modules/orders/typeorm-orders.repository.ts': {
        lines: { covered: 50, total: 100, pct: 50 },
        functions: { covered: 4, total: 10, pct: 40 }
      },
      'C:/x/src/modules/catalog/typeorm-catalog.repository.ts': {
        lines: { covered: 30, total: 100, pct: 30 },
        functions: { covered: 1, total: 10, pct: 10 }
      },
      // A non-TypeORM file must be ignored.
      'C:/x/src/modules/orders/in-memory-orders.repository.ts': {
        lines: { covered: 0, total: 1, pct: 0 },
        functions: { covered: 0, total: 1, pct: 0 }
      }
    };
    const fresh = summarizeTypeorm(summary);
    assert.deepEqual(Object.keys(fresh).sort(), [
      'catalog/typeorm-catalog.repository.ts',
      'orders/typeorm-orders.repository.ts'
    ]);
    const baseline = {
      note: '',
      generated: '',
      tolerance: 3,
      patterns: {
        'orders/typeorm-orders.repository.ts': { lines: 50, functions: 40 },
        'catalog/typeorm-catalog.repository.ts': { lines: 30, functions: 10 }
      }
    };
    assert.deepEqual(ratchetTypeorm(fresh, baseline), [], 'floors met');
    const dropped = summarizeTypeorm({
      ...summary,
      'C:/x/src/modules/orders/typeorm-orders.repository.ts': {
        lines: { covered: 40, total: 100, pct: 40 },
        functions: { covered: 3, total: 10, pct: 30 }
      }
    });
    assert.ok(ratchetTypeorm(dropped, baseline).some((f) => /orders\/typeorm-orders/.test(f)), 'drop beyond tolerance fails');
    assert.ok(
      ratchetTypeorm({ 'orders/typeorm-orders.repository.ts': fresh['orders/typeorm-orders.repository.ts'] }, baseline).some((f) =>
        /catalog\/typeorm-catalog/.test(f)
      ),
      'missing required repo fails'
    );
    // SYS3-TST-001: a typeorm repo present in the fresh summary but absent from
    // the baseline must fail — no silent 0-floor auto-exemption for new SQL repos.
    const withNewRepo = summarizeTypeorm({
      ...summary,
      'C:/x/src/modules/returns/typeorm-returns.repository.ts': {
        lines: { covered: 0, total: 40, pct: 0 },
        functions: { covered: 0, total: 4, pct: 0 }
      }
    });
    assert.ok(
      ratchetTypeorm(withNewRepo, baseline).some((f) => /returns\/typeorm-returns/.test(f)),
      'new typeorm repo absent from baseline fails'
    );
    // ...and --update refuses a 0% lines floor only for repos with real source.
    assert.deepEqual(
      zeroFloorTypeormRefusals(
        {
          'orders/typeorm-orders.repository.ts': { lines: 0, functions: 0 },
          'empty/typeorm-empty.repository.ts': { lines: 0, functions: 0 }
        },
        (key) => key.startsWith('orders/')
      ),
      ['orders/typeorm-orders.repository.ts'],
      '0% floor refused only for non-empty source repos'
    );
  });

  await check('AUD-C3-033: coverage ratchet refuses summary drift and unregistered modules', () => {
    // Every src/modules/<name>/ must have a baseline pattern.
    assert.deepEqual(missingModulePatterns(['pos', 'rewards'], ['modules/pos/']), ['rewards']);
    assert.deepEqual(missingModulePatterns(['pos'], ['modules/pos/']), []);
    assert.equal(patternForModule('pos'), 'modules/pos/');
    // Cross-platform drift: a summary that matched almost nothing is refused.
    assert.equal(countSummaryFiles({ total: {}, 'a.ts': {}, 'b.ts': {} } as never), 2);
    // Zero-floor guard: a NEW module with source files at 0% is refused...
    assert.deepEqual(
      zeroFloorRefusals({
        patterns: ['modules/pos/', 'modules/rewards/', 'modules/empty/'],
        fresh: {
          'modules/pos/': { lines: 40, functions: 50 },
          'modules/rewards/': { lines: 0, functions: 0 },
          'modules/empty/': { lines: 0, functions: 0 }
        },
        previous: { 'modules/pos/': { lines: 30, functions: 40 } },
        hasSourceFiles: (p) => p !== 'modules/empty/'
      }),
      ['modules/rewards/'],
      'new module with source but 0 coverage refused'
    );
    // ...and a pattern that previously had coverage cannot be zeroed either
    // (--force is the caller's explicit bypass of exactly this list).
    assert.deepEqual(
      zeroFloorRefusals({
        patterns: ['modules/pos/'],
        fresh: { 'modules/pos/': { lines: 0, functions: 0 } },
        previous: { 'modules/pos/': { lines: 30, functions: 40 } },
        hasSourceFiles: () => false
      }),
      ['modules/pos/']
    );
    // summarizeByPattern + ratchetCoverage sanity (the ratchet compares pct floors).
    const summary = {
      total: { lines: { covered: 0, total: 0, pct: 0 }, functions: { covered: 0, total: 0, pct: 0 } },
      'C:/x/src/modules/pos/a.ts': {
        lines: { covered: 8, total: 10, pct: 80 },
        functions: { covered: 1, total: 2, pct: 50 }
      }
    } as never;
    const pats = summarizeByPattern(summary, ['modules/pos/']);
    assert.deepEqual(pats['modules/pos/'], { lines: 80, functions: 50 });
    const ratchet = ratchetCoverage(pats, {
      note: '', generated: '',
      patterns: { 'modules/pos/': { lines: 90, functions: 50 } }
    });
    assert.equal(ratchet.ok, false);
    assert.match(ratchet.failures.join(' '), /lines dropped 80% < floor 90%/);
  });

  // SYS3-TST-003: critical-path minimums fail until each module reaches its
  // target, instead of only ratcheting the current (low) anti-regression floor.
  await check('SYS3-TST-003: critical-path minimums fail below target and pass at/above target', () => {
    const critical = {
      'common/tenant/': { lines: 80, functions: 80 },
      'modules/orders/': { lines: 70, functions: 70 }
    };
    assert.deepEqual(
      ratchetCriticalMinimums(
        { 'common/tenant/': { lines: 43, functions: 54.5 }, 'modules/orders/': { lines: 90, functions: 90 } },
        critical
      ),
      ['common/tenant/: lines 43% below critical target 80%', 'common/tenant/: functions 54.5% below critical target 80%'],
      'below-target modules fail on lines and functions'
    );
    assert.deepEqual(
      ratchetCriticalMinimums(
        { 'common/tenant/': { lines: 80, functions: 80 }, 'modules/orders/': { lines: 70, functions: 70 } },
        critical
      ),
      [],
      'at/above-target modules pass'
    );
    assert.ok(
      ratchetCriticalMinimums({}, critical).some((f) => /common\/tenant/.test(f)),
      'critical pattern absent from the summary fails'
    );
  });

  // SYS3-TST-004: assert the AppModule DI binding graph explicitly so the root
  // module + HealthController wiring can no longer regress to 0% unseen.
  await check('SYS3-TST-004: AppModule DI graph wires every feature module and HealthController', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDbUrl = process.env.DATABASE_URL;
    try {
      // In-memory mode (no DATABASE_URL) so importing the module graph never
      // touches a live database; NODE_ENV=test keeps DatabaseModule.forRoot()
      // from failing closed.
      process.env.NODE_ENV = 'test';
      delete process.env.DATABASE_URL;
      const { AppModule } = await import('../src/app.module');
      const { HealthController } = await import('../src/health.controller');

      const imports = (Reflect.getMetadata('imports', AppModule) as unknown[]) ?? [];
      const controllers = (Reflect.getMetadata('controllers', AppModule) as unknown[]) ?? [];
      const moduleClasses = imports.filter((m) => typeof m === 'function');
      const moduleNames = moduleClasses.map((m) => (m as { name: string }).name).sort();
      for (const name of [
        'AuditModule', 'ObservabilityModule', 'AuthModule', 'CatalogModule', 'CustomersModule',
        'LoyaltyModule', 'IntegrationsModule', 'PublicApiModule', 'PosModule', 'OrdersModule',
        'ReportsModule', 'ReturnsModule', 'ShippingModule', 'StorefrontModule', 'StaffModule',
        'BillingModule', 'AdminModule', 'NotificationsModule'
      ]) {
        assert.ok(moduleNames.includes(name), `AppModule imports ${name}`);
      }
      assert.ok(controllers.includes(HealthController), 'HealthController is a root controller');
      assert.equal(Reflect.getMetadata('path', HealthController), 'health', 'HealthController route prefix');
      assert.equal(Reflect.getMetadata('path', HealthController.prototype.check), '/', 'health GET endpoint');

      for (const mod of moduleClasses) {
        const modControllers = (Reflect.getMetadata('controllers', mod) as unknown[]) ?? [];
        const modProviders = (Reflect.getMetadata('providers', mod) as unknown[]) ?? [];
        assert.ok(
          modControllers.length > 0 || modProviders.length > 0,
          `${(mod as { name: string }).name} declares controllers or providers`
        );
      }
      // SYS3-TST-004 (tightened): each money-path module must wire its
      // SPECIFIC core service/provider — a module that lost its service
      // would still pass the any-non-empty check above but fail here.
      const providerNamesByModule: Record<string, string[]> = {
        AuthModule: ['AuthService', 'OtpService'],
        AdminModule: ['AdminService'],
        BillingModule: ['TypeOrmBillingRepository|InMemoryBillingRepository'],
        PosModule: ['PosService'],
        OrdersModule: ['OrdersService'],
        ShippingModule: ['ShippingService'],
        NotificationsModule: ['NotificationService'],
        StorefrontModule: ['StorefrontService'],
        ReportsModule: ['ReportsService'],
        LoyaltyModule: ['TypeOrmLoyaltyRepository|InMemoryLoyaltyRepository'],
        ReturnsModule: ['ReturnsService'],
        CustomersModule: ['TypeOrmCustomerRepository|InMemoryCustomerRepository'],
        CatalogModule: ['CatalogService', 'LabelService']
      };
      for (const mod of moduleClasses) {
        const name = (mod as { name: string }).name;
        const required = providerNamesByModule[name];
        if (!required) continue;
        const modProviders = (Reflect.getMetadata('providers', mod) as unknown[]) ?? [];
        const declared = new Set(
          modProviders.filter((p) => typeof p === 'function').map((p) => (p as { name: string }).name)
        );
        for (const provider of required) {
          const alternates = provider.split('|');
          const okAlt = alternates.some((a) => declared.has(a));
          assert.ok(okAlt, `${name} wires ${alternates.join(' or ')} (declared: ${[...declared].join(', ')})`);
        }
      }
    } finally {
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });

  await check('AUD-C3-012: a FULL dispute refund marks payments refunded (dispute_refund); a partial does not', async () => {
    const TENANT = 'eeee1111-2222-4333-8444-555566667777';
    const ORDER_NUMBER = 'ORD-2026-000777';
    const paid = 500000;
    const refundCalls: { orderId: string; reason?: string }[] = [];
    const webhookCalls: { event: string; payload: { order?: string; amount_paisa?: number } }[] = [];
    const ordersRepo = {
      findInvoiceByOrder: async () => undefined,
      nextNumber: async () => 'CN-2026-000001',
      addCreditNote: async (n: unknown) => n,
      setPaidPaisa: async () => undefined,
      markPaymentsRefunded: async (_tenant: string, orderId: string, reason?: string) => {
        refundCalls.push({ orderId, reason });
      }
    };
    const customersRepo = { reverseOnRefund: async () => undefined };
    const loyaltyRepo = {
      clawback: async () => undefined,
      redeemReversal: async () => undefined,
      getConfig: async () => ({ earnDivisorPaisa: 100, paisaPerPoint: 1 })
    };
    const notifications = { send: async () => undefined };
    const makeEm = () => ({
      query: async (sql: string) => {
        if (/FROM reports r/i.test(sql)) {
          return [{ id: 'report-1', tenantId: TENANT, kind: 'dispute', targetType: 'order', targetId: ORDER_NUMBER, status: 'open' }];
        }
        if (/FROM orders o/i.test(sql)) {
          return [{ id: 'order-1', number: ORDER_NUMBER, paidPaisa: paid, customerSnapshot: {}, loyaltyRedeemedPaisa: 0 }];
        }
        if (/UPDATE reports/i.test(sql)) return [{ tenantId: TENANT }];
        return [];
      }
    });
    const makeSvc = () => new AdminCaseService(
      ordersRepo as never,
      {} as never,
      customersRepo as never,
      loyaltyRepo as never,
      notifications as never,
      {} as never,
      { transaction: async (cb: (em: unknown) => Promise<unknown>) => cb(makeEm()) } as never,
      { dispatch: async (_tenant: string, event: string, payload: { order?: string; amount_paisa?: number }) => {
        webhookCalls.push({ event, payload });
      } } as never
    );

    await (makeSvc() as unknown as { refundDispute: (r: string, a: number, n: string | null, u: string | null) => Promise<unknown> })
      .refundDispute('report-1', paid, null, null);
    assert.deepEqual(refundCalls, [{ orderId: 'order-1', reason: 'dispute_refund' }], 'full refund marks payments refunded');
    // AUD-C4-012: a dispute refund also emits the same 'order.refunded' event
    // as a cancel/void refund (inside the same transaction).
    assert.deepEqual(
      webhookCalls,
      [{ event: 'order.refunded', payload: { order: ORDER_NUMBER, amount_paisa: paid } }],
      'full dispute refund dispatches order.refunded'
    );

    refundCalls.length = 0;
    webhookCalls.length = 0;
    await (makeSvc() as unknown as { refundDispute: (r: string, a: number, n: string | null, u: string | null) => Promise<unknown> })
      .refundDispute('report-1', 100000, null, null);
    assert.equal(refundCalls.length, 0, 'a partial refund leaves payments captured');
    assert.equal(webhookCalls.length, 1, 'a partial refund still emits the refunded event for the moved money');
  });

  await check('SYS2-backend-api-002/005/006: dispute refund uses the tenant rate, the persisted award, and full-reversal counters', async () => {
    const TENANT = 'eeee1111-2222-4333-8444-555566667778';
    const ORDER_NUMBER = 'ORD-2026-000778';
    const PHONE = '03001234567';
    const paid = 100000;
    const clawbacks: { points: number; reason: string }[] = [];
    const reversals: { phone: string; paisa: number; decrement?: boolean }[] = [];
    const redemptions: number[] = [];
    const ordersRepo = {
      findInvoiceByOrder: async () => undefined,
      nextNumber: async () => 'CN-2026-000002',
      addCreditNote: async (n: unknown) => n,
      setPaidPaisa: async () => undefined,
      markPaymentsRefunded: async () => undefined
    };
    const customersRepo = {
      reverseOnRefund: async (_t: string, phone: string, paisa: number, decrement?: boolean) => {
        reversals.push({ phone, paisa, decrement });
      }
    };
    const loyaltyRepo = {
      // Custom tenant economics: 1 point per 50 paisa earned, 1 point = 50 paisa redeemed.
      getConfig: async () => ({ enabled: true, earnDivisorPaisa: 50, paisaPerPoint: 50, expiryDays: null }),
      clawback: async (_t: string, _p: string, points: number, reason: string) => {
        clawbacks.push({ points, reason });
      },
      redeemReversal: async (_t: string, _p: string, points: number) => {
        redemptions.push(points);
      }
    };
    const makeEm = () => ({
      query: async (sql: string) => {
        if (/FROM reports r/i.test(sql)) {
          return [{ id: 'report-1', tenantId: TENANT, kind: 'dispute', targetType: 'order', targetId: ORDER_NUMBER, status: 'open' }];
        }
        if (/FROM orders o/i.test(sql)) {
          return [{
            id: 'order-1',
            number: ORDER_NUMBER,
            paidPaisa: paid,
            customerSnapshot: { phone: PHONE },
            loyaltyRedeemedPaisa: 400,
            loyaltyRedeemedPoints: null,
            // SYS2-backend-api-006: awarded at sale under a different rate —
            // a FULL refund must claw exactly this count, not the divisor math.
            loyaltyEarnedPoints: 777
          }];
        }
        if (/UPDATE reports/i.test(sql)) return [{ tenantId: TENANT }];
        return [];
      }
    });
    const svc = new AdminCaseService(
      ordersRepo as never,
      {} as never,
      customersRepo as never,
      loyaltyRepo as never,
      { send: async () => undefined } as never,
      {} as never,
      { transaction: async (cb: (em: unknown) => Promise<unknown>) => cb(makeEm()) } as never,
      { dispatch: async () => undefined } as never
    );
    const call = (amount: number) =>
      (svc as unknown as { refundDispute: (r: string, a: number, n: string | null, u: string | null) => Promise<unknown> })
        .refundDispute('report-1', amount, null, null);

    // FULL refund: the persisted sale-time award (777) wins over divisor math.
    await call(paid);
    assert.deepEqual(clawbacks, [{ points: 777, reason: 'dispute_refund' }], 'full refund claws the persisted award exactly');
    assert.deepEqual(reversals[0], { phone: PHONE, paisa: paid, decrement: true }, 'full refund decrements total_orders');
    // Legacy redeem fallback uses the SAME tenant config (400 paisa / 50 = 8 points).
    assert.deepEqual(redemptions, [8], 'redeem reversal falls back to the tenant paisaPerPoint');

    clawbacks.length = 0;
    reversals.length = 0;
    redemptions.length = 0;
    // PARTIAL refund: same divisor, counter untouched.
    await call(10000);
    assert.deepEqual(clawbacks, [{ points: 200, reason: 'dispute_refund' }]);
    assert.deepEqual(reversals[0], { phone: PHONE, paisa: 10000, decrement: false }, 'partial refund keeps total_orders');
    assert.equal(redemptions.length, 0, 'partial refund does not reverse redeemed points');
  });

  await check('SYS4-FIN-001: a partial dispute refund reverses commission against the PRE-refund snapshot (4th arg)', async () => {
    const TENANT = 'eeee1111-2222-4333-8444-555566667779';
    const ORDER_NUMBER = 'ORD-2026-000779';
    const paid = 100000;
    const refundPaisa = 40000;
    const reverseCalls: { refundPaisa: number; collectedPaisa?: number }[] = [];
    const ordersRepo = {
      findInvoiceByOrder: async () => undefined,
      nextNumber: async () => 'CN-2026-000779',
      addCreditNote: async (n: unknown) => n,
      setPaidPaisa: async () => undefined,
      markPaymentsRefunded: async () => undefined,
      reverseCommission: async (_t: string, _o: string, refund: number, collectedPaisa?: number) => {
        reverseCalls.push({ refundPaisa: refund, collectedPaisa });
      }
    };
    const makeEm = () => ({
      query: async (sql: string) => {
        if (/FROM reports r/i.test(sql)) {
          return [{ id: 'report-1', tenantId: TENANT, kind: 'dispute', targetType: 'order', targetId: ORDER_NUMBER, status: 'open' }];
        }
        if (/FROM orders o/i.test(sql)) {
          return [{ id: 'order-1', number: ORDER_NUMBER, paidPaisa: paid, customerSnapshot: {}, loyaltyRedeemedPaisa: 0 }];
        }
        if (/UPDATE reports/i.test(sql)) return [{ tenantId: TENANT }];
        return [];
      }
    });
    const svc = new AdminCaseService(
      ordersRepo as never,
      {} as never,
      { reverseOnRefund: async () => undefined } as never,
      { clawback: async () => undefined, redeemReversal: async () => undefined, getConfig: async () => ({ earnDivisorPaisa: 100, paisaPerPoint: 1 }) } as never,
      { send: async () => undefined } as never,
      {} as never,
      { transaction: async (cb: (em: unknown) => Promise<unknown>) => cb(makeEm()) } as never,
      { dispatch: async () => undefined } as never
    );
    await (svc as unknown as { refundDispute: (r: string, a: number, n: string | null, u: string | null) => Promise<unknown> })
      .refundDispute('report-1', refundPaisa, null, null);
    assert.deepEqual(
      reverseCalls,
      [{ refundPaisa, collectedPaisa: paid }],
      'reverseCommission receives the pre-refund paid snapshot as the reversal basis'
    );
  });

  await check('SYS4-FIN-002: voidInvoice and cancel reverse the full commission before zeroing paid_paisa', async () => {
    const T = '00000000-0000-4000-8000-00000000f002';
    const orderBase = {
      tenantId: T,
      source: 'storefront' as const,
      customerSnapshot: {},
      subtotalPaisa: 100000,
      discountPaisa: 0,
      taxPaisa: 0,
      shippingPaisa: 0,
      totalPaisa: 100000,
      paidPaisa: 100000,
      codFlag: true,
      payments: [],
      items: [],
      commissionPaisa: 1000,
      createdAt: new Date().toISOString()
    };
    const mkSvc = (repo: InMemoryOrdersRepository) =>
      new OrdersService(
        repo,
        new InMemoryCatalogRepository(),
        new NoopUnitOfWork() as unknown as UnitOfWork,
        undefined,
        undefined,
        undefined
      );

    // Void of a delivered online order: full commission reversal.
    const voidRepo = new InMemoryOrdersRepository();
    await voidRepo.addOrder({ ...orderBase, id: 'ord-void', number: 'ORD-2026-000881', status: 'delivered', timeline: [{ status: 'delivered', at: new Date().toISOString(), by: 'staff' }] });
    await voidRepo.addInvoice({
      id: 'inv-void', tenantId: T, orderId: 'ord-void', type: 'sale', number: 'INV-2026-000881',
      totalPaisa: 100000, taxBreakdown: [], voided: false, createdAt: new Date().toISOString()
    });
    await mkSvc(voidRepo).voidInvoice(T, 'inv-void', 'test', 'staff-1');
    assert.equal((await voidRepo.findOrder(T, 'ord-void'))!.commissionPaisa, 0, 'voided delivered invoice fully reverses commission');

    // Paid cancel: full commission reversal too (symmetry).
    const cancelRepo = new InMemoryOrdersRepository();
    await cancelRepo.addOrder({ ...orderBase, id: 'ord-cancel', number: 'ORD-2026-000882', status: 'shipped', timeline: [{ status: 'shipped', at: new Date().toISOString(), by: 'staff' }] });
    await mkSvc(cancelRepo).cancel(T, 'ord-cancel', 'test', 'staff-1');
    assert.equal((await cancelRepo.findOrder(T, 'ord-cancel'))!.commissionPaisa, 0, 'paid cancel fully reverses commission');
  });

  await check('metrics: renderMetrics emits Prometheus text with escaped route labels', () => {
    requestFinished('GET', '/api/v1/health', 200);
    const text = renderMetrics();
    assert.match(text, /^# HELP clothmarket_http_requests_total /m);
    assert.match(text, /^# TYPE clothmarket_http_requests_total counter$/m);
    assert.match(text, /^clothmarket_http_requests_total \d+$/m);
    assert.match(text, /^clothmarket_http_requests_in_flight \d+$/m);
    assert.match(text, /clothmarket_http_requests_by_route_total\{route="GET \/api\/v1\/health"\} \d+/);
    assert.equal(text.endsWith('\n'), true);
  });

  await check('metrics controller: 404 when METRICS_ENABLED is off; Prometheus text when on', () => {
    const controller = new MetricsController();
    const prev = process.env.METRICS_ENABLED;
    try {
      delete process.env.METRICS_ENABLED;
      assert.throws(() => controller.metrics(), (e: unknown) => e instanceof NotFoundException);
      process.env.METRICS_ENABLED = 'true';
      const body = controller.metrics();
      assert.match(body, /^# HELP /m);
    } finally {
      if (prev === undefined) delete process.env.METRICS_ENABLED;
      else process.env.METRICS_ENABLED = prev;
    }
  });

  await check('json-log: one JSON line per event with requestId/tenantId and redacted sensitive fields', () => {
    const lines: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as unknown as typeof process.stdout.write;
    try {
      logJson('warn', 'gateway fallback', { channel: 'sms', recipient: '03001234567', durationMs: 12 });
    } finally {
      process.stdout.write = originalWrite;
    }
    assert.equal(lines.length, 1, 'exactly one line emitted');
    const parsed = JSON.parse(lines[0]) as Record<string, unknown>;
    assert.equal(parsed.level, 'warn');
    assert.equal(parsed.msg, 'gateway fallback');
    assert.equal(typeof parsed.timestamp, 'string');
    assert.ok(Object.prototype.hasOwnProperty.call(parsed, 'requestId'));
    assert.ok(Object.prototype.hasOwnProperty.call(parsed, 'tenantId'));
    assert.equal(parsed.recipient, '[REDACTED]', 'phone-shaped field masked (6.24 principle)');
    assert.equal(parsed.durationMs, 12);
  });

  await check('AUD-C2-035: logJson redaction recurses into nested objects and arrays', () => {
    const lines: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as unknown as typeof process.stdout.write;
    try {
      logJson('info', 'nested-redaction probe', {
        user: { phone: '03001234567', email: 'a@b.example', name: 'Ada' },
        meta: { recipient: '03009998877' },
        list: [{ token: 't' }, { ok: 1 }]
      });
    } finally {
      process.stdout.write = originalWrite;
    }
    const parsed = JSON.parse(lines[0]) as {
      user: { phone: string; email: string; name: string };
      meta: { recipient: string };
      list: { token?: string; ok?: number }[];
    };
    assert.equal(parsed.user.phone, '[REDACTED]', 'nested phone masked');
    assert.equal(parsed.user.email, '[REDACTED]', 'nested email masked (AUD-C1-056 added email)');
    assert.equal(parsed.user.name, 'Ada', 'non-sensitive nested value preserved');
    assert.equal(parsed.meta.recipient, '[REDACTED]', 'nested recipient masked');
    assert.equal(parsed.list[0].token, '[REDACTED]', 'array elements masked');
    assert.equal(parsed.list[1].ok, 1, 'non-sensitive array element preserved');
  });

  // SYS-TST-007: value-level scrub masks phones/emails embedded in strings.
  await check('SYS-TST-007: logJson scrubs phone/email VALUES, not just keys', () => {
    const lines: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as unknown as typeof process.stdout.write;
    try {
      // `error` is not a sensitive key, so only a VALUE-level scrub can catch
      // the interpolated phone/email inside a stack string.
      logJson('error', 'unexpected', {
        error: 'TypeError: bad lookup for 03001234567\n  at f (a@b.example:1:1)',
        detail: 'contact 03009876543 or a@b.example'
      });
    } finally {
      process.stdout.write = originalWrite;
    }
    const parsed = JSON.parse(lines[0]) as { error: string; detail: string };
    assert.equal(/03001234567|03009876543/.test(parsed.error + parsed.detail), false, 'raw digit runs masked');
    assert.equal(/a@b\.example/.test(parsed.error + parsed.detail), false, 'raw email masked');
    assert.ok(parsed.error.includes('[REDACTED]'));
  });

  // SYS-TST-008: per-route latency histogram + aggregate p99.
  await check('SYS-TST-008: requestFinished records a duration histogram and p99', () => {
    const before = getMetricsSnapshot();
    // Use an existing series (byRoute hit its 1000-series cap earlier in this
    // suite, so a brand-new route folds into '<other>').
    requestFinished('GET', '/api/v1/health', 200, 3);
    requestFinished('GET', '/api/v1/health', 200, 120);
    requestFinished('GET', '/api/v1/health', 200, 8000);
    const after = getMetricsSnapshot();
    const route = after.durationByRoute['GET /api/v1/health'];
    assert.ok(route, 'per-route histogram present');
    const beforeRoute = before.durationByRoute['GET /api/v1/health'];
    assert.equal(route.count - (beforeRoute?.count ?? 0), 3, 'three samples recorded');
    assert.equal(route.buckets.length, after.durationBucketsMs.length + 1, '+Inf bucket included');
    assert.ok(route.sumMs - (beforeRoute?.sumMs ?? 0) >= 8123, 'sum includes the 8s sample: ' + route.sumMs);
    const infIdx = route.buckets.length - 1;
    assert.equal(route.buckets[infIdx] - (beforeRoute?.buckets[infIdx] ?? 0), 3, '+Inf bucket counted all samples');
    // Quantile math: 100 samples where 99 <= 2500ms and one slower -> p99 = 2500.
    const synth = { count: 100, sumMs: 0, buckets: [0, 0, 0, 0, 0, 0, 0, 0, 99, 99, 100, 100] };
    assert.equal(histogramQuantileMs(synth, 0.99), 2500);
    assert.equal(histogramQuantileMs({ count: 0, sumMs: 0, buckets: [] }, 0.99), 0, 'empty histogram is 0');
    const text = renderMetrics();
    assert.match(text, /# TYPE clothmarket_http_request_duration_seconds histogram/);
    assert.match(text, /clothmarket_http_request_duration_seconds_bucket\{route="GET \/api\/v1\/health",le="\+Inf"\} \d+/);
    assert.match(text, /clothmarket_http_request_duration_p99_seconds \d+(\.\d+)?/);
  });

  // ---- DEV-014 (6.25): env-gated Sentry init ----

  await check('sentry: init is skipped entirely when SENTRY_DSN is unset (zero-cost default)', () => {
    const calls: string[] = [];
    const fakeModule = {
      init: (opts: unknown) => {
        calls.push(JSON.stringify(opts));
      },
      setupExpressErrorHandler: () => undefined,
      captureException: () => undefined
    } as unknown as typeof SentryModuleImport;
    const r1 = initSentry({}, fakeModule);
    assert.equal(r1.initialized, false);
    const r2 = initSentry({ SENTRY_DSN: '   ' }, fakeModule);
    assert.equal(r2.initialized, false);
    assert.equal(calls.length, 0, 'no init call for empty/whitespace DSNs');
    // captureError stays a silent no-op while nothing was initialized.
    captureError(new Error('boom'));
  });

  await check('sentry: init reads DSN/NODE_ENV/traces sample rate and captureError forwards', () => {
    let initOpts: Record<string, unknown> | undefined;
    let captured: unknown;
    const fakeModule = {
      init: (opts: Record<string, unknown>) => {
        initOpts = opts;
      },
      setupExpressErrorHandler: () => undefined,
      captureException: (err: unknown) => {
        captured = err;
      }
    } as unknown as typeof SentryModuleImport;
    const r = initSentry({ SENTRY_DSN: 'https://x@y/1', NODE_ENV: 'production', SENTRY_TRACES_SAMPLE_RATE: '0.5' }, fakeModule);
    assert.equal(r.initialized, true);
    assert.equal(initOpts?.dsn, 'https://x@y/1');
    assert.equal(initOpts?.environment, 'production');
    assert.equal(initOpts?.tracesSampleRate, 0.5);
    const boom = new Error('boom');
    captureError(boom, { url: '/x' });
    // SYS-TST-006: a redacted COPY of the error is forwarded, not the raw
    // object (the caller keeps the original for its own logging).
    assert.ok(captured instanceof Error);
    assert.equal((captured as Error).message, 'boom');
    assert.equal(parseTracesSampleRate(undefined), 0.1, 'default sample rate');
    assert.equal(parseTracesSampleRate('2'), 0.1, 'out-of-range falls back');
  });

  // SYS2-TST-007: the CI live-boot check can only see an observable boot
  // marker, because captureError() is a silent no-op while uninitialized.
  await check('SYS2-TST-007: initSentry emits the structured boot marker the CI check greps', () => {
    const lines: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as unknown as typeof process.stdout.write;
    try {
      initSentry(
        { SENTRY_DSN: 'https://public@example.invalid/1' },
        { init: () => undefined, setupExpressErrorHandler: () => undefined, captureException: () => undefined } as unknown as typeof SentryModuleImport
      );
    } finally {
      process.stdout.write = orig;
    }
    assert.ok(
      lines.some((l) => l.includes('"event":"boot","sentry":"initialized"')),
      'boot marker present on stdout: ' + lines.join('')
    );
  });

  // SYS-TST-006: Sentry capture scrubs PII from the message/stack and extra.
  await check('sentry: captureError redacts phones/emails in message, stack and extra (SYS-TST-006)', () => {
    let initOpts: Record<string, unknown> | undefined;
    let capturedErr: unknown;
    let capturedOpts: Record<string, unknown> | undefined;
    const fakeModule = {
      init: (opts: Record<string, unknown>) => {
        initOpts = opts;
      },
      setupExpressErrorHandler: () => undefined,
      captureException: (err: unknown, opts?: Record<string, unknown>) => {
        capturedErr = err;
        capturedOpts = opts;
      }
    } as unknown as typeof SentryModuleImport;
    initSentry({ SENTRY_DSN: 'https://x@y/1' }, fakeModule);
    const boom = new Error('lookup failed for 03001234567 / a@b.example');
    boom.stack = 'Error: lookup failed for 03001234567\n    at x (/a.js:1:1) a@b.example';
    captureError(boom, { url: '/x', phone: '03009876543', note: 'email a@b.example here' });
    assert.ok(capturedErr instanceof Error);
    if (initOpts === undefined) assert.fail('init expected');
    const msg = (capturedErr as Error).message;
    assert.equal(/03001234567|03009876543/.test(msg), false, 'raw phone must not reach Sentry message: ' + msg);
    assert.equal(/a@b\.example/.test(msg), false, 'raw email masked in message');
    assert.ok(msg.includes('[REDACTED]'));
    const stack = (capturedErr as Error).stack ?? '';
    assert.equal(/03001234567|a@b\.example/.test(stack), false, 'stack scrubbed: ' + stack);
    const extra = (capturedOpts?.extra ?? {}) as Record<string, unknown>;
    assert.equal(extra.phone, '[REDACTED]', 'sensitive extra key masked');
    assert.equal(/a@b\.example/.test(String(extra.note)), false, 'extra value email masked');
    assert.ok(!/03009876543/.test(JSON.stringify(extra)), 'extra value phone masked');
  });

  await check('SYS4-OPS-001: captureBackgroundError logs a redacted JSON line and forwards to Sentry when initialized', () => {
    const lines: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as unknown as typeof process.stdout.write;
    let captured: unknown;
    const fakeModule = {
      init: () => undefined,
      setupExpressErrorHandler: () => undefined,
      captureException: (err: unknown) => {
        captured = err;
      }
    } as unknown as typeof SentryModuleImport;
    try {
      initSentry({ SENTRY_DSN: 'https://x@y/1' }, fakeModule);
      captureBackgroundError(new Error('outbox poll failed for 03001234567'), { component: 'outbox', phase: 'poll' });
    } finally {
      process.stdout.write = orig;
    }
    const line = lines.find((l) => l.includes('background-error'));
    assert.ok(line, 'structured background-error line emitted');
    assert.equal(/03001234567/.test(line), false, 'PII masked in the JSON log line');
    assert.ok(line.includes('"component":"outbox"'), 'context fields carried in the JSON line');
    assert.ok(captured instanceof Error, 'forwarded to Sentry when initialized');
  });

  // =========================================================================
  // Cycle-1 LOW-severity remediation regression checks
  // =========================================================================

  await check('AUD-C1-005: failed OTP SMS emits a redacted phone (no raw PII on stdout)', async () => {
    const lines: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as unknown as typeof process.stdout.write;
    try {
      const otp = new OtpService({ send: async () => { throw new Error('gateway down'); } });
      await assert.rejects(() => otp.request('03001234567', 'login'));
    } finally {
      process.stdout.write = originalWrite;
    }
    const out = lines.join('');
    assert.ok(out.includes('OTP_SMS_SEND_FAILED'), out);
    assert.ok(out.includes('[REDACTED]'), 'phone key must be masked');
    assert.equal(out.includes('3001234567'), false, 'raw phone digits must never reach stdout');
  });

  await check('AUD-C1-005: all phone-logging call sites route through logJson (no raw console.error JSON)', () => {
    const files = [
      ['modules/auth/otp.service.ts', 'OTP_SMS_SEND_FAILED'],
      ['modules/auth/auth.service.ts', 'PIN_REHASH_FAILED'],
      ['modules/notifications/sms-gateway.service.ts', 'GATEWAY_BOUNDARY_ERROR'],
      ['modules/notifications/notifications.service.ts', 'GATEWAY_BOUNDARY_ERROR']
    ] as const;
    for (const [rel, eventType] of files) {
      const content = readFileSync(resolve(__dirname, '..', 'src', rel), 'utf8');
      assert.ok(content.includes(eventType), rel + ' still emits ' + eventType);
      assert.ok(content.includes('logJson('), rel + ' must use the redacting logger');
      assert.equal(/console\.error\(\s*JSON\.stringify/s.test(content), false, rel + ' must not emit raw JSON via console.error');
    }
  });

  await check('AUD-C1-006: webhook registration requires resolvable DNS and pins the addresses', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const failingDns = (async () => { throw new Error('ENOTFOUND'); }) as unknown as typeof import('node:dns/promises').lookup;
      const blocked = new WebhooksService({} as any, { registerHandler: () => {} } as any, undefined, undefined, undefined, failingDns);
      await assert.rejects(
        () => blocked.register('tenant-1', 'https://no-such-host.example/hook'),
        (e: any) =>
          e instanceof HttpException &&
          e.getStatus() === 400 &&
          (e.getResponse() as { code?: string } | undefined)?.code === 'WEBHOOK_URL_BLOCKED',
        'an unresolvable hostname must be refused at registration (no pin-less endpoint)'
      );
      const okDns = (async () => [{ address: '93.184.216.34', family: 4 }]) as unknown as typeof import('node:dns/promises').lookup;
      const svc = new WebhooksService({} as any, { registerHandler: () => {} } as any, undefined, undefined, undefined, okDns);
      const ep = await svc.register('tenant-1', 'https://shop.example/hook');
      const listed = (await svc.list('tenant-1')).find((e) => e.id === ep.id);
      assert.deepEqual(listed?.pinnedIps, ['93.184.216.34'], 'resolved addresses are pinned at registration');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  await check('AUD-C1-006: pinned delivery connects to the verified address and never resolves the hostname', async () => {
    const http = await import('node:http');
    let seenHost = '';
    let seenBody = '';
    const server = http.createServer((req, res) => {
      seenHost = String(req.headers.host ?? '');
      req.on('data', (chunk: Buffer) => (seenBody += chunk.toString('utf8')));
      req.on('end', () => {
        res.statusCode = 204;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      // `.invalid` never resolves; the pinned lookup must route to 127.0.0.1.
      const svc = new WebhooksService({} as any, { registerHandler: () => {} } as any);
      const res = await (svc as unknown as {
        postPinned: (url: string, addrs: string[], headers: Record<string, string>, body: string) => Promise<{ status: number }>;
      }).postPinned(`http://pinned.invalid:${port}/hook`, ['127.0.0.1'], { 'Content-Type': 'application/json' }, '{"ok":true}');
      assert.equal(res.status, 204, 'response status is surfaced');
      assert.equal(seenHost, `pinned.invalid:${port}`, 'Host header keeps the URL hostname (virtual-host routing intact)');
      assert.equal(seenBody, '{"ok":true}', 'request body is sent');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  await check('AUD-C1-007: consumed elevation jtis carry an expiry and are lazily pruned', async () => {
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    const otp = new OtpService({ send: async () => {} });
    const auth = new AuthService();
    const pin = new PinService(otp, jwt, auth);
    await auth.setManagerPin('+923007778888', '4829');
    const token = await pin.verify('03007778888', '4829', 'pos_sensitive', '11111111-1111-4111-8111-111111111111');
    assert.equal(pin.checkElevation(token, 'pos_sensitive', '11111111-1111-4111-8111-111111111111', true), true);
    const store = (pin as unknown as { consumedJtis: Map<string, number> }).consumedJtis;
    assert.equal(store.size, 1, 'consumed jti recorded');
    const expiry = [...store.values()][0];
    assert.ok(expiry > Date.now(), 'entry carries a future expiry derived from the token exp');
    (pin as unknown as { pruneConsumed: (now?: number) => void }).pruneConsumed(expiry + 1);
    assert.equal(store.size, 0, 'expired jti is pruned instead of growing without bound');
  });

  await check('AUD-C1-008: category DTOs reject the undocumented slug field', async () => {
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const cases: Array<[new () => object, Record<string, unknown>]> = [
      [CategoryDto, { name: 'Shirts', slug: 'shirts' }],
      [UpdateCategoryDto, { slug: 'shirts' }]
    ];
    for (const [dto, body] of cases) {
      const errors = await validate(plainToInstance(dto, body), { whitelist: true, forbidNonWhitelisted: true });
      assert.ok(errors.some((e) => e.property === 'slug'), dto.name + ' must reject slug as non-whitelisted');
    }
  });

  await check('AUD-C1-009: shop settings reject unknown/non-string extra keys (allowlist)', async () => {
    const svc = new AdminShopService(undefined, {} as any, {} as any, {} as any);
    svc.fallbackShops.push({
      id: 'aa', tenantId: 'aa', slug: 'aa', name: 'Test Shop', city: null, status: 'approved',
      suspendedReason: null, createdAt: new Date().toISOString()
    } as any);
    await assert.rejects(
      () => svc.updateShopSettings('aa', { city: 'Lahore', log_url: 'https://x' }),
      (e: any) =>
        e instanceof HttpException &&
        e.getStatus() === 400 &&
        (e.getResponse() as { code?: string } | undefined)?.code === 'UNKNOWN_SETTING_KEY'
    );
    await assert.rejects(
      () => svc.updateShopSettings('aa', { city: 123 as unknown as string }),
      (e: any) =>
        e instanceof HttpException &&
        e.getStatus() === 400 &&
        (e.getResponse() as { code?: string } | undefined)?.code === 'INVALID_SETTING_VALUE'
    );
    const ok = await svc.updateShopSettings('aa', { city: 'Lahore', phone: '03001112222' });
    assert.equal((ok.settings as Record<string, unknown>).city, 'Lahore');
  });

  await check('AUD-C1-010: customers merge maps only CUSTOMER_NOT_FOUND to 404 and rethrows the rest', async () => {
    const audit = { record: () => undefined } as any;
    await runWithTenant({ tenantId: 't1', userId: 'u1', role: 'owner', scoped: false }, async () => {
      const notFound = new CustomersController({ merge: async () => { throw new Error('CUSTOMER_NOT_FOUND'); } } as any, audit);
      await assert.rejects(
        () => notFound.merge({ keep_id: 'a', merge_id: 'b' }),
        (e: any) => e instanceof HttpException && e.getStatus() === 404
      );
      const dbErr = new Error('invalid input syntax for type uuid: "abc"');
      const broken = new CustomersController({ merge: async () => { throw dbErr; } } as any, audit);
      await assert.rejects(
        () => broken.merge({ keep_id: 'abc', merge_id: 'b' }),
        (e: any) => e === dbErr,
        'non-not-found errors must be rethrown (ProblemFilter redacts/maps them)'
      );
      // Sibling route wiring still works (also keeps the module's coverage floor).
      const lister = new CustomersController(
        {
          listCustomers: async () => ({ data: [], total: 0 }),
          findCustomerDetail: async () => ({ id: 'c1' })
        } as any,
        audit
      );
      assert.deepEqual(await lister.list({ page: '1', page_size: '10' }), {
        data: [],
        meta: { page: 1, page_size: 10, total: 0 }
      });
      assert.deepEqual(await lister.get('c1'), { id: 'c1' });
    });
  });

  await check('AUD-C1-011: order-status and subscription-cancel rethrow unknown errors after mapping known codes', async () => {
    const audit = { record: () => undefined } as any;
    const order = { status: 'confirmed' } as any;
    await runWithTenant({ tenantId: 't1', userId: 'u1', role: 'owner', scoped: false }, async () => {
      const boom = new Error('driver exploded: connection reset');
      const ctrlUnknown = new OrdersController(
        { findOrder: async () => order } as any,
        { cancel: async () => { throw boom; } } as any,
        audit, {} as any, {} as any, undefined
      );
      await assert.rejects(
        () => ctrlUnknown.status('oid', { to: 'cancelled' } as any),
        (e: any) => e === boom,
        'unknown order errors must be rethrown, not wrapped in a raw-message 500'
      );
      const ctrlNotFound = new OrdersController(
        { findOrder: async () => order } as any,
        { cancel: async () => { throw new Error('ORDER_NOT_FOUND'); } } as any,
        audit, {} as any, {} as any, undefined
      );
      await assert.rejects(
        () => ctrlNotFound.status('oid', { to: 'cancelled' } as any),
        (e: any) => e instanceof HttpException && e.getStatus() === 404
      );

      const billingBoom = new Error('pool exhausted');
      const cancelUnknown = new SubscriptionsController(
        { cancel: async () => { throw billingBoom; } } as any, audit, {} as any
      );
      await assert.rejects(
        () => cancelUnknown.cancel({ reason: 'x' }),
        (e: any) => e === billingBoom
      );
      const cancelKnown = new SubscriptionsController(
        { cancel: async () => { throw new Error('ALREADY_CANCELLED'); } } as any, audit, {} as any
      );
      await assert.rejects(
        () => cancelKnown.cancel({ reason: 'x' }),
        (e: any) => e instanceof HttpException && e.getStatus() === 409
      );
      // Sibling route wiring still works (also keeps the module's coverage floor).
      const plans = new PlansController({ listPlans: async () => [] } as any);
      assert.deepEqual(await plans.list(), []);
      const me = new SubscriptionsController(
        { getLatestSubscription: async () => ({ id: 's1' }) } as any,
        audit,
        {} as any
      );
      assert.deepEqual(await me.me(), { id: 's1' });
    });
  });

  // ---- SYS audit remediation: money-path authorization, checkout DTO typing,
  // ---- duplicate webhook, z-report role gate, tenant-admin routing ----
  await check('SYS-API-010: staff cannot cancel a PAID order without PIN; owner and unpaid cancel still work', async () => {
    const audit = { record: () => undefined } as any;
    const cancelledOrder = {
      status: 'cancelled',
      number: 'ORD-CANCEL-1',
      trackingNo: null,
      customerSnapshot: {}
    } as any;
    const makeCtrl = (role: 'owner' | 'staff', paidPaisa: number, pinOk: boolean) => {
      let cancelled = 0;
      let pinCalls = 0;
      const ctrl = new OrdersController(
        { findOrder: async () => ({ status: 'confirmed', paidPaisa, number: 'ORD-CANCEL-1', customerSnapshot: {} } as any) } as any,
        {
          cancel: async () => {
            cancelled += 1;
            return { order: cancelledOrder, restoredItems: 0 };
          }
        } as any,
        audit,
        { send: async () => undefined } as any,
        { dispatch: async () => undefined } as any,
        undefined,
        { checkElevationAsync: async () => { pinCalls += 1; return pinOk; } } as any
      );
      return { ctrl, counts: () => ({ cancelled, pinCalls }) };
    };
    await runWithTenant({ tenantId: 't1', userId: 'u1', role: 'staff', scoped: false }, async () => {
      const denied = makeCtrl('staff', 5000, false);
      await assert.rejects(
        () => denied.ctrl.status('oid', { to: 'cancelled' } as any),
        (e: any) => e instanceof HttpException && e.getStatus() === 403 && (e.getResponse() as { code?: string }).code === 'PIN_REQUIRED'
      );
      assert.equal(denied.counts().cancelled, 0, 'cancel must not run without elevation');
      const elevated = makeCtrl('staff', 5000, true);
      await elevated.ctrl.status('oid', { to: 'cancelled' } as any, 'elev-token');
      assert.equal(elevated.counts().cancelled, 1, 'PIN-elevated staff cancel allowed');
      const unpaid = makeCtrl('staff', 0, false);
      await unpaid.ctrl.status('oid', { to: 'cancelled' } as any);
      assert.equal(unpaid.counts().cancelled, 1, 'unpaid cancellation stays available to staff');
    });
    await runWithTenant({ tenantId: 't1', userId: 'u1', role: 'owner', scoped: false }, async () => {
      const owner = makeCtrl('owner', 5000, false);
      await owner.ctrl.status('oid', { to: 'cancelled' } as any);
      assert.equal(owner.counts().cancelled, 1, 'owner may cancel a paid order without PIN');
      assert.equal(owner.counts().pinCalls, 0, 'owner never needs elevation');
    });
  });

  await check('SYS-API-004: the status controller does not re-emit order.cancelled (service owns it)', async () => {
    const events: string[] = [];
    const sms: string[] = [];
    const ctrl = new OrdersController(
      { findOrder: async () => ({ status: 'confirmed', paidPaisa: 0, number: 'ORD-4', customerSnapshot: { phone: '03001234567' } } as any) } as any,
      { cancel: async () => ({ order: { status: 'cancelled', number: 'ORD-4', trackingNo: null, customerSnapshot: { phone: '03001234567' } }, restoredItems: 0 }) } as any,
      { record: () => undefined } as any,
      { send: async (n: { template: string }) => { sms.push(n.template); } } as any,
      { dispatch: async (_t: string, e: string) => { events.push(e); } } as any,
      undefined,
      undefined
    );
    await runWithTenant({ tenantId: 't1', userId: 'u1', role: 'owner', scoped: false }, async () => {
      await ctrl.status('oid', { to: 'cancelled' } as any);
    });
    assert.deepEqual(events, [], 'no controller-level order.cancelled webhook');
    assert.deepEqual(sms, ['order_cancelled'], 'the SMS notification still fires');
  });

  await check('SYS-API-011: checkout customer object is nested-validated (phone pattern, unknown keys)', async () => {
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const { CheckoutDto, SingleCheckoutDto } = await import('../src/modules/pos/dto/pos.dto');
    const opts = { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true };
    const base = { payments: [{ method: 'cash', amountPaisa: 100 }] };
    const single = { ...base, items: [{ variantId: '00000000-0000-4000-8000-000000000000', qty: 1 }] };
    for (const [name, ctor, body] of [
      ['CheckoutDto', CheckoutDto, base],
      ['SingleCheckoutDto', SingleCheckoutDto, single]
    ] as const) {
      const ok = await validate(
        plainToInstance(ctor as any, { ...body, customer: { phone: '03001234567', name: 'Customer' } }),
        opts
      );
      assert.equal(ok.length, 0, name + ' accepts a valid customer');
      const numeric = await validate(plainToInstance(ctor as any, { ...body, customer: { phone: 1234567890 } }), opts);
      assert.ok(numeric.some((e) => e.property === 'customer'), name + ' rejects a numeric phone');
      const extra = await validate(
        plainToInstance(ctor as any, { ...body, customer: { phone: '03001234567', is_admin: true } }),
        opts
      );
      assert.ok(extra.some((e) => e.property === 'customer'), name + ' rejects an unknown nested key');
    }
  });

  await check('SYS-SEC-001: staff can read own Z-report only; other staff_id is 403 OWNER_REQUIRED', async () => {
    const auditEvents: string[] = [];
    const pos = { zReport: async (_t: string, _f?: string, _to?: string, s?: string) => ({ staff_id: s ?? null }) } as any;
    const ctrl = new PosController(pos, { record: (e: { action: string }) => auditEvents.push(e.action) } as any);
    await runWithTenant({ tenantId: 't1', userId: 'self-1', role: 'staff', scoped: false }, async () => {
      await ctrl.zReport(undefined, undefined, undefined);
      await ctrl.zReport(undefined, undefined, 'self-1');
      await assert.rejects(
        () => ctrl.zReport(undefined, undefined, 'other-2'),
        (e: any) => e instanceof HttpException && e.getStatus() === 403 && (e.getResponse() as { code?: string }).code === 'OWNER_REQUIRED'
      );
    });
    await runWithTenant({ tenantId: 't1', userId: 'owner-1', role: 'owner', scoped: false }, async () => {
      assert.deepEqual(await ctrl.zReport(undefined, undefined, 'other-2'), { staff_id: 'other-2' });
    });
    assert.equal(auditEvents.filter((a) => a === 'pos.z_report').length, 3, 'each read is audited');
  });

  await check('SYS-ADM-006: a tenant JWT with role=admin stays tenant-scoped (never platform context)', async () => {
    const { TenantMiddleware } = await import('../src/common/tenant/tenant.middleware');
    const jwt = new JwtService({ secret: 'unit-test-secret-at-least-32-bytes-long!' });
    const mw = new TenantMiddleware(jwt);
    const token = jwt.sign({ sub: 'u-admin', role: 'admin', tenant_id: 'tenant-123' });
    let captured: any;
    await new Promise<void>((resolve, reject) => {
      try {
        mw.use(
          { originalUrl: '/api/v1/products', method: 'GET', headers: { authorization: 'Bearer ' + token } },
          {},
          () => {
            captured = getTenantContext();
            resolve();
          }
        );
      } catch (err) {
        reject(err);
      }
    });
    assert.equal(captured?.tenantId, 'tenant-123', 'tenant id preserved');
    assert.equal(captured?.role, 'admin', 'claim role preserved for enforceTenantStatus to re-sync');
    // A platform admin claim still routes to the platform lane on /admin.
    const adminToken = jwt.sign({ sub: 'a1', role: 'admin', is_platform_admin: true });
    let adminCtx: any;
    await new Promise<void>((resolve) => {
      mw.use(
        { originalUrl: '/api/v1/admin/shops', method: 'GET', headers: { authorization: 'Bearer ' + adminToken } },
        {},
        () => {
          adminCtx = getTenantContext();
          resolve();
        }
      );
    });
    assert.equal(adminCtx?.tenantId, '', 'platform admin lane preserved');
    assert.equal(adminCtx?.role, 'admin');
  });

  await check('SYS-ADM-003: each shop-lifecycle endpoint enforces its source status', async () => {
    const { AdminController } = await import('../src/modules/admin/admin.controller');
    const calls: string[] = [];
    const admin = {
      getOwnerContact: async () => undefined,
      findShopById: async () => ({ id: 's1', tenantId: 's1', slug: 's', name: 'S', city: '', status: 'approved', suspendedReason: null, createdAt: new Date().toISOString() }),
      setStatus: async () => {
        calls.push('setStatus');
        return { id: 's1', tenantId: 's1', slug: 's', name: 'S', city: '', status: 'approved', suspendedReason: null, createdAt: new Date().toISOString() };
      }
    } as any;
    const ctrl = new AdminController(admin, { record: () => undefined } as any, { send: async () => undefined } as any);
    await runWithTenant({ tenantId: '', userId: 'admin-1', role: 'admin', scoped: false }, async () => {
      // approve is only for pending; an approved shop must use reactivate.
      await assert.rejects(
        () => ctrl.approve('11111111-1111-4111-8111-111111111111'),
        (e: any) => e instanceof HttpException && e.getStatus() === 409 && (e.getResponse() as { code?: string }).code === 'INVALID_TRANSITION'
      );
      // suspend is valid from approved.
      await ctrl.suspend('11111111-1111-4111-8111-111111111111', { reason: 'x' } as any);
    });
    assert.deepEqual(calls, ['setStatus'], 'only the valid transition reached setStatus');
  });

  await check('SYS-SEC-001: POS controller routes are wired (regression floor for z-report gate)', async () => {
    const pos = {
      openCart: async () => ({ id: 'c1' }),
      addItem: async () => ({ id: 'c1' }),
      applyDiscount: async () => ({ id: 'c1' }),
      attachCustomer: async () => ({ id: 'c1' }),
      hold: async () => ({ id: 'c1' }),
      resume: async () => ({ id: 'c1' }),
      checkout: async () => ({ ok: true }),
      checkoutDirect: async () => ({ ok: true }),
      quote: async () => ({ totalPaisa: 0 }),
      getCheckoutIdempotencyStatus: async () => ({ status: 'not_found', receipt: null }),
      getTenantTaxClasses: async () => [],
      returnItems: async () => ({ credit_note: {}, restored: true }),
      zReport: async () => ({ ok: true })
    } as any;
    const ctrl = new PosController(pos, { record: () => undefined } as any);
    await runWithTenant({ tenantId: 't1', userId: 'u1', role: 'owner', scoped: false }, async () => {
      assert.deepEqual(await ctrl.open({ device_id: 'd' } as any), { id: 'c1' });
      await ctrl.add('c1', { variantId: 'v', qty: 1 } as any);
      await ctrl.discount('c1', { type: 'percent', value: 1 } as any);
      await ctrl.customer('c1', { phone: '03001234567' } as any);
      await ctrl.hold('c1');
      await ctrl.resume('c1');
      await ctrl.checkout('c1', { payments: [{ method: 'cash', amountPaisa: 1 }] } as any, 'k');
      await ctrl.checkoutDirect({ items: [{ variantId: 'v', qty: 1 }], payments: [{ method: 'cash', amountPaisa: 1 }] } as any, 'k');
      await ctrl.quote({ items: [{ variantId: 'v', qty: 1 }] } as any);
      await ctrl.checkoutIdempotencyStatus('k');
      assert.deepEqual(await ctrl.taxClasses(), { tax_classes: [] });
      await ctrl.returns({ invoiceId: 'i', items: [{ variantId: 'v', qty: 1 }], refundMethod: 'cash' } as any);
      await ctrl.zReport();
    });
  });

  await check('SYS-DB-001: cart claim uses a guarded UPDATE and 409s on zero rows', async () => {
    const calls: string[] = [];
    const makeDs = (rows: unknown[]) => ({
      isInitialized: true,
      transaction: async (cb: (em: unknown) => Promise<unknown>) =>
        cb({
          query: async (sql: string) => {
            calls.push(sql);
            return rows;
          }
        })
    });
    const deps = [
      {} as never, {} as never, new NoopUnitOfWork() as unknown as UnitOfWork, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never
    ] as const;
    const okSvc = new PosService(...deps, makeDs([{ id: 'c1' }]) as never);
    await (okSvc as unknown as { claimCartForCheckout: (t: string, c: string) => Promise<void> })
      .claimCartForCheckout('t1', '11111111-1111-4111-8111-111111111111');
    assert.ok(calls.some((sql) => sql.includes("status = 'completing'") && sql.includes("status = 'open'")), 'guarded transition issued');
    const lostSvc = new PosService(...deps, makeDs([]) as never);
    await assert.rejects(
      () =>
        (lostSvc as unknown as { claimCartForCheckout: (t: string, c: string) => Promise<void> })
          .claimCartForCheckout('t1', '11111111-1111-4111-8111-111111111111'),
      (e: any) => e instanceof HttpException && e.getStatus() === 409 && e.message === 'CART_COMPLETED'
    );
  });

  await check('SYS2-DB-003: cart mutations write through a status-guarded UPDATE and 409 after checkout', async () => {
    const calls: string[] = [];
    const makeDs = (rows: unknown[]) => ({
      isInitialized: true,
      transaction: async (cb: (em: unknown) => Promise<unknown>) =>
        cb({
          query: async (sql: string) => {
            calls.push(sql);
            return rows;
          }
        })
    });
    const deps = [
      {} as never, {} as never, new NoopUnitOfWork() as unknown as UnitOfWork, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never
    ] as const;
    const cart = {
      id: '11111111-1111-4111-8111-111111111111',
      tenantId: 't1',
      deviceId: 'd',
      status: 'open' as const,
      lines: [],
      createdBy: 'u',
      createdAt: new Date().toISOString()
    };
    const ok = new PosService(...deps, makeDs([{ id: cart.id }]) as never);
    await (ok as unknown as { saveCartToDb: (c: typeof cart, o: { requireStatuses: ['open'] }) => Promise<void> })
      .saveCartToDb(cart, { requireStatuses: ['open'] });
    assert.ok(
      calls.some((sql) => sql.includes('status = ANY($7::text[])') && sql.includes('tenant_id = $2')),
      'guarded UPDATE carries the tenant filter and the allowed statuses'
    );
    const blocked = new PosService(...deps, makeDs([]) as never);
    await assert.rejects(
      () =>
        (blocked as unknown as { saveCartToDb: (c: typeof cart, o: { requireStatuses: ['open'] }) => Promise<void> })
          .saveCartToDb(cart, { requireStatuses: ['open'] }),
      (e: any) => e instanceof HttpException && e.getStatus() === 409 && e.message === 'CART_COMPLETED',
      'a completed cart is never resurrected and the guard 409 is not remapped to 503'
    );
    const src = readFileSync(resolve(__dirname, '..', 'src', 'modules', 'pos', 'pos.service.ts'), 'utf8');
    assert.ok(
      (src.match(/requireStatuses: \[/g) ?? []).length >= 5,
      'addItem/applyDiscount/attachCustomer/hold/resume all pass the guard'
    );
  });

  await check('SYS-API-001: storefront shop info exposes the tenant loyalty rate', async () => {
    const { StorefrontService } = await import('../src/modules/storefront/storefront.service');
    const fakeDs: any = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('FROM tenants')) {
          return [{ id: '11111111-1111-4111-8111-111111111111', slug: 'demo', name: 'Demo', settings: {}, tax_classes: [], status: 'approved', deleted_at: null }];
        }
        return [];
      }
    };
    const svc = new StorefrontService(
      { listProducts: async () => ({ data: [] }), listCategories: async () => [] } as any,
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      { getConfig: async () => ({ enabled: true, earnDivisorPaisa: 10000, paisaPerPoint: 50, expiryDays: null }) } as any,
      {} as any, {} as any, {} as any, {} as any, fakeDs
    );
    const info = (await svc.shopInfo('demo')) as { loyalty?: { paisaPerPoint: number } };
    assert.equal(info.loyalty?.paisaPerPoint, 50, 'tenant rate (not the legacy 100) is published');
  });

  await check('SYS2-SEC-002: COD collection recording requires owner/manager or a PIN elevation', async () => {
    const { FulfillmentController } = await import('../src/modules/shipping/shipping.controller');
    const calls: unknown[] = [];
    const service = {
      codDelivered: async (...args: unknown[]) => {
        calls.push(args);
        return { ok: true };
      }
    } as never;
    const audit = { record: () => undefined } as never;
    const pin = { checkElevationAsync: async (token?: string) => token === 'good' } as never;
    const ctrl = new FulfillmentController(service, audit, pin);
    const forbidden = (e: any) =>
      e instanceof HttpException && e.getStatus() === 403 && (e.getResponse() as { code?: string }).code === 'PIN_REQUIRED';
    await runWithTenant({ tenantId: 't1', userId: 'u1', role: 'staff', scoped: false }, async () => {
      await assert.rejects(() => ctrl.codDelivered('o1', { cod_amount_paisa: 1000 } as never), forbidden);
      await assert.rejects(() => ctrl.codDelivered('o1', { cod_amount_paisa: 1000 } as never, 'bad'), forbidden);
      assert.deepEqual(await ctrl.codDelivered('o1', { cod_amount_paisa: 1000 } as never, 'good'), { ok: true });
    });
    await runWithTenant({ tenantId: 't1', userId: 'u0', role: 'owner', scoped: false }, async () => {
      await ctrl.codDelivered('o1', { cod_amount_paisa: 1000 } as never);
    });
    const noPin = new FulfillmentController(service, audit, undefined);
    await runWithTenant({ tenantId: 't1', userId: 'u1', role: 'manager', scoped: false }, async () => {
      await noPin.codDelivered('o1', { cod_amount_paisa: 1000 } as never);
    });
    await runWithTenant({ tenantId: 't1', userId: 'u1', role: 'staff', scoped: false }, async () => {
      await assert.rejects(() => noPin.codDelivered('o1', { cod_amount_paisa: 1000 } as never), forbidden);
      // Missing amount stays a 400 before the authorization gate.
      await assert.rejects(
        () => ctrl.codDelivered('o1', {} as never),
        (e: any) => e instanceof HttpException && e.getStatus() === 400
      );
    });
    assert.equal(calls.length, 3, 'only the authorized calls reached the service');
  });

  await check('SYS2-SF-001: public storefront checkout-status probe returns {status, completed, receipt}', async () => {
    const makeSvc = (orders: Record<string, unknown>) =>
      new StorefrontService(
        {} as never, orders as never, {} as never, {} as never, {} as never, {} as never, {} as never,
        {} as never, {} as never, {} as never, {} as never, {} as never, undefined
      );
    const svc = makeSvc({
      getCheckoutStatus: async (_t: string, key: string) =>
        key === 'good-key' ? { status: 'completed', response: { order: { number: 'ORD-1' } } } : { status: 'not_found' }
    });
    const done = await svc.checkoutStatus('demo-shop', 'good-key');
    assert.equal(done.completed, true);
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.receipt, { order: { number: 'ORD-1' } });
    const missing = await svc.checkoutStatus('demo-shop', 'other-key');
    assert.equal(missing.completed, false);
    assert.equal(missing.status, 'not_found');
    await assert.rejects(
      () => svc.checkoutStatus('demo-shop', 'bad key!'),
      (e: any) => e instanceof HttpException && e.getStatus() === 400 && (e.getResponse() as { code?: string }).code === 'INVALID_IDEMPOTENCY_KEY'
    );
    await assert.rejects(() => svc.checkoutStatus('unknown-shop', 'k'), /SHOP_NOT_FOUND/);
    // Fallback for a repository seam without getCheckoutStatus.
    const fallback = makeSvc({ getCheckoutReplay: async () => ({ order: { number: 'ORD-2' } }) });
    const replay = await fallback.checkoutStatus('demo-shop', 'k');
    assert.equal(replay.completed, true);
    assert.deepEqual(replay.receipt, { order: { number: 'ORD-2' } });
  });

  await check('SYS-DB-007 + SYS2-DB-001/002: subscription gate maps every non-ok state and fails closed', async () => {
    const { assertSubscriptionActive } = await import('../src/common/billing/subscription-gate');
    const ds = (state: string | null | Error) =>
      ({
        isInitialized: true,
        query: async () => {
          if (state instanceof Error) throw state;
          return [{ state }];
        }
      }) as any;
    const inactive = (state?: string) => (e: any) => {
      const body = e instanceof HttpException ? (e.getResponse() as { code?: string; state?: string }) : undefined;
      return (
        e instanceof HttpException &&
        e.getStatus() === 403 &&
        body?.code === 'SUBSCRIPTION_INACTIVE' &&
        (state === undefined || body?.state === state)
      );
    };
    await assertSubscriptionActive(ds('ok'), 't1');
    await assert.rejects(() => assertSubscriptionActive(ds('expired'), 't1'), inactive('expired'));
    await assert.rejects(() => assertSubscriptionActive(ds('suspended'), 't1'), inactive('suspended'));
    // SYS2-DB-002: cancelled-after-grace and pending-only are distinct non-ok
    // states (migration 079) and map to the same documented 403.
    await assert.rejects(() => assertSubscriptionActive(ds('cancelled'), 't1'), inactive('cancelled'));
    await assert.rejects(() => assertSubscriptionActive(ds('pending'), 't1'), inactive('pending'));
    // Fail closed: unreadable, missing or unrecognized state is never 'ok'.
    await assert.rejects(
      () => assertSubscriptionActive(ds(new Error('db down')), 't1'),
      (e: any) => e instanceof HttpException && e.getStatus() === 503 && (e.getResponse() as { code?: string }).code === 'SUBSCRIPTION_CHECK_UNAVAILABLE'
    );
    for (const bad of [null, '', 'something-new']) {
      await assert.rejects(
        () => assertSubscriptionActive(ds(bad), 't1'),
        (e: any) => e instanceof HttpException && e.getStatus() === 503,
        `state ${String(bad)} must fail closed`
      );
    }
    await assertSubscriptionActive(undefined, 't1'); // no DB (unit/dev) is a no-op
  });

  await check('SYS2-DB-001: migration 079 ranks the authoritative subscription row (terminal states no longer ELSE ok)', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '079_subscription_gate_terminal_states.sql'), 'utf8');
    assert.ok(/CREATE OR REPLACE FUNCTION tenant_subscription_state/.test(sql));
    assert.ok(/ORDER BY rank ASC, created_at DESC/.test(sql), 'latest authoritative row decides');
    assert.ok(/WHEN rank = 3 THEN 'pending'/.test(sql), 'pending-only is not ok');
    assert.ok(/WHEN rank = 4 THEN 'cancelled'/.test(sql), 'cancelled past its period is not ok');
    assert.ok(/ELSE 'expired'/.test(sql), 'unknown status fails closed');
    assert.ok(/COALESCE\(\(/.test(sql), 'no rows falls back to ok explicitly');
    assert.ok(/CREATE OR REPLACE FUNCTION pos_prune_terminal_carts/.test(sql));
    assert.ok(/status IN \('completed', 'expired'\)/.test(sql));
    assert.ok(/GRANT EXECUTE ON FUNCTION pos_prune_terminal_carts\(interval\) TO clothmarket/.test(sql));
  });

  await check('SYS-ADM-001: dunning pass announces each affected shop and audits per tenant', async () => {
    const { AdminPlanService } = await import('../src/modules/admin/admin-plan.service');
    const notices: { template: string; channel: string; recipient: string; tenantId: string | null }[] = [];
    const audits: { action: string; tenantId: string | null }[] = [];
    const ds = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('platform_run_dunning')) {
          return [{ dunning: 1, suspended: 1, dunning_tenants: ['t-dun'], suspended_tenants: ['t-sus'] }];
        }
        if (sql.includes('FROM subscriptions')) return [{ plan: 'Pro', current_period_end: new Date().toISOString() }];
        if (sql.includes('platform_list_staff')) return [];
        return [];
      }
    } as any;
    const shops = { findShopById: async (id: string) => ({ id, tenantId: id, name: 'Shop ' + id, status: 'approved' }) } as any;
    const svc = new AdminPlanService(shops, {} as any, ds,
      { send: async (n: any) => { notices.push({ template: n.template, channel: n.channel, recipient: n.recipient, tenantId: n.tenantId }); } } as any,
      { record: (e: any) => { audits.push({ action: e.action, tenantId: e.tenantId }); } } as any
    );
    const result = await svc.runDunning();
    assert.deepEqual(result, { dunning: 1, suspended: 1 });
    assert.ok(notices.some((n) => n.tenantId === 't-dun' && n.template === 'subscription_overdue' && n.channel === 'in_app'));
    assert.ok(notices.some((n) => n.tenantId === 't-sus' && n.template === 'subscription_suspended' && n.channel === 'in_app'));
    assert.deepEqual(audits, [
      { action: 'billing.dunning', tenantId: 't-dun' },
      { action: 'billing.dunning_suspend', tenantId: 't-sus' }
    ]);
  });

  // ---- SYS3 (v3 audit) API remediation regression checks ----

  await check('SYS3-API-004: recordPayment is a compare-and-noop, not a silent drop', async () => {
    const repo = new InMemoryOrdersRepository();
    const order = await repo.addOrder({
      id: '11111111-1111-4111-8111-111111111111',
      tenantId: 't1',
      number: 'ORD-1',
      source: 'pos',
      status: 'delivered',
      customerSnapshot: { phone: '03001112222' },
      subtotalPaisa: 100000,
      discountPaisa: 0,
      taxPaisa: 0,
      shippingPaisa: 0,
      totalPaisa: 100000,
      paidPaisa: 100000,
      codFlag: true,
      payments: [],
      items: [],
      timeline: [],
      createdAt: new Date().toISOString()
    });
    await repo.recordPayment('t1', order.id, { method: 'cash', amountPaisa: 100000 });
    // byte-identical re-record is a harmless retry
    await repo.recordPayment('t1', order.id, { method: 'cash', amountPaisa: 100000 });
    assert.equal((await repo.findOrder('t1', order.id))!.payments.length, 1, 'identical re-record is a no-op');
    // a differing second payment must surface, not be dropped
    await assert.rejects(
      () => repo.recordPayment('t1', order.id, { method: 'cash', amountPaisa: 50000 }),
      /PAYMENT_ALREADY_RECORDED/
    );
  });

  await check('SYS3-FIN-001: reverseCommission prorates against the collected amount and floors at zero', async () => {
    const repo = new InMemoryOrdersRepository();
    const order = await repo.addOrder({
      id: '22222222-2222-4222-8222-222222222222',
      tenantId: 't1',
      number: 'ORD-2',
      source: 'storefront',
      status: 'delivered',
      customerSnapshot: { phone: '03001112222' },
      subtotalPaisa: 0,
      discountPaisa: 0,
      taxPaisa: 0,
      shippingPaisa: 0,
      totalPaisa: 100000,
      paidPaisa: 80000,
      codFlag: true,
      commissionPaisa: 10000,
      payments: [],
      items: [],
      timeline: [],
      createdAt: new Date().toISOString()
    });
    // refund of half the collected amount reverses half the commission.
    const reversal = await repo.reverseCommission('t1', order.id, 40000);
    assert.equal(reversal, 5000);
    assert.equal((await repo.findOrder('t1', order.id))!.commissionPaisa, 5000);
    // a second, larger refund cannot push commission below zero.
    const second = await repo.reverseCommission('t1', order.id, 1000000);
    assert.equal(second, 5000);
    assert.equal((await repo.findOrder('t1', order.id))!.commissionPaisa, 0);
    // zero/absent commission is a no-op.
    const orderNoCommission = await repo.addOrder({
      id: '33333333-3333-4333-8333-333333333333',
      tenantId: 't1',
      number: 'ORD-3',
      source: 'pos',
      status: 'delivered',
      customerSnapshot: { phone: '03001112222' },
      subtotalPaisa: 0,
      discountPaisa: 0,
      taxPaisa: 0,
      shippingPaisa: 0,
      totalPaisa: 50000,
      paidPaisa: 50000,
      codFlag: false,
      payments: [],
      items: [],
      timeline: [],
      createdAt: new Date().toISOString()
    });
    assert.equal(await repo.reverseCommission('t1', orderNoCommission.id, 50000), 0);
  });

  await check('SYS3-API-005: explicit report from/to expand through the PKT day range (parity with /orders)', async () => {
    let capturedFrom: Date | undefined;
    let capturedTo: Date | undefined;
    const repo = {
      countSalesOrders: async () => 0,
      reportSummary: async (_t: string, from: Date, to: Date) => {
        capturedFrom = from;
        capturedTo = to;
        return { orders: [], creditNotes: [] };
      }
    };
    const svc = new ReportsService(repo as never, {} as CatalogRepository);
    await svc.sales('t1', '2026-12-02', '2026-12-02');
    // PKT = UTC+5, so the 2026-12-02 day is 2026-12-01T19:00:00Z .. 2026-12-02T18:59:59.999Z.
    assert.equal(capturedFrom!.toISOString(), '2026-12-01T19:00:00.000Z');
    assert.equal(capturedTo!.toISOString(), '2026-12-02T18:59:59.999Z');
  });

  await check('SYS3-SEC-003: refresh-token reuse of an already-revoked token revokes the family and returns REFRESH_REUSED', async () => {
    const revokedUsers: string[] = [];
    const fakeDs = {
      isInitialized: true,
      query: async (sql: string) => {
        if (sql.includes('UPDATE refresh_sessions rs')) return []; // already revoked -> zero rows
        if (sql.includes('was_revoked')) return [{ user_id: 'u1', was_revoked: true }];
        if (sql.includes('SET revoked_at = now() WHERE user_id')) {
          revokedUsers.push('u1');
          return [];
        }
        return [];
      }
    };
    const auth = new AuthService(fakeDs as never);
    await assert.rejects(
      () => auth.rotateRefreshToken('stolen-token'),
      (err: unknown) =>
        err instanceof HttpException &&
        (err.getResponse() as { code?: string }).code === 'REFRESH_REUSED'
    );
    assert.deepEqual(revokedUsers, ['u1'], 'the token family is revoked on detected reuse');
  });

  await check('SYS3-SEC-005: resolveIdentity fails closed (503) when the DB lookup throws outside development', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const fakeDs = { isInitialized: true, query: async () => { throw new Error('db down'); } };
      const auth = new AuthService(fakeDs as never);
      await assert.rejects(
        () => auth.resolveIdentity('03001234567'),
        (err: unknown) =>
          err instanceof HttpException &&
          (err.getResponse() as { code?: string }).code === 'IDENTITY_LOOKUP_UNAVAILABLE'
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  // ---- SYS4 (v4 audit) API remediation regression checks ----

  await check('SYS4-SEC-001: migration 085 routes plan writes through SECURITY DEFINER functions and drops the 081 grants', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '085_plan_upsert_security_definer.sql'), 'utf8');
    assert.ok(/CREATE OR REPLACE FUNCTION platform_insert_plan/.test(sql));
    assert.ok(/CREATE OR REPLACE FUNCTION platform_update_plan/.test(sql));
    assert.ok(/SECURITY DEFINER/.test(sql));
    assert.ok(/REVOKE INSERT, UPDATE, DELETE ON plans FROM clothmarket/.test(sql), '081 write grants are dropped');
    assert.ok(/GRANT EXECUTE ON FUNCTION platform_insert_plan\(uuid, text, bigint, bigint, jsonb, integer, bigint, boolean\) TO clothmarket/.test(sql));
    assert.ok(/GRANT EXECUTE ON FUNCTION platform_update_plan\(uuid, text, bigint, bigint, jsonb, integer, boolean, bigint, boolean\) TO clothmarket/.test(sql));
  });

  await check('SYS4-SEC-001: AdminPlanService createPlan/updatePlan call the definer functions, never direct DML', async () => {
    const { AdminPlanService } = await import('../src/modules/admin/admin-plan.service');
    const queries: string[] = [];
    const ds = {
      isInitialized: true,
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.includes('platform_update_plan')) return [{ updated: true }];
        if (sql.includes('FROM plans')) {
          return [{ id: 'p1', name: 'Pro', monthly_price_paisa: 0, yearly_price_paisa: 0, limits: '{}', commission_bps: 0, commission_cap_paisa: null, active: true }];
        }
        return [];
      }
    } as any;
    const svc = new AdminPlanService({} as any, {} as any, ds);
    await svc.createPlan({ name: 'Pro', monthly_price_paisa: 1000, yearly_price_paisa: 10000 });
    await svc.updatePlan('p1', { monthly_price_paisa: 2000 });
    const directDml = queries.filter((q) => /^\s*(INSERT INTO plans|UPDATE plans)/i.test(q));
    assert.equal(directDml.length, 0, 'no direct INSERT/UPDATE against plans');
    assert.ok(queries.some((q) => q.includes('platform_insert_plan')), 'createPlan uses the definer function');
    assert.ok(queries.some((q) => q.includes('platform_update_plan')), 'updatePlan uses the definer function');
  });

  await check('SYS4-SEC-002: POST /shops/register rejects scoped read-only support tokens', async () => {
    const { ShopPublicController } = await import('../src/modules/admin/admin.controller');
    let registered = false;
    const admin = {
      registerShop: async () => {
        registered = true;
        return { owner_user_id: 'u1', tenant_id: 't1', status: 'pending', slug: 'demo', name: 'Demo' };
      }
    } as any;
    const audit = { record: () => undefined } as any;
    const dto = { slug: 'demo', name: 'Demo', city: 'Lahore', owner_phone: '03001234567', owner_name: 'Owner', code: '123456' };
    const scopedJwt = { verify: () => ({ scoped: true, sub: 'admin-support', tenant_id: 't1' }) } as any;
    const ctrl = new ShopPublicController(admin, audit, scopedJwt);
    await assert.rejects(
      () => ctrl.register(dto as any, 'Bearer scoped-token'),
      (e: any) =>
        e instanceof HttpException &&
        e.getStatus() === 403 &&
        (e.getResponse() as { code?: string }).code === 'TOKEN_SCOPE_INVALID'
    );
    assert.equal(registered, false, 'registerShop must not run for a scoped token');

    // A non-scoped bearer token still proceeds to the public registration flow.
    const okJwt = { verify: () => ({ sub: 'owner-1', scoped: false }) } as any;
    const ctrl2 = new ShopPublicController(admin, audit, okJwt);
    const res = await ctrl2.register(dto as any, 'Bearer ok-token');
    assert.equal(registered, true);
    assert.equal((res as { owner_user_id?: string }).owner_user_id, undefined);
    assert.equal((res as { tenant_id?: string }).tenant_id, 't1');
  });

  await check('SYS4-SEC-003: migration 086 drops admin from role_name and re-maps legacy rows', () => {
    const sql = readFileSync(resolve(__dirname, '..', 'migrations', '086_drop_admin_role_enum.sql'), 'utf8');
    assert.ok(/UPDATE role_assignments SET role = 'owner' WHERE role = 'admin'/.test(sql));
    assert.ok(/CREATE TYPE role_name AS ENUM \('owner', 'staff', 'manager', 'customer'\)/.test(sql), 'new enum omits admin');
    assert.ok(/ALTER TABLE role_assignments[\s\S]*?ALTER COLUMN role TYPE role_name/.test(sql));
    assert.ok(/DROP TYPE role_name_legacy/.test(sql));
    assert.ok(!/CREATE TYPE role_name AS ENUM \([^)]*'admin'/.test(sql), 'admin must not survive in the rebuilt enum');
  });

  await check('SYS4-SEC-003: a tenant role=admin claim stays in the tenant lane (live role re-synced, admin-status check skipped)', async () => {
    const { TenantMiddleware } = await import('../src/common/tenant/tenant.middleware');
    const sqlLog: string[] = [];
    const ds = {
      query: async (sql: string) => {
        sqlLog.push(sql);
        if (/FROM tenants WHERE id = \$1/.test(sql)) return [{ status: 'approved' }];
        if (/platform_active_role/.test(sql)) {
          return [{ user_exists: true, is_blocked: false, is_admin: false, active_role: 'owner' }];
        }
        return [];
      }
    } as any;
    const mw = new TenantMiddleware(
      { verify: () => ({ role: 'admin', tenant_id: '11111111-1111-4111-8111-111111111111', sub: '22222222-2222-4222-8222-222222222222' }) } as any,
      ds
    );
    let captured: ReturnType<typeof getTenantContext>;
    await new Promise<void>((resolve) => {
      mw.use(
        { originalUrl: '/api/v1/orders', url: '/api/v1/orders', method: 'GET', headers: { authorization: 'Bearer t' } },
        { status: () => ({ json: () => undefined }), setHeader: () => undefined } as any,
        () => { captured = getTenantContext(); resolve(); }
      );
    });
    assert.equal(captured?.role, 'owner', 'the live role_assignments role (owner) replaces the stale admin claim');
    assert.equal(captured?.tenantId, '11111111-1111-4111-8111-111111111111');
    assert.ok(sqlLog.some((s) => /FROM tenants WHERE id = \$1/.test(s)), 'the tenant-status check ran');
    assert.ok(!sqlLog.some((s) => /FROM users WHERE id = \$1::uuid/.test(s)), 'the platform admin-status check never ran');
  });

  await check('SYS4-SEC-004: privileged refresh tokens get a shorter TTL and emit device-alert telemetry', async () => {
    const inserts: { role: string; expiresAtMs: number }[] = [];
    const ds = {
      isInitialized: true,
      query: async (sql: string, params: unknown[]) => {
        if (/INSERT INTO refresh_sessions/.test(sql)) {
          inserts.push({ role: String(params[2]), expiresAtMs: Number(params[4]) });
        }
        return [];
      }
    } as any;
    const stdout: string[] = [];
    const origWrite = (process.stdout as any).write.bind(process.stdout);
    (process.stdout as any).write = (chunk: unknown) => { stdout.push(String(chunk)); return true; };
    try {
      const auth = new AuthService(ds as never);
      const now = Date.now();
      await auth.issueRefreshToken('u1', '03001112222', 't1', 'customer');
      await auth.issueRefreshToken('u2', '03002223333', 't2', 'owner');
      await auth.issueRefreshToken('u3', '03003334444', undefined, 'admin');
      const DAY = 24 * 60 * 60 * 1000;
      const customer = inserts.find((i) => i.role === 'customer');
      const owner = inserts.find((i) => i.role === 'owner');
      const admin = inserts.find((i) => i.role === 'admin');
      assert.ok(customer && customer.expiresAtMs - now > 29 * DAY, 'customer keeps the 30-day window');
      assert.ok(owner && owner.expiresAtMs - now <= 8 * DAY, 'owner refresh window is shortened');
      assert.ok(admin && admin.expiresAtMs - now <= 8 * DAY, 'platform-admin refresh window is shortened');
    } finally {
      (process.stdout as any).write = origWrite;
    }
    assert.ok(stdout.some((w) => w.includes('PRIVILEGED_REFRESH_ISSUED')), 'privileged issuance emits device-alert telemetry');
  });

  await check('SYS4-DSH-002: codDelivered rejects NaN/non-integer/negative amounts with an actionable error', async () => {
    const ordersStub = {
      findOrder: async () => ({ id: 'o1', tenantId: 't1', status: 'shipped' })
    } as any;
    const service = new ShippingService(
      {} as any, ordersStub, {} as any, {} as any, {} as any, {} as any,
      new NoopUnitOfWork() as unknown as UnitOfWork,
      undefined
    );
    for (const bad of [NaN, 100.5, -1]) {
      await assert.rejects(
        () => service.codDelivered('t1', 'o1', bad, 'u1'),
        (e: any) =>
          e instanceof HttpException &&
          e.getStatus() === 400 &&
          (e.getResponse() as { code?: string }).code === 'COD_AMOUNT_INVALID',
        `amount ${String(bad)} must be rejected as an invalid COD amount`
      );
    }
  });

  // ---- qa-08 (6.10): per-module unit specs (services against repository seams) ----
  // SYS5-API-001..003/006: email-login 2FA regression specs (must stay wired so
  // the module's coverage counts against its floor).
  await runAuth2faSpecs(check);
  await runOrdersSpecs(check);
  await runTenantMiddlewareSpecs(check);
  await runReturnsSpecs(check);
  await runNotificationsSpecs(check);
  await runCatalogSpecs(check);
  await runLoyaltySpecs(check);
  await runBillingSpecs(check);
  await runCustomersSpecs(check);
  // ---- AUD-C1-048: first specs for staff + public-api so they register in coverage ----
  await runStaffSpecs(check);
  await runPublicApiSpecs(check);

  // ---- ARCH-009 (6.2): byte-golden PDF snapshots ----
  await runPdfGoldenSpecs(check);

  // ---- ARCH-010 (6.3): repository parity (in-memory half) + DEV-002 boot gate ----
  await runOrdersRepoContract(check, () => new InMemoryOrdersRepository());
  await runCatalogRepoContract(check, () => new InMemoryCatalogRepository());
  await runBootGateCheck(check);

  finish();
}

void runUnitTests().catch((err) => {
  console.error('Unit tests failed:', err);
  process.exitCode = 1;
});
