// APIDB-002 contract test — every documented example must be postable.
//
// Layer 1 (HTTP): extracts the worked examples from docs/API-Spec.md and
// posts them verbatim against the live API on a fresh tenant per run.
// Layer 2 (DTO): for every POST/PATCH request body in docs/openapi.yaml,
// builds a body containing every documented property and validates it
// against the matching DTO with the same options as the server's
// ValidationPipe when FORBID_NON_WHITELISTED=true — any documented field
// the API would drop or reject fails CI.
//
//   pnpm --filter @clothmarket/api test:contract
//   (requires the API running; CI sets FORBID_NON_WHITELISTED=true)

import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { config as loadEnv } from 'dotenv';
import { load } from 'js-yaml';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateProductDto,
  UpdateProductDto,
  AdjustStockDto,
  VariantInputDto,
  UpdateVariantDto,
  UpdateCategoryDto,
  CategoryDto,
  PresignedMediaUrlDto
} from '../src/modules/catalog/dto/catalog.dto';
import { OpenCartDto, AddItemDto, DiscountDto, CustomerDto, CheckoutDto, QuoteDto, ReturnDto, SingleCheckoutDto } from '../src/modules/pos/dto/pos.dto';
import {
  OtpRequestDto,
  OtpVerifyDto,
  PinVerifyDto,
  TwoFaEnrollDto,
  TwoFaDisableDto,
  TwoFaVerifyDto,
  RefreshTokenDto,
  LogoutDto,
  PinSetDto,
  PasswordLoginDto,
  PasswordLoginVerifyDto
} from '../src/modules/auth/dto/otp.dto';
import { OrderStatusDto, VoidInvoiceDto } from '../src/modules/orders/dto/orders.dto';
import { ApproveReturnDto, RejectReturnDto } from '../src/modules/returns/dto/returns.dto';
import {
  StorefrontCartQuoteDto,
  StorefrontCheckoutDto,
  StorefrontCustomerDto,
  ReturnCreateDto,
  ReturnByTokenCreateDto,
  StorefrontOtpRequestDto,
  StorefrontOtpVerifyDto,
  StorefrontAddressesDto,
  StorefrontProfileDto,
  StorefrontDisputeDto,
  StorefrontReportDto
} from '../src/modules/storefront/dto/storefront.dto';
import {
  ZoneDto,
  UpdateZoneDto,
  FulfillDto,
  CodDeliveredDto,
  CourierProviderDto,
  UpdateCourierProviderDto,
  PickupCodeDto
} from '../src/modules/shipping/shipping.controller';
import { CreateCustomerDto, MergeDto, UpdateCustomerDto } from '../src/modules/customers/customers.controller';
import {
  SupportCodeDto,
  SupportSessionDto,
  SuspendShopDto,
  SubscribeShopDto,
  AdminPlanDto,
  UpdateAdminPlanDto,
  PlatformSettingDto,
  UserStatusDto,
  RegisterShopDto,
  UpdateShopSettingsDto,
  ResolveReportDto,
  RemedyReportDto,
  ModerateReportDto,
  BulkReportsDto
} from '../src/modules/admin/admin.controller';
import { ApiKeyCreateDto, WebhookCreateDto } from '../src/modules/integrations/integrations.controller';
import { InviteStaffDto, UpdateRoleDto } from '../src/modules/staff/staff.controller';
import { SubscribeDto, CancelDto } from '../src/modules/billing/billing.controller';
import { recordFailure } from './lib/failure-dump';

loadEnv({ path: join(__dirname, '..', '..', '..', '.env') });

const BASE = process.env.E2E_BASE ?? 'http://localhost:3000/api/v1';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://clothmarket:clothmarket_dev@localhost:5432/clothmarket';
const SUPER_URL = process.env.PG_SUPER_URL;
const DOCS_DIR = join(__dirname, '..', '..', '..', 'docs');
const PRO_PLAN = '10000000-0000-4000-8000-000000000004';

let passed = 0;
let failed = 0;


