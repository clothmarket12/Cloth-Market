// APIDB-011 route-coverage gate — static diff of the Nest route table against
// docs/openapi.yaml in BOTH directions, a cross-check of every endpoint row in
// docs/API-Spec.md, and public-path security-annotation checks derived from
// the tenant.middleware.ts bypass list. No server and no DB are needed.
//
//   pnpm --filter @clothmarket/api test:openapi

import 'reflect-metadata';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { getMetadataStorage } from 'class-validator';
import { CatalogListQueryDto } from '../src/modules/catalog/dto/catalog.dto';
import { OrdersListQueryDto } from '../src/modules/orders/dto/orders.dto';
import { MarketplaceSearchQueryDto, StorefrontProductsQueryDto } from '../src/modules/storefront/dto/storefront.dto';
import { AuditLogQueryDto, ListShopsQueryDto } from '../src/modules/admin/dto/admin-query.dto';
import { CustomersListQueryDto } from '../src/modules/customers/dto/customers.dto';
import { ReturnsListQueryDto } from '../src/modules/returns/dto/returns-query.dto';
import { ReportsExportQueryDto, SalesTrendQueryDto } from '../src/modules/reports/dto/reports.dto';
import { recordFailure } from './lib/failure-dump';

const API_SRC = join(__dirname, '..', 'src');
const DOCS_DIR = join(__dirname, '..', '..', '..', 'docs');
const OPENAPI_PATH = join(DOCS_DIR, 'openapi.yaml');
const API_SPEC_PATH = join(DOCS_DIR, 'API-Spec.md');
const PREFIX = '/api/v1';

const HTTP_METHODS = ['get', 'post', 'patch', 'put', 'delete', 'head', 'options'] as const;
const METHOD_DECORATORS = ['Get', 'Post', 'Patch', 'Put', 'Delete', 'Head', 'Options', 'All'];

let passed = 0;
let failed = 0;


function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) {
    passed += 1;
    console.log('  [PASS] ' + name);
  } else {
    failed += 1;
    console.error('  [FAIL] ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''));
    recordFailure('openapi-coverage.spec', name, detail !== undefined ? JSON.stringify(detail).slice(0, 1000) : '');
  }

}


interface AppRoute {
  key: string; // METHOD|/api/v1/path  (Express :param normalized to {param})
  where: string; // file:line
  method: string; // lower-case HTTP verb
  statusCode: string; // effective success code (@HttpCode or the Nest default)
  // SYS2-backend-api-003: the handler reads @Headers('x-elevation-token').
  readsElevation: boolean;
}

// --- Layer A input: every controller-decorated route, with completeness guards ---

function listControllerFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listControllerFiles(p));
    else if (e.name.endsWith('.controller.ts')) out.push(p);
  }
  return out;
}

