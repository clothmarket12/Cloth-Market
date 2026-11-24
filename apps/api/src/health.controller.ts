import { Controller, Get, HttpException, Inject, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Controller('health')
export class HealthController {
  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  @Get()
  async check() {
    let db = 'ok';
    let outboxStuck = 0;
    if (this.dataSource) {
      try {
        await this.dataSource.query('SELECT 1');
        const stuckRows: { s: string }[] = await this.dataSource.query(
          'SELECT outbox_stuck(15)::text AS s'
        );
        outboxStuck = Number(stuckRows[0]?.s ?? 0);
      } catch {
        db = 'degraded';
      }
    }
    const payload = {
      // Cycle-4: reflect a backed-up delivery queue so orchestrators can
      // alert on degraded status without losing DB-connectivity signal.
      status: db === 'ok' && outboxStuck === 0 ? 'ok' : 'degraded',
      db,
      outbox_stuck: outboxStuck,
      uptime: process.uptime(),
      env: process.env.NODE_ENV ?? 'development'
    };
    // F-082: Return HTTP 503 when database connectivity is degraded so probes fail closed.
    if (db !== 'ok') {
      throw new HttpException(payload, 503);
    }
    return payload;
  }
}
