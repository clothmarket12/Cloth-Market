import { DynamicModule, Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SnakeNamingStrategy } from './snake-naming.strategy';
import { NoopUnitOfWork, UnitOfWork } from './unit-of-work';

// Boots TypeORM only when DATABASE_URL is configured (.env at the repo root).
// The UnitOfWork token is provided in both modes so modules can compose
// transactions without knowing which backend is active. Global so every
// module can inject UnitOfWork without importing the dynamic module.
@Global()
@Module({})
export class DatabaseModule {
  static forRoot(): DynamicModule {
    const url = process.env.DATABASE_URL;
    if (!url) {
      console.log('[db] DATABASE_URL not set — running with in-memory repositories');
      return {
        module: DatabaseModule,
        providers: [{ provide: UnitOfWork, useClass: NoopUnitOfWork }],
        exports: [UnitOfWork]
      };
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
