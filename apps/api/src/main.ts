import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { mkdirSync } from 'node:fs';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ProblemFilter } from './common/http/problem.filter';
import { UPLOADS_ROOT } from './common/media/media.config';

async function bootstrap() {
  // P5-B05: ensure the local (S3-free) media root exists before serving it.
  mkdirSync(UPLOADS_ROOT, { recursive: true });
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  // CORS_ORIGINS is a comma-separated allowlist; unknown origins are denied.
  // Requests without an Origin header (curl, mobile, server-to-server) pass.
  const corsOrigins = (
    process.env.CORS_ORIGINS ??
    'http://localhost:3001,http://localhost:3002,http://localhost:3003'
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    origin: (origin: string | undefined, cb: (err: Error | null, ok?: boolean) => void) => {
      // ALLOW_TUNNEL_HOSTS is an explicit comma-separated list of cloudflared
      // quick-tunnel hostnames (e.g. foo.trycloudflare.com) permitted for
      // live tunnel demos. Explicit list only — never a wildcard suffix.
      const tunnelHosts = (process.env.ALLOW_TUNNEL_HOSTS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const originHost = origin ? origin.replace(/^https?:\/\//, '').split('/')[0] : '';
      const tunnelAllowed = tunnelHosts.length > 0 && originHost !== '' && tunnelHosts.includes(originHost);
      if (!origin || corsOrigins.includes(origin) || tunnelAllowed) cb(null, true);
      else cb(null, false);
    }
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  // RFC 7807 problem+json for every error (API-Spec.md section 1).
  app.useGlobalFilters(new ProblemFilter());
  // Cycle-4 reliability: run Nest lifecycle hooks so the outbox worker can
  // drain in-flight batches on SIGTERM/SIGINT instead of aborting mid-fetch.
  app.enableShutdownHooks();
  // Static serving for locally uploaded media. Registered outside the
  // '/api/v1' router, so files resolve at /uploads/... on the API port.
  app.useStaticAssets(UPLOADS_ROOT, {
    prefix: '/uploads/',
    // Helmet defaults to Cross-Origin-Resource-Policy: same-origin, which
    // would stop the web apps on :3001/:3002/:3003 from rendering images.
    setHeaders: (res: { setHeader: (name: string, value: string) => void }) => {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    }
  });
  await app.listen(Number(process.env.PORT ?? 3000));
}
void bootstrap();
