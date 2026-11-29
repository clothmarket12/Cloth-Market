import { DynamicModule, Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { logJson } from '../common/observability/json-log';
import { SnakeNamingStrategy } from './snake-naming.strategy';
import { NoopUnitOfWork, UnitOfWork } from './unit-of-work';

// PERF-006: explicit pg pool sizing and timeouts. pg defaults (10 connections,
// no statement/idle-in-transaction timeout) let one slow report queue the whole
// API and let a runaway query hold a connection forever. Defaults fit one API
// instance against the default Postgres max_connections=100; size DB_POOL_MAX
// down when scaling instances (formula documented in .env.example).
export interface DbPoolConfig {
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
  statement_timeout: number;
  idle_in_transaction_session_timeout: number;
}

function poolNumber(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${key} must be a positive integer (got '${raw}')`);
  }
  return n;
}

export function parseDbPoolConfig(env: NodeJS.ProcessEnv = process.env): DbPoolConfig {
  return {
    max: poolNumber(env, 'DB_POOL_MAX', 20),
    idleTimeoutMillis: poolNumber(env, 'DB_POOL_IDLE_TIMEOUT_MS', 30_000),
    connectionTimeoutMillis: poolNumber(env, 'DB_POOL_CONNECT_TIMEOUT_MS', 10_000),
    statement_timeout: poolNumber(env, 'DB_STATEMENT_TIMEOUT_MS', 30_000),
    idle_in_transaction_session_timeout: poolNumber(env, 'DB_IDLE_IN_TRANSACTION_TIMEOUT_MS', 60_000)
  };
}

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
        logJson('warn', '[db] ALLOW_IN_MEMORY_DB=true — running with in-memory repositories (non-persistent)');
      } else {
        logJson('info', '[db] DATABASE_URL not set — running with in-memory repositories');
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
          logging: process.env.LOG_QUERIES === 'true' ? ['query', 'error'] : ['error'],
          // PERF-006: TypeORM passes `extra` to the pg Pool/Client: max,
          // idleTimeoutMillis, connectionTimeoutMillis, and the per-session
          // statement_timeout + idle_in_transaction_session_timeout. Garbage
          // values throw here and fail boot loudly (house fail-closed style).
          // PERF-007: the startup `options` string additionally resets the RLS
          // context GUC for every NEW pooled connection (session reset in the
          // startup packet, zero round trips), so a connection can never start
          // life under a stale app.tenant_id. NB: the value MUST be spelled
          // `-c app.tenant_id=` — quoting it as `=''` makes libpq set the GUC
          // to the two-character string "''" (not the empty string), which
          // trips the 065 update_shop_settings tenant-bind guard with
          // TENANT_MISMATCH on every fresh pooled connection.
          extra: { ...parseDbPoolConfig(process.env), options: '-c app.tenant_id=' }
        })
      ],
      providers: [UnitOfWork],
      exports: [UnitOfWork]
    };
  }
}
