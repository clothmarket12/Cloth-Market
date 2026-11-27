import { Controller, Get, HttpException, Inject, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { SmsGatewayService } from './modules/notifications/sms-gateway.service';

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
    // SEC-011: surface SMS gateway configuration so orchestrators can alert.
    // Dev/test keep status 'ok' without a gateway (console fallback), so the
    // e2e harness health wait (HTTP 200) is unchanged. SMS_REQUIRED=false is
    // the explicit PIN-only opt-out: it satisfies the boot check AND the
    // health check (state 'disabled', status stays 'ok') so a legitimate
    // PIN-only deployment does not page forever.
    const smsConfigured = SmsGatewayService.gatewayUrl().length > 0;
    const smsOptOut = process.env.SMS_REQUIRED === 'false';
    const prodMode = process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test';
    const smsOk = smsConfigured || smsOptOut || !prodMode;
    const payload = {
      // Cycle-4: reflect a backed-up delivery queue so orchestrators can
      // alert on degraded status without losing DB-connectivity signal.
      status: db === 'ok' && outboxStuck === 0 && smsOk ? 'ok' : 'degraded',
      db,
      outbox_stuck: outboxStuck,
      sms_gateway: smsConfigured ? 'configured' : smsOptOut ? 'disabled' : 'unconfigured',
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