function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) {
    passed += 1;
    console.log('  [PASS] ' + name);
  } else {
    failed += 1;
    console.error('  [FAIL] ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 300) : ''));
    recordFailure('contract.spec', name, detail !== undefined ? JSON.stringify(detail).slice(0, 1000) : '');
  }
}

async function pg(sql: string, params: unknown[] = []): Promise<void> {
  const client = new Client({ connectionString: SUPER_URL ?? DATABASE_URL });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}

async function api(
  path: string,
  method = 'GET',
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: any }> {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, json };
}

// Fresh tenant per run so the worked examples' fixed SKUs stay idempotent.
async function seedTenant(): Promise<{ tenantId: string; headers: Record<string, string> }> {
  const tenantId = crypto.randomUUID();
  const slug = 'contract-' + tenantId.slice(0, 8);
  await pg(
    "INSERT INTO tenants (id, slug, name, status) VALUES ($1, $2, 'Contract Test Shop', 'approved')",
    [tenantId, slug]
  );
  await pg(
    `INSERT INTO subscriptions (tenant_id, plan_id, cycle, status, current_period_end)
     SELECT $1, $2, 'monthly', 'active', now() + interval '1 year'`,
    [tenantId, PRO_PLAN]
  );
  return { tenantId, headers: { 'X-Dev-Tenant-Id': tenantId, 'X-Dev-User-Id': 'contract-owner' } };
}