function scanControllers(): AppRoute[] {
  const routes: AppRoute[] = [];
  const parseFailures: string[] = [];
  for (const file of listControllerFiles(API_SRC).sort()) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    let controller: string | null = null;
    let controllerLine = 0;
    lines.forEach((line, idx) => {
      const lineno = idx + 1;
      const controllerMatch = line.match(/@Controller\(\s*(['"])([^'"]*)\1\s*\)/) ?? line.match(/@Controller\(\s*\)/);
      if (/@Controller\s*\(/.test(line)) {
        if (!controllerMatch) {
          parseFailures.push(file + ':' + lineno + ' (unparseable @Controller)');
          return;
        }
        controller = controllerMatch[2] ?? '';
        controllerLine = lineno;
        return;
      }
      if (!/^\s*@(Get|Post|Patch|Put|Delete|Head|Options|All)\s*\(/.test(line)) return;
      const withArg = line.match(/@(Get|Post|Patch|Put|Delete|Head|Options|All)\(\s*(['"])([^'"]*)\2\s*\)/);
      const withoutArg = line.match(/@(Get|Post|Patch|Put|Delete|Head|Options|All)\(\s*\)/);
      if (!withArg && !withoutArg) {
        parseFailures.push(file + ':' + lineno + ' (unparseable method decorator)');
        return;
      }
      const method = (withArg?.[1] ?? withoutArg![1]).toUpperCase();
      const arg = withArg?.[3] ?? '';
      const full = ('/' + (controller ? controller + '/' : '') + arg).replace(/\/+/g, '/').replace(/\/$/, '');
      if (full === '/') return; // ignore the root route
      const normalized = full.replace(/:(\w+)/g, '{$1}');
      // SYS-API-008: the effective success code is @HttpCode(N) when present,
      // else the Nest default (201 for POST, 200 otherwise).
      let statusCode = method === 'POST' ? '201' : '200';
      for (let look = idx + 1; look < Math.min(idx + 6, lines.length); look++) {
        if (/^\s*@(Get|Post|Patch|Put|Delete|Head|Options|All)\s*\(/.test(lines[look])) break;
        const hc = lines[look].match(/@HttpCode\(\s*(\d{3})\s*\)/);
        if (hc) {
          statusCode = hc[1];
          break;
        }
      }
      // SYS2-backend-api-003: remember whether this handler reads the
      // PIN-elevation header, so Layer F can assert the documented header name
      // matches the code (X-Elevation-Token, never the legacy X-Pos-Elevation).
      let readsElevation = false;
      for (let look = idx + 1; look < Math.min(idx + 40, lines.length); look++) {
        const paramLine = lines[look];
        if (/@(Get|Post|Patch|Put|Delete|Head|Options|All)\s*\(/.test(paramLine) || /@Controller\s*\(/.test(paramLine)) break;
        if (/@Headers\(\s*(['"])x-elevation-token\1/.test(paramLine)) {
          readsElevation = true;
          break;
        }
        // End of the parameter list: the closing ") {" line or a single-line
        // signature (checked after the @Headers match above).
        if (
          /^\s*\)\s*\{/.test(paramLine) ||
          /^\s*(?:public |private |protected )?(?:async )?\w+\([^)]*\)\s*\{/.test(paramLine)
        ) {
          break;
        }
      }
      routes.push({
        key: method + '|' + PREFIX + normalized,
        where: file + ':' + lineno,
        method: method.toLowerCase(),
        statusCode,
        readsElevation
      });
    });
  }
  check('scan: every @Controller and method decorator could be parsed', parseFailures.length === 0, parseFailures);
  check('scan: at least 100 controller routes were found (sanity)', routes.length >= 100, routes.length);
  return routes;
}

function loadSpecOps(): Map<string, string> {
  const doc: any = load(fs.readFileSync(OPENAPI_PATH, 'utf8'));
  const ops = new Map<string, string>(); // key -> spec path
  for (const [specPath, methods] of Object.entries(doc.paths ?? {}) as [string, any][]) {
    for (const m of HTTP_METHODS) {
      if (methods[m]) ops.set(m.toUpperCase() + '|' + PREFIX + specPath, specPath);
    }
  }
  return ops;
}

// --- Layer C input: public-path rules mirroring tenant.middleware.ts bypass list ---

// (path, method) pairs the tenant middleware forwards without bearer auth or
// tenant resolution; the spec must mark them security: [].
const PUBLIC_EMPTY: Record<string, true> = {
  'POST|/auth/login': true,
  'POST|/auth/login/verify': true,
  'POST|/auth/otp/request': true,
  'POST|/auth/otp/verify': true,
  'POST|/auth/refresh': true,
  'POST|/auth/logout': true,
  'GET|/health': true,
  'GET|/metrics': true,
  'GET|/s/{slug}': true,
  'GET|/s/{slug}/zones': true,
  'GET|/s/{slug}/products': true,
  'GET|/s/{slug}/products/{productId}': true,
  'POST|/s/{slug}/checkout': true,
  'GET|/s/{slug}/checkout/{key}/status': true,
  'POST|/s/{slug}/cart/quote': true,
  'GET|/track/{orderNumber}': true,
  'GET|/track/by-token/{token}': true,
  'POST|/returns': true,
  'POST|/returns/by-token/{token}': true,
  'POST|/storefront/otp/request': true,
  'POST|/storefront/otp/verify': true,
  'POST|/storefront/disputes': true,
  'POST|/storefront/reports': true,
  'POST|/shops/register': true,
  'GET|/plans': true,
  'GET|/marketplace/search': true,
  'GET|/marketplace/shops': true
};

// Bypassed by the tenant middleware but authenticated by the handler itself
// with a customer Bearer token — must stay bearerAuth.
const BEARER_EXPLICIT: Record<string, true> = {
  'GET|/storefront/me': true,
  'PATCH|/storefront/me/addresses': true,
  'PATCH|/storefront/me/profile': true
};

// --- Layer A: bidirectional route diff ---

function layerARouteCoverage(appRoutes: AppRoute[], specOps: Map<string, string>): void {
  console.log('--- Layer A: controller routes <-> docs/openapi.yaml (both directions) ---');
  const appKeys = new Set(appRoutes.map((r) => r.key));
  const specKeys = new Set(specOps.keys());

  let missing = 0;
  for (const r of appRoutes) {
    if (!specKeys.has(r.key)) {
      missing += 1;
      check('coverage: ' + r.key.replace('|', ' ') + ' is documented in openapi.yaml', false, 'controller at ' + r.where);
    }
  }
  check('coverage: no controller route is missing from openapi.yaml', missing === 0, missing + ' undocumented route(s)');

  // Routes that legitimately have no controller decorator (e.g. routes
  // registered directly in main.ts). Intentionally empty today.
  const SPEC_ONLY_ALLOWLIST: string[] = [];
  let stale = 0;
  for (const key of specKeys) {
    if (!appKeys.has(key) && !SPEC_ONLY_ALLOWLIST.includes(key)) {
      stale += 1;
      check('coverage: ' + key.replace('|', ' ') + ' in openapi.yaml has a matching controller route', false, specOps.get(key));
    }
  }
  check('coverage: no openapi operation is stale (missing controller)', stale === 0, stale + ' stale operation(s)');
}

// --- Layer B: API-Spec.md endpoint rows must exist in openapi.yaml ---

function layerBApiSpecRows(specOps: Map<string, string>): void {
  console.log('--- Layer B: every docs/API-Spec.md endpoint row exists in openapi.yaml ---');
  const md = fs.readFileSync(API_SPEC_PATH, 'utf8');
  const normalizedSpec = new Set(
    [...specOps.keys()].map((k) => k.replace(/\{[^}]+\}/g, '{}'))
  );
  let rows = 0;
  let bad = 0;
  for (const line of md.split('\n')) {
    const m = line.match(/^\|\s*(GET|POST|PATCH|PUT|DELETE)\s+(\/[^\s|?]+)(?:\?[^\s|]*)?\s*\|/);
    if (!m) continue;
    rows += 1;
    const key = m[1] + '|' + PREFIX + m[2].replace(/\{[^}]+\}/g, '{}');
    const ok = normalizedSpec.has(key);
    if (!ok) bad += 1;
    check('apispec: ' + m[1] + ' ' + m[2] + ' row exists in openapi.yaml', ok, undefined);
  }
  check('apispec: every endpoint table row is a real openapi operation', bad === 0, bad + ' stale row(s)');
  check('apispec: at least 20 endpoint rows were scanned (sanity)', rows >= 20, rows);
}

// --- Layer C: security annotations match the tenant.middleware bypass list ---

function hasBearer(security: any): boolean {
  return Array.isArray(security) && security.some((s: any) => s && typeof s === 'object' && 'bearerAuth' in s);
}

function isApiKeyOnly(security: any): boolean {
  return (
    Array.isArray(security) &&
    security.length > 0 &&
    security.every((s: any) => s && typeof s === 'object' && 'apiKey' in s)
  );
}

function layerCSecurityAnnotations(): void {
  console.log('--- Layer C: security annotations match tenant.middleware.ts bypass list ---');
  const doc: any = load(fs.readFileSync(OPENAPI_PATH, 'utf8'));
  for (const [specPath, methods] of Object.entries(doc.paths ?? {}) as [string, any][]) {
    for (const m of HTTP_METHODS) {
      const op = methods[m];
      if (!op) continue;
      const key = m.toUpperCase() + '|' + specPath;
      const security = op.security ?? null;
      if (specPath.startsWith('/pub/')) {
        check('security: ' + key + ' uses the apiKey scheme', isApiKeyOnly(security), security);
      } else if (PUBLIC_EMPTY[key]) {
        check(
          'security: ' + key + ' is public (tenant middleware bypass) and annotated security: []',
          Array.isArray(security) && security.length === 0,
          security
        );
      } else if (BEARER_EXPLICIT[key]) {
        check('security: ' + key + ' keeps its customer bearerAuth', hasBearer(security), security);
      } else if (security !== null && !hasBearer(security)) {
        check('security: ' + key + ' does not claim to be public', false, security);
      }
    }
  }
}

// --- Layer D: query DTO whitelists match the documented query params (APIDB-004) ---

const QUERY_DTO_BY_ROUTE: Record<string, new () => object> = {
  ['GET|' + PREFIX + '/orders']: OrdersListQueryDto,
  ['GET|' + PREFIX + '/s/{slug}/products']: StorefrontProductsQueryDto,
  ['GET|' + PREFIX + '/products']: CatalogListQueryDto,
  ['GET|' + PREFIX + '/marketplace/search']: MarketplaceSearchQueryDto,
  ['GET|' + PREFIX + '/admin/shops']: ListShopsQueryDto,
  ['GET|' + PREFIX + '/admin/audit-log']: AuditLogQueryDto,
  // SYS-API-005 / SYS-API-006 / SYS-API-007 / SYS-API-013.
  ['GET|' + PREFIX + '/customers']: CustomersListQueryDto,
  ['GET|' + PREFIX + '/returns']: ReturnsListQueryDto,
  ['GET|' + PREFIX + '/reports/sales']: ReportsExportQueryDto,
  ['GET|' + PREFIX + '/reports/statements']: ReportsExportQueryDto,
  ['GET|' + PREFIX + '/reports/cod']: ReportsExportQueryDto,
  ['GET|' + PREFIX + '/reports/sales/trend']: SalesTrendQueryDto
};

function layerDQueryWhitelists(): void {
  console.log('--- Layer D: GET query params <-> whitelisted query DTOs (APIDB-004) ---');
  const doc: any = load(fs.readFileSync(OPENAPI_PATH, 'utf8'));
  const paths: Record<string, any> = doc.paths ?? {};
  for (const [routeKey, dto] of Object.entries(QUERY_DTO_BY_ROUTE)) {
    const specPath = routeKey.slice(routeKey.indexOf(PREFIX) + PREFIX.length);
    const op = paths[specPath]?.get;
    if (!op) {
      check('Layer D: ' + routeKey + ' has a documented GET operation', false, specPath);
      continue;
    }
    const documented = new Set<string>();
    for (const param of op.parameters ?? []) {
      if (param?.in !== 'query') continue;
      if (param.$ref) continue; // path params like Slug resolve via $ref and are skipped
      documented.add(param.name);
    }
    const props = getMetadataStorage()
      .getTargetValidationMetadatas(dto, '', false, false)
      .map((m) => m.propertyName)
      .filter((name): name is string => typeof name === 'string');
    const dtoProps = new Set(props);
    // Both directions: any future spec or DTO drift fails CI.
    const undocumented = [...dtoProps].filter((p) => !documented.has(p));
    const undeclared = [...documented].filter((p) => !dtoProps.has(p));
    check('Layer D: ' + routeKey + ' documents every DTO query prop', undocumented.length === 0, undocumented);
    check('Layer D: ' + routeKey + ' DTO whitelists every documented query param', undeclared.length === 0, undeclared);
  }
}

// --- Layer E: controller success code <-> documented 2xx (SYS-API-008) ---

function layerEStatusCodes(appRoutes: AppRoute[]): void {
  console.log('--- Layer E: controller success code <-> openapi 2xx (SYS-API-008) ---');
  const doc: any = load(fs.readFileSync(OPENAPI_PATH, 'utf8'));
  const paths: Record<string, any> = doc.paths ?? {};
  let bad = 0;
  for (const r of appRoutes) {
    const specPath = r.key.slice(r.key.indexOf(PREFIX) + PREFIX.length);
    const op = paths[specPath]?.[r.method];
    if (!op) continue; // Layer A already reports undocumented routes
    const documented = Object.keys(op.responses ?? {}).filter((c) => /^2\d\d$/.test(c));
    if (!documented.includes(r.statusCode)) {
      bad += 1;
      check(
        'status: ' + r.key.replace('|', ' ') + ' documents its effective ' + r.statusCode,
        false,
        { documented, controller: r.where }
      );
    }
  }
  check('status: every controller success code is documented in openapi.yaml', bad === 0, bad + ' mismatch(es)');
}

// --- Layer F: Idempotency-Key headers declared and consistently optional
//     (SYS-API-009) ---

const IDEMPOTENCY_ROUTES: Record<string, true> = {
  ['POST|' + PREFIX + '/pos/returns']: true,
  ['POST|' + PREFIX + '/invoices/{invoiceId}/void']: true,
  ['POST|' + PREFIX + '/products/{productId}/variants/{variantId}/stock/adjust']: true,
  ['POST|' + PREFIX + '/pos/checkout']: true,
  ['POST|' + PREFIX + '/pos/carts/{cartId}/checkout']: true,
  ['POST|' + PREFIX + '/s/{slug}/checkout']: true
};

function headerParameters(op: any, doc: any): any[] {
  const out: any[] = [];
  for (const p of op?.parameters ?? []) {
    if (p?.$ref) {
      const name = String(p.$ref).split('/').pop() ?? '';
      const def = doc.components?.parameters?.[name];
      if (def && def.in === 'header') out.push(def);
    } else if (p?.in === 'header') {
      out.push(p);
    }
  }
  return out;
}

function layerFIdempotencyHeaders(): void {
  console.log('--- Layer F: Idempotency-Key headers (SYS-API-009) ---');
  const doc: any = load(fs.readFileSync(OPENAPI_PATH, 'utf8'));
  const paths: Record<string, any> = doc.paths ?? {};
  const specKeys = new Set<string>();
  for (const [specPath, methods] of Object.entries(paths) as [string, any][]) {
    for (const m of HTTP_METHODS) specKeys.add(m.toUpperCase() + '|' + PREFIX + specPath);
  }
  for (const routeKey of Object.keys(IDEMPOTENCY_ROUTES)) {
    if (!specKeys.has(routeKey)) continue; // route not implemented: Layer A owns that
    const specPath = routeKey.slice(routeKey.indexOf(PREFIX) + PREFIX.length);
    const verb = routeKey.slice(0, routeKey.indexOf('|')).toLowerCase();
    const op = paths[specPath]?.[verb];
    const headers = headerParameters(op, doc).filter((h) => /^idempotency-key$/i.test(h.name ?? ''));
    check('idempotency: ' + routeKey.replace('|', ' ') + ' documents an Idempotency-Key header', headers.length === 1, headers);
    if (headers[0]) {
      check('idempotency: ' + routeKey.replace('|', ' ') + ' Idempotency-Key is optional (controller treats it optional)', headers[0].required === false, headers[0].required);
    }
  }
  // SYS-API-009: the stock-adjust response must not advertise movement_id
  // (the handler never returns it).
  const adjust = paths['/products/{productId}/variants/{variantId}/stock/adjust']?.post;
  const schema = adjust?.responses?.['201']?.content?.['application/json']?.schema;
  check(
    'idempotency: stock-adjust response does not document movement_id',
    !schema || !schema.properties || !('movement_id' in schema.properties),
    schema?.properties
  );
}

// --- Layer F (header names): every handler that reads x-elevation-token must
//     have that exact header documented on its operation, and the stale
//     X-Pos-Elevation name must not reappear (SYS2-backend-api-003).

function layerFElevationHeaders(appRoutes: AppRoute[]): void {
  console.log('--- Layer F: elevation header names match controller reads (SYS2-backend-api-003) ---');
  const doc: any = load(fs.readFileSync(OPENAPI_PATH, 'utf8'));
  const paths: Record<string, any> = doc.paths ?? {};
  let checked = 0;
  for (const r of appRoutes) {
    if (!r.readsElevation) continue;
    const specPath = r.key.slice(r.key.indexOf(PREFIX) + PREFIX.length);
    const op = paths[specPath]?.[r.method];
    if (!op) continue; // Layer A already reports undocumented routes
    checked += 1;
    const headers = headerParameters(op, doc).filter((h) => /^x-elevation-token$/i.test(h.name ?? ''));
    check(
      'elevation: ' + r.key.replace('|', ' ') + ' documents X-Elevation-Token',
      headers.length === 1,
      headerParameters(op, doc).map((h) => h.name)
    );
    if (headers[0]) {
      check(
        'elevation: ' + r.key.replace('|', ' ') + ' X-Elevation-Token is optional (owner/manager bypasses the PIN)',
        headers[0].required === false,
        headers[0].required
      );
    }
  }
  check('elevation: at least one controller route reads x-elevation-token (sanity)', checked > 0, checked);

  const stale: string[] = [];
  for (const [specPath, methods] of Object.entries(paths) as [string, any][]) {
    for (const m of HTTP_METHODS) {
      const op = methods?.[m];
      if (!op) continue;
      for (const h of headerParameters(op, doc)) {
        if (/^x-pos-elevation$/i.test(h.name ?? '')) stale.push(m.toUpperCase() + ' ' + specPath);
      }
    }
  }
  check('elevation: no operation documents the stale X-Pos-Elevation header', stale.length === 0, stale);
}

// --- Main ---

function main(): void {
  console.log('================================================================');
  console.log('OPENAPI ROUTE-COVERAGE GATE (APIDB-011)');
  console.log('================================================================\n');
  const appRoutes = scanControllers();
  const specOps = loadSpecOps();

  layerARouteCoverage(appRoutes, specOps);
  check('sanity: sentinel GET /api/v1/health is documented', specOps.has('GET|' + PREFIX + '/health'));
  check('sanity: sentinel GET /api/v1/health has a controller route', appRoutes.some((r) => r.key === 'GET|' + PREFIX + '/health'));
  check('sanity: sentinel GET /api/v1/metrics is documented', specOps.has('GET|' + PREFIX + '/metrics'));
  check('sanity: sentinel GET /api/v1/metrics has a controller route', appRoutes.some((r) => r.key === 'GET|' + PREFIX + '/metrics'));
  layerBApiSpecRows(specOps);
  layerCSecurityAnnotations();
  layerDQueryWhitelists();
  layerEStatusCodes(appRoutes);
  layerFIdempotencyHeaders();
  layerFElevationHeaders(appRoutes);

  console.log('\n' + appRoutes.length + ' controller routes vs ' + specOps.size + ' openapi operations');
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exitCode = failed > 0 ? 1 : 0;
}

main();
