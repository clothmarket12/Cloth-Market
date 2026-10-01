import { HttpException, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OtpService } from './otp.service';

// BR-10 / FR-AUTH-005: PIN re-verification for sensitive operations. A
// purpose-scoped OTP (pos_sensitive) is exchanged for a short-lived
// elevation token that sensitive endpoints must present.
@Injectable()
export class PinService {
  constructor(
    private readonly otp: OtpService,
    private readonly jwt: JwtService
  ) {}

  // Exchanges a fresh purpose-scoped OTP for a 5-minute elevation token.
  verify(phone: string, pin: string, purpose: string): string {
    const devPin = process.env.DEV_ELEVATION_PIN;
    const devAccepted = process.env.NODE_ENV !== 'production' && !!devPin && devPin === pin;
    if (!devAccepted && !this.otp.verify(phone, purpose, pin)) {
      throw new HttpException({ code: 'PIN_INVALID', message: 'Invalid or expired code' }, 401);
    }
    return this.jwt.sign(
      { sub: phone, elev: true, purpose },
      { expiresIn: '300s' as unknown as number }
    );
  }

  // True only for a valid, unexpired, purpose-matching elevation token.
  checkElevation(token: string | undefined, purpose: string): boolean {
    if (!token) return false;
    try {
      const payload = this.jwt.verify(token) as Record<string, unknown>;
      return payload.elev === true && payload.purpose === purpose && typeof payload.sub === 'string';
    } catch {
      return false;
    }
  }
}