// Extract the 4-space-indented JSON code blocks from a worked-example section.
function extractExample(md: string, heading: string): { request: any; response?: any } {
  const section = md.split('### ' + heading)[1];
  if (!section) throw new Error('Example section not found in docs/API-Spec.md: ' + heading);
  const part = section.split(/\n### /)[0];
  const blocks = [...part.matchAll(/\n    (\{[\s\S]*?\n    \})/g)].map((m) => JSON.parse(m[1]));
  if (blocks.length < 1) throw new Error('No JSON request block found in example: ' + heading);
  return { request: blocks[0], response: blocks[1] };
}

async function layer1WorkedExamples(): Promise<void> {
  console.log('--- Layer 1: worked examples posted verbatim over HTTP ---');
  const md = fs.readFileSync(join(DOCS_DIR, 'API-Spec.md'), 'utf8');
  const { headers } = await seedTenant();

  // Example B — create product with variants.
  const exB = extractExample(md, 'Example B — Create product with variants (FR-CAT-003)');
  const b = await api('/products', 'POST', exB.request, headers);
  check('Example B: POST /products returns 201', b.status === 201, b.json);
  check(
    'Example B: response contains variants with ids',
    b.status === 201 && Array.isArray(b.json?.variants) && b.json.variants.length === 3,
    b.json
  );

  // Example A — POS checkout. Seed one zero-tax variant priced exactly at the
  // example's payment total (558000) so the verbatim payments balance.
  const seed = await api(
    '/products',
    'POST',
    {
      name: 'Contract Checkout Seed ' + Date.now(),
      taxClass: 'zero',
      status: 'active',
      variants: [{ sku: 'CONTRACT-CHK-' + Date.now(), pricePaisa: 558000, stock: 5 }]
    },
    headers
  );
  const variantId = seed.json?.variants?.[0]?.id ?? '';
  const cart = await api('/pos/carts', 'POST', { device_id: 'contract-dev' }, headers);
  await api('/pos/carts/' + cart.json.id + '/items', 'POST', { variantId, qty: 1 }, headers);
  const exA = extractExample(md, 'Example A — POS checkout (FR-POS-003/005, BR-04)');
  // The doc's cart id is illustrative; the BODY is posted verbatim.
  const a = await api('/pos/carts/' + cart.json.id + '/checkout', 'POST', exA.request, {
    ...headers,
    'Idempotency-Key': crypto.randomUUID()
  });
  check('Example A: POST /pos/carts/{id}/checkout returns 201', a.status === 201, a.json);
  check('Example A: change_due_paisa is 0 as documented', a.status === 201 && a.json?.change_due_paisa === 0, a.json);

  // PERF-004 (4.4): set-based multi-line checkout — per-variant stock
  // decrements by line qty and one stock_movement row per line.
  const multiSeed = await api(
    '/products',
    'POST',
    {
      name: 'Contract Multi Checkout ' + Date.now(),
      taxClass: 'zero',
      status: 'active',
      variants: [
        { sku: 'CONTRACT-MULTI-A-' + Date.now(), pricePaisa: 10000, stock: 4 },
        { sku: 'CONTRACT-MULTI-B-' + Date.now(), pricePaisa: 20000, stock: 3 }
      ]
    },
    headers
  );
  const multiVariants = (multiSeed.json?.variants ?? []) as { id: string; stock: number }[];
  check('PERF-004: contract multi-line seed created', multiSeed.status === 201 && multiVariants.length === 2, multiSeed.json);
  if (multiVariants.length === 2) {
    const multiCart = await api('/pos/carts', 'POST', { device_id: 'contract-multi' }, headers);
    await api('/pos/carts/' + multiCart.json.id + '/items', 'POST', { variantId: multiVariants[0].id, qty: 2 }, headers);
    await api('/pos/carts/' + multiCart.json.id + '/items', 'POST', { variantId: multiVariants[1].id, qty: 3 }, headers);
    const multi = await api('/pos/carts/' + multiCart.json.id + '/checkout', 'POST', { payments: [{ method: 'cash', amountPaisa: 80000 }] }, {
      ...headers,
      'Idempotency-Key': crypto.randomUUID()
    });
    check('PERF-004: 5-line POS checkout returns 201', multi.status === 201, multi.json);
    const afterA = await api('/products/' + multiSeed.json.id, 'GET', undefined, headers);
    const afterAVariants = (afterA.json?.variants ?? []) as { id: string; stock: number }[];
    check(
      'PERF-004: per-variant stock decremented by line qty',
      afterA.status === 200 &&
        afterAVariants.find((v) => v.id === multiVariants[0].id)?.stock === multiVariants[0].stock - 2 &&
        afterAVariants.find((v) => v.id === multiVariants[1].id)?.stock === multiVariants[1].stock - 3,
      afterA.json
    );
    const movA = await api('/stock-movements?variant=' + multiVariants[0].id + '&page_size=100', 'GET', undefined, headers);
    const movB = await api('/stock-movements?variant=' + multiVariants[1].id + '&page_size=100', 'GET', undefined, headers);
    check(
      'PERF-004: one stock_movement row per checkout line',
      (movA.json?.meta?.total ?? 0) >= 1 && (movB.json?.meta?.total ?? 0) >= 1,
      [movA.json, movB.json]
    );
  }
}

// --- Layer 2: every documented request body must validate against its DTO ---

const DTO_BY_PATH: Record<string, { dto?: any; skip?: string; strip?: string[] }> = {
  'POST /auth/login': { dto: PasswordLoginDto },
  'POST /auth/login/verify': { dto: PasswordLoginVerifyDto },
  'POST /auth/otp/request': { dto: OtpRequestDto },
  'POST /auth/otp/verify': { dto: OtpVerifyDto },
  'POST /auth/pin/verify': { dto: PinVerifyDto },
  'POST /auth/2fa/enroll': { dto: TwoFaEnrollDto },
  'POST /auth/2fa/disable': { dto: TwoFaDisableDto },
  'POST /auth/2fa/verify': { dto: TwoFaVerifyDto },
  'POST /auth/refresh': { dto: RefreshTokenDto },
  'POST /auth/logout': { dto: LogoutDto },
  'POST /auth/pin/set': { dto: PinSetDto },
  'POST /products': { dto: CreateProductDto },
  'PATCH /products/{productId}': { dto: UpdateProductDto },
  'POST /products/{productId}/variants': { dto: VariantInputDto },
  'PATCH /products/{productId}/variants/{variantId}': { dto: UpdateVariantDto },
  'PATCH /categories/{categoryId}': { dto: UpdateCategoryDto },
  'POST /products/{productId}/variants/{variantId}/stock/adjust': { dto: AdjustStockDto },
  'POST /catalog/media/presigned-url': { dto: PresignedMediaUrlDto },
  'POST /categories': { dto: CategoryDto },
  // Inline { codes, format } body without a class-validator DTO on the controller.
  'POST /labels/batch': { skip: 'inline {codes, format} body; controller has no class-validator DTO' },
  'POST /pos/carts': { dto: OpenCartDto },
  'POST /pos/carts/{cartId}/items': { dto: AddItemDto },
  'POST /pos/carts/{cartId}/discount': { dto: DiscountDto },
  'POST /pos/carts/{cartId}/customer': { dto: CustomerDto },
  // customer is an unvalidated passthrough object on CheckoutDto (no
  // @ValidateNested), so it is stripped before the DTO validation.
  'POST /pos/carts/{cartId}/checkout': { dto: CheckoutDto, strip: ['customer'] },
  'POST /pos/checkout': { dto: SingleCheckoutDto },
  'POST /pos/quote': { dto: QuoteDto },
  'POST /pos/returns': { dto: ReturnDto },
  'POST /orders/{orderId}/status': { dto: OrderStatusDto },
  'POST /orders/{orderId}/fulfill': { dto: FulfillDto },
  'POST /orders/{orderId}/cod-delivered': { dto: CodDeliveredDto },
  'POST /orders/{orderId}/pickup-code': { dto: PickupCodeDto },
  'POST /invoices/{invoiceId}/void': { dto: VoidInvoiceDto },
  'POST /shipping/zones': { dto: ZoneDto },
  'PATCH /shipping/zones/{zoneId}': { dto: UpdateZoneDto },
  'POST /shipping/couriers': { dto: CourierProviderDto },
  'PATCH /shipping/couriers/{providerId}': { dto: UpdateCourierProviderDto },
  'POST /customers/merge': { dto: MergeDto },
  'POST /customers': { dto: CreateCustomerDto },
  'PATCH /customers/{customerId}': { dto: UpdateCustomerDto },
  'POST /s/{slug}/checkout': { dto: StorefrontCheckoutDto },
  'POST /s/{slug}/cart/quote': { dto: StorefrontCartQuoteDto },
  'POST /returns': { dto: ReturnCreateDto },
  'POST /returns/{id}/approve': { dto: ApproveReturnDto },
  'POST /returns/{id}/reject': { dto: RejectReturnDto },
  'POST /returns/by-token/{token}': { dto: ReturnByTokenCreateDto },
  'POST /storefront/otp/request': { dto: StorefrontOtpRequestDto },
  'POST /storefront/otp/verify': { dto: StorefrontOtpVerifyDto },
  'PATCH /storefront/me/addresses': { dto: StorefrontAddressesDto },
  'PATCH /storefront/me/profile': { dto: StorefrontProfileDto },
  'POST /storefront/disputes': { dto: StorefrontDisputeDto },
  'POST /storefront/reports': { dto: StorefrontReportDto },
  'POST /admin/shops/{shopId}/support-session': { dto: SupportSessionDto },
  'POST /admin/support-session/exchange': { dto: SupportCodeDto },
  'POST /admin/shops/{shopId}/suspend': { dto: SuspendShopDto },
  'POST /admin/shops/{shopId}/reject': { dto: SuspendShopDto },
  'POST /admin/shops/{shopId}/delete': { dto: SuspendShopDto },
  'POST /admin/shops/{shopId}/subscribe': { dto: SubscribeShopDto },
  'POST /admin/shops/{shopId}/subscription/cancel': { dto: SuspendShopDto },
  'POST /admin/plans': { dto: AdminPlanDto },
  'PATCH /admin/plans/{planId}': { dto: UpdateAdminPlanDto },
  'PATCH /admin/platform/settings': { dto: PlatformSettingDto },
  'POST /admin/users/{userId}/status': { dto: UserStatusDto },
  'POST /admin/reports/{id}/resolve': { dto: ResolveReportDto },
  'POST /admin/reports/{id}/remedy': { dto: RemedyReportDto },
  'POST /admin/reports/{id}/moderate': { dto: ModerateReportDto },
  'POST /admin/reports/bulk': { dto: BulkReportsDto },
  'POST /shops/register': { dto: RegisterShopDto },
  'PATCH /shop/settings': { dto: UpdateShopSettingsDto },
  'POST /subscriptions/subscribe': { dto: SubscribeDto },
  'POST /subscriptions/cancel': { dto: CancelDto },
  'POST /staff/invite': { dto: InviteStaffDto },
  'PATCH /staff/{userId}': { dto: UpdateRoleDto },
  'POST /api-keys': { dto: ApiKeyCreateDto },
  'POST /webhooks': { dto: WebhookCreateDto }
};

// Realistic values for decorator-constrained fields (everything else is
// derived from the schema: enum first value, integer 1, string 'test',
// string+format:uuid a fixed UUID, array [one item]).
const VALUE_OVERRIDES: Record<string, unknown> = {
  phone: '03001234567',
  email: 'test@example.com',
  pin: '1234',
  code: '123456',
  totp: '123456',
  // Must satisfy BOTH @IsUrl (TLD required) and IMAGE_HOST_ALLOWLIST_RE
  // (default S3 host / localhost / PUBLIC_MEDIA_BASE_URL); the default S3
  // host is the only value that passes both in CI.
  images: ['https://storage.clothmarket.pk/i/test.jpg'],
  url: 'https://example.com/hook'
};

function valueFor(spec: any, prop: string, refs: any): unknown {
  if (spec.example !== undefined) return spec.example;
  if (spec.enum) return spec.enum[0];
  if (spec.$ref) return valueFor(refs[spec.$ref.replace('#/components/schemas/', '')] ?? {}, prop, refs);
  if (VALUE_OVERRIDES[prop] !== undefined) return VALUE_OVERRIDES[prop];
  switch (spec.type) {
    case 'integer':
      return 1;
    case 'number':
      return 1;
    case 'boolean':
      return true;
    case 'array':
      return [valueFor(spec.items ?? {}, prop, refs)];
    case 'object':
      return buildBody(spec, refs);
    default:
      return spec.format === 'uuid' ? '00000000-0000-4000-8000-000000000000' : 'test';
  }
}

function buildBody(schema: any, refs: any): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries((schema.properties ?? {}) as Record<string, any>)) {
    body[name] = valueFor(spec, name, refs);
  }
  return body;
}

