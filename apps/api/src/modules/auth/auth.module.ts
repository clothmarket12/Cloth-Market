import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';
import { PinService } from './pin.service';
import { TotpService } from './totp.service';
import { NotificationsModule } from '../notifications/notifications.module';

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
