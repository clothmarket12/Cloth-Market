import { Module } from '@nestjs/common';
import { MetricsController } from './metrics.controller';

// DEV-011 (6.23): the observability surface (request-id correlation, JSON
// structured logs and the METRICS_ENABLED-gated /metrics endpoint). The
// request-id middleware is a functional middleware registered in main.ts
// right after helmet; this module only hosts the metrics controller.
@Module({
  controllers: [MetricsController]
})
export class ObservabilityModule {}