async function layer2bPhoneGateUnification(): Promise<void> {
  console.log('--- Layer 2b: one shared phone gate across DTOs (ARCH-013) ---');
  type DtoConstructor = new () => object;
  const cases: Array<[string, DtoConstructor, Record<string, unknown>]> = [
    ['OtpRequestDto', OtpRequestDto, { phone: '0300-1234567', purpose: 'login' }],
    ['CustomerDto', CustomerDto, { phone: '0300-1234567' }],
    ['CreateCustomerDto', CreateCustomerDto, { phone: '+92 300-1234567' }],
    ['StorefrontCustomerDto', StorefrontCustomerDto, { name: 'Test', phone: '0300 1234567', address: 'Test Town' }],
    ['StorefrontOtpRequestDto', StorefrontOtpRequestDto, { slug: 'demo', phone: '+92 300-1234567' }],
    ['InviteStaffDto', InviteStaffDto, { phone: '0300-1234567', role: 'staff' }]
  ];
  for (const [name, dto, body] of cases) {
    const errors = await validate(plainToInstance(dto, body), {
      whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true
    });
    check('Layer 2b: ' + name + ' accepts formatted phone', errors.length === 0,
      errors.map((e) => ({ property: e.property, constraints: e.constraints })));
  }
  const bad = await validate(plainToInstance(OtpRequestDto, { phone: '123', purpose: 'login' }), {
    whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true
  });
  check('Layer 2b: OtpRequestDto rejects too-short phone', bad.length > 0);
}

