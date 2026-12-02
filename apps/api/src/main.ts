import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { mkdirSync } from 'node:fs';
import helmet from 'helmet';
// PERF-008: @types/compression declares `export =`, so this module has no
// interop `.default` — import = require is the canonical form under
// module: commonjs without esModuleInterop.
import compression = require('compression');
import { AppModule } from './app.module';
import { validateRuntimeEnv } from './runtime-env';
import { ProblemFilter } from './common/http/problem.filter';
import { requestIdMiddleware } from './common/observability/request-id.middleware';
import { initSentry } from './common/observability/sentry';
import { resolveListenHost } from './common/http/listen-host';
import { assertProvisionedPlatformAdmins } from './common/security/platform-admin-assert';
import { UPLOADS_ROOT } from './common/media/media.config';

// SYS3-TST-004: the boot-critical wiring is exported so the boot smoke can
// exercise it without opening a port — the CORS allowlist (incl. the explicit
// ALLOW_TUNNEL_HOSTS list for cloudflared quick-tunnel demos) and the
// /uploads immutable-cache headers.
export function buildCorsOriginChecker(): (
  origin: string | undefined,
  cb: (err: Error | null, ok?: boolean) => void
) => void {
  const corsOrigins = (
    process.env.CORS_ORIGINS ??
    'http://localhost:3001,http://localhost:3002,http://localhost:3003'
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // ALLOW_TUNNEL_HOSTS is an explicit comma-separated list of cloudflared
  // quick-tunnel hostnames (e.g. foo.trycloudflare.com) permitted for live
  // tunnel demos. Explicit list only — never a wildcard suffix.
  const tunnelHosts = (process.env.ALLOW_TUNNEL_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return (origin: string | undefined, cb: (err: Error | null, ok?: boolean) => void) => {
    const originHost = origin ? origin.replace(/^https?:\/\//, '').split('/')[0] : '';
    const tunnelAllowed = tunnelHosts.length > 0 && originHost !== '' && tunnelHosts.includes(originHost);
    if (!origin || corsOrigins.includes(origin) || tunnelAllowed) cb(null, true);
    else cb(null, false);
  };
}

export function buildUploadsSetHeaders(): (res: { setHeader: (name: string, value: string) => void }) => void {
  // Helmet defaults to Cross-Origin-Resource-Policy: same-origin, which
  // would stop the web apps on :3001/:3002/:3003 from rendering images.
  // Upload URLs are storageKey-addressed (content never changes in place),
  // so they are safe to cache forever; in LOCAL_MEDIA_UPLOAD_ENABLED
  // deployments /uploads is the live product image origin.
  return (res: { setHeader: (name: string, value: string) => void }) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  };
}

async function bootstrap() {
  // F-01: reject weak JWT_SECRET / DEV_AUTH_ENABLED before the app is created.
  // Runs here instead of at AppModule import, so tests and tooling can import
  // app.module without production env (qa-02).
  validateRuntimeEnv();
  // DEV-014 (6.25): error reporting — inert (no-op) when SENTRY_DSN is unset;
  // the SDK is only required/initialized once a DSN is configured.
  const sentry = initSentry();
  // P5-B05: ensure the local (S3-free) media root exists before serving it.
  mkdirSync(UPLOADS_ROOT, { recursive: true });
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  if (sentry.initialized) {
    // DEV-014 (6.25): hook the Sentry error handler into the Express chain
    // (v11 API). Nest exception filters still answer the client — this layer
    // ships crash reports for anything that reaches Express's error handling,
    // and ProblemFilter captures the rest via captureError.
    sentry.module!.setupExpressErrorHandler(app.getHttpAdapter().getInstance());
  }
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  // DEV-011 (6.23): request-id correlation + in-process HTTP counters. Runs
  // before every other middleware so downstream handlers, logJson call sites
  // and the metrics counters all see the same request id. Pure read-only
  // bookkeeping — it never blocks or rewrites the request.
  app.use(requestIdMiddleware);
  // PERF-008: gzip/br/deflate for JSON responses above the 1KB threshold.
  // Adds Vary: Accept-Encoding and skips non-compressible content types
  // (image/* uploads served from /uploads pass through untouched).
  app.use(compression());
  // PERF-008: weak ETags on every response (the Express default, pinned here
  // so a future adapter/settings change cannot silently drop them).
  app.set('etag', 'weak');
  // CORS_ORIGINS is a comma-separated allowlist; unknown origins are denied.
  // Requests without an Origin header (curl, mobile, server-to-server) pass.
  app.enableCors({
    origin: buildCorsOriginChecker()
  });
  // APIDB-002: CI runs the API with FORBID_NON_WHITELISTED=true so any body
  // field that is not in the DTO (e.g. a snake_case field from a stale doc
  // example) is rejected with 400 VALIDATION_ERROR instead of being dropped
  // silently by whitelist. SYS3-API-007: .env.production.example now enables
  // it in production; a non-development deployment that still disables it is
  // warned so contract drift stays observable instead of silent.
  const forbidNonWhitelisted = process.env.FORBID_NON_WHITELISTED === 'true';
  if (
    !forbidNonWhitelisted &&
    process.env.NODE_ENV !== 'development' &&
    process.env.NODE_ENV !== 'test'
  ) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        type: 'FORBID_NON_WHITELISTED_OFF',
        message:
          'FORBID_NON_WHITELISTED is disabled in a non-development environment; unknown request fields will be silently stripped instead of rejected'
      })
    );
  }
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted
    })
  );
  // RFC 7807 problem+json for every error (API-Spec.md section 1).
  app.useGlobalFilters(new ProblemFilter());
  // Cycle-4 reliability: run Nest lifecycle hooks so the outbox worker can
  // drain in-flight batches on SIGTERM/SIGINT instead of aborting mid-fetch.
  app.enableShutdownHooks();
  // Static serving for locally uploaded media. Registered outside the
  // '/api/v1' router, so files resolve at /uploads/... on the API port.
  app.useStaticAssets(UPLOADS_ROOT, {
    prefix: '/uploads/',
    setHeaders: buildUploadsSetHeaders()
  });
  // DB-001: in production, refuse to boot while any platform admin exists
  // that is not explicitly provisioned via PLATFORM_ADMIN_PHONES. Skipped in
  // dev/test and when the in-memory (no-DataSource) mode is active.
  const dataSource = app.get(DataSource, { strict: false });
  if (dataSource) {
    await assertProvisionedPlatformAdmins(dataSource);
  }
  // SEC-001: bind 127.0.0.1 by default so a dev API with dev-auth enabled is
  // never reachable from the LAN. Live quick-tunnel demos (ALLOW_TUNNEL_HOSTS
  // set) bind 0.0.0.0 so cloudflared can reach the API; an explicit HOST env
  // overrides both (e.g. containerized deployments behind a reverse proxy).
  await app.listen(Number(process.env.PORT ?? 3000), resolveListenHost());
}
// Boot only when main.ts is the entrypoint (node dist/main.js) — importing
// the module for its exported helpers (unit boot smoke, tests) must never
// open the listener.
if (require.main === module) void bootstrap();
