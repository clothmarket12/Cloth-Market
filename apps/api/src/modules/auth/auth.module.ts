import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';
import { PinService } from './pin.service';
import { TotpService } from './totp.service';
import { NotificationsModule } from '../notifications/notifications.module';

// SYS5-API-002: the login-2FA email (AuthService.requestLogin2fa) is
// delivered through NotificationService with the transient option, so it
// depends on a live gateway at dispatch time. Production MUST configure
// NOTIFY_GATEWAY_URL (documented in the repo-root .env.production.example) —
// without it the notification gateway fails closed and the 2FA code is never
// delivered (AuthService logs LOGIN_2FA_GATEWAY_MISSING). The challenge
// itself is persisted to login_2fa_challenges (migration 089) as a salted
// hash only — the raw code is never stored.

@Module({
  // SEC-011: SmsGatewayService (exported by NotificationsModule) is the SMS
  // sender injected into OtpService. Nest dedupes the module (AppModule also
  // imports it), so NotificationService/OutboxService stay singletons.
  imports: [NotificationsModule],
  controllers: [AuthController],
  providers: [OtpService, AuthService, PinService, TotpService],
  exports: [PinService, OtpService, AuthService]
})
export class AuthModule {}