async function layer3WebhookContract(): Promise<void> {
  console.log('--- Layer 3: webhook delivery contract (APIDB-014) ---');
  const md = fs.readFileSync(join(DOCS_DIR, 'API-Spec.md'), 'utf8');
  const section = md.split('## 11. Webhooks')[1]?.split('\n## ')[0] ?? '';
  check('spec §11 documents the tenant_slug payload field', /tenant_slug/.test(section));
  check('spec §11 documents the signed t=,v1= timestamp format', /t=.*,v1=/.test(section));
  check('spec §11 documents the 300s replay-tolerance window', /300s/.test(section));
  check(
    'spec §11 documents owner notification + audit on disable',
    /webhook_disabled/.test(section) && /webhook\.disable/.test(section)
  );
}

async function layer2OpenapiSchemas(): Promise<void> {
  console.log('--- Layer 2: every documented request body validates against its DTO ---');
  const doc: any = load(fs.readFileSync(join(DOCS_DIR, 'openapi.yaml'), 'utf8'));
  const schemas = doc.components?.schemas ?? {};
  for (const [pathKey, methods] of Object.entries(doc.paths ?? {}) as [string, any][]) {
    for (const method of ['post', 'patch']) {
      const op = methods?.[method];
      if (!op?.requestBody?.content?.['application/json']?.schema) continue;
      const key = method.toUpperCase() + ' ' + pathKey;
      const entry = DTO_BY_PATH[key];
      check('Layer 2: ' + key + ' is in the DTO mapping table (or skipped)', !!entry, undefined);
      if (!entry || entry.skip) {
        if (entry?.skip) console.log('  [SKIP] ' + key + ' — ' + entry.skip);
        continue;
      }
      const rawSchema = op.requestBody.content['application/json'].schema;
      // Resolve a top-level $ref so referenced request schemas build real bodies.
      const schema = rawSchema?.$ref
        ? schemas[rawSchema.$ref.replace('#/components/schemas/', '')] ?? {}
        : rawSchema;
      const body = buildBody(schema, schemas);
      for (const field of entry.strip ?? []) delete body[field];
      const instance = plainToInstance(entry.dto, body) as object;
      const errors = await validate(instance, {
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true
      });
      check(
        'Layer 2: ' + key + ' body validates with forbidNonWhitelisted',
        errors.length === 0,
        errors.map((e) => ({ property: e.property, constraints: e.constraints }))
      );
    }
  }
}

