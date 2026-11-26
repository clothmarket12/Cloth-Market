import { DynamicModule, Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SnakeNamingStrategy } from './snake-naming.strategy';
import { NoopUnitOfWork, UnitOfWork } from './unit-of-work';

// Boots TypeORM only when DATABASE_URL is configured (.env at the repo root).
// Fail-closed outside development/test (DEV-002): a production process must
// never silently start on in-memory repositories — that mode loses RLS,
// persistence, audit and shared rate limits. Non-dev in-memory boot requires
// the explicit ALLOW_IN_MEMORY_DB=true opt-in and is logged loudly.
// The UnitOfWork token is provided in both modes so modules can compose
// transactions without knowing which backend is active. Global so every
// module can inject UnitOfWork without importing the dynamic module.
@Global()
@Module({})
export class DatabaseModule {
  static forRoot(): DynamicModule {
    const mode = process.env.NODE_ENV ?? 'production';
    const failClosed = mode !== 'development' && mode !== 'test';
    const url = process.env.DATABASE_URL;

    if (!url && failClosed && process.env.ALLOW_IN_MEMORY_DB !== 'true') {
      throw new Error(
        'DATABASE_URL is required when NODE_ENV is not development/test. ' +
          'Refusing to boot with in-memory repositories (set ALLOW_IN_MEMORY_DB=true ' +
          'only for explicit non-persistent operation).'
      );
    }

    if (!url) {
      if (process.env.ALLOW_IN_MEMORY_DB === 'true') {
        console.warn(
          '[db] ALLOW_IN_MEMORY_DB=true — running with in-memory repositories (non-persistent)'
        );
      } else {
        console.log('[db] DATABASE_URL not set — running with in-memory repositories');
      }
      return {
        module: DatabaseModule,
        providers: [{ provide: UnitOfWork, useClass: NoopUnitOfWork }],
        exports: [UnitOfWork]
      };
    }

    if (failClosed) {
      try {
        new URL(url);
      } catch {
        throw new Error('DATABASE_URL is not a valid connection URL');
      }
    }
    return {
      module: DatabaseModule,
      imports: [
        TypeOrmModule.forRoot({
          type: 'postgres',
          url,
          namingStrategy: new SnakeNamingStrategy(),
          autoLoadEntities: true,
          synchronize: false, // schema is owned by the SQL migrations
          // NFR: query logging is off by default (very noisy); enable with LOG_QUERIES=true.
          logging: process.env.LOG_QUERIES === 'true' ? ['query', 'error'] : ['error']
        })
      ],
      providers: [UnitOfWork],
      exports: [UnitOfWork]
    };
  }
}
