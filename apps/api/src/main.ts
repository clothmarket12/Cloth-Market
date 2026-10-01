import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ProblemFilter } from './common/http/problem.filter';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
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
      if (!origin || corsOrigins.includes(origin)) cb(null, true);
      else cb(null, false);
    }
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  // RFC 7807 problem+json for every error (API-Spec.md section 1).
  app.useGlobalFilters(new ProblemFilter());
  await app.listen(Number(process.env.PORT ?? 3000));
}
void bootstrap();
