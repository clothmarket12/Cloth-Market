import { Controller, Get } from '@nestjs/common';

@Controller('health')
export class HealthController {
  @Get()
  check() {
    return { status: 'ok', uptime: process.uptime(), env: process.env.NODE_ENV ?? 'development' };
  }
}
