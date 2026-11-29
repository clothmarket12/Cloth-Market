import { Controller, Get, Header, NotFoundException } from '@nestjs/common';
import { isMetricsEnabled, renderMetrics } from './metrics';

// DEV-011 (6.23): GET /api/v1/metrics in Prometheus text format, gated by
// METRICS_ENABLED=true (default off). When disabled the route answers 404 so
// the endpoint is indistinguishable from an absent one. The tenant middleware
// forwards /api/v1/metrics without auth (counter text carries no PII), so
// Prometheus can scrape without a bearer token.
@Controller('metrics')
export class MetricsController {
  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  metrics(): string {
    if (!isMetricsEnabled()) {
      throw new NotFoundException('Not Found');
    }
    return renderMetrics();
  }
}
