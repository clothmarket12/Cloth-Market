import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { ConsoleSmsProvider, OtpService } from './otp.service';
import { PinService } from './pin.service';
import { TotpService } from './totp.service';

@Module({
  controllers: [AuthController],
  providers: [OtpService, ConsoleSmsProvider, AuthService, PinService, TotpService],
  exports: [PinService, OtpService, AuthService]
})
export class AuthModule {}