// Layer 4: whitelisted query DTOs reject unknown params under
// FORBID_NON_WHITELISTED (APIDB-004). Skipped locally when the flag is off;
// CI sets it (ci.yml). The /orders and /products checks must carry the seeded
// dev-tenant headers so tenant.middleware lets the request reach the pipe —
// only the public /s/{slug}/products route is header-free.
async function layer4UnknownQueryParams(): Promise<void> {
  if (process.env.FORBID_NON_WHITELISTED !== 'true') {
    console.log('  [SKIP] FORBID_NON_WHITELISTED is not set — Layer 4 cannot prove the');
    console.log('         server rejects unknown query params. CI sets it.');
    return;
  }
  console.log('--- Layer 4: unknown query params are rejected (APIDB-004) ---');
  const { headers } = await seedTenant();
  const ordersRes = await api('/orders?source=pos', 'GET', undefined, headers);
  check('Layer 4: GET /orders?source=pos rejected 400', ordersRes.status === 400, ordersRes.status);
  const productsRes = await api('/products?foo=1', 'GET', undefined, headers);
  check('Layer 4: GET /products?foo=1 rejected 400', productsRes.status === 400, productsRes.status);
  // Public route: the ValidationPipe runs before slug resolution.
  const sfRes = await api('/s/any-slug/products?size=M', 'GET');
  check('Layer 4: GET /s/{slug}/products?size=M rejected 400', sfRes.status === 400, sfRes.status);
}

async function main(): Promise<void> {
  console.log('================================================================');
  console.log('API DOC CONTRACT SUITE (APIDB-002)');
  console.log('================================================================\n');
  if (process.env.FORBID_NON_WHITELISTED !== 'true') {
    console.log('  [WARN] FORBID_NON_WHITELISTED is not set — Layer 1 cannot prove the');
    console.log('         server rejects unknown fields. CI sets it; keep it on locally too.\n');
  }
  await layer1WorkedExamples();
  await layer3WebhookContract();
  await layer2OpenapiSchemas();
  await layer2bPhoneGateUnification();
  await layer4UnknownQueryParams();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

void main();
