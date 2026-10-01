import { Body, Controller, Get, Headers, HttpException, Post, Query } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuditService } from '../../common/audit/audit.service';
import { AuthService } from './auth.service';
import { OtpRequestDto, OtpVerifyDto, PinVerifyDto, TwoFaDisableDto, TwoFaEnrollDto, TwoFaVerifyDto } from './dto/otp.dto';
import { OtpService } from './otp.service';
import { PinService } from './pin.service';
import { TotpService } from './totp.service';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly otp: OtpService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly pin: PinService,
    private readonly totp: TotpService
  ) {}

  @Post('otp/request')
  request(@Body() dto: OtpRequestDto) {
    return this.otp.request(dto.phone, dto.purpose);
  }

  @Post('otp/verify')
  async verify(@Body() dto: OtpVerifyDto) {
    if (!this.otp.verify(dto.phone, dto.purpose, dto.code)) {
      throw new HttpException({ code: 'PIN_INVALID', message: 'Invalid or expired code' }, 401);
    }
    // FR-AUTH-007: second factor is enforced before a token is issued.
    const totpSecret = await this.auth.getTotpSecret(dto.phone);
    if (totpSecret) {
      if (!dto.totp) {
        throw new HttpException({ code: 'TOTP_REQUIRED', message: 'Two-factor code required' }, 401);
      }
      if (!this.totp.verify(totpSecret, dto.totp)) {
        throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid two-factor code' }, 401);
      }
    }
    // SEC-01: tenant identity is resolved server-side from role_assignments.
    // A verified phone without a role assignment gets a tenant-less token
    // (customer role) that fails closed on tenant-scoped endpoints.
    const identity = await this.auth.resolveIdentity(dto.phone);
    const payload: Record<string, unknown> = {
      sub: dto.phone,
      phone: dto.phone,
      role: identity.role
    };
    if (identity.tenantId) payload.tenant_id = identity.tenantId;
    // Token TTL comes from JWT_EXPIRES_IN (module signOptions).
    const accessToken = this.jwt.sign(payload);
    this.audit.record({
      actor: dto.phone,
      tenantId: identity.tenantId ?? null,
      action: 'auth.otp.verify',
      resource: 'user',
      reason: 'otp login'
    });
    return {
      access_token: accessToken,
      refresh_token: '',
      user: { id: dto.phone, phone: dto.phone, name: '', email: null, locale: 'en' }
    };
  }

  // BR-10 / API-Spec: exchange a purpose-scoped OTP for an elevation token.
  @Post('pin/verify')
  pinVerify(@Body() dto: PinVerifyDto, @Headers('authorization') authorization?: string) {
    let phone: string;
    if (process.env.NODE_ENV === 'production') {
      // SEC-01: the phone is always derived from the caller's own token.
      if (!authorization?.startsWith('Bearer ')) {
        throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Bearer token required for PIN elevation' }, 401);
      }
      try {
        const payload = this.jwt.verify(authorization.slice(7)) as Record<string, unknown>;
        phone = String(payload.sub);
      } catch {
        throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Invalid or expired token' }, 401);
      }
    } else {
      phone = dto.phone ?? '';
    }
    if (!phone) {
      throw new HttpException({ code: 'PIN_PHONE_REQUIRED', message: 'Phone is required' }, 400);
    }
    const elevationToken = this.pin.verify(phone, dto.pin, dto.purpose);
    this.audit.record({
      actor: phone,
      tenantId: null,
      action: 'auth.pin.verify',
      resource: 'user',
      reason: dto.purpose
    });
    return { elevation_token: elevationToken, expires_in: 300, purpose: dto.purpose };
  }

  // FR-AUTH-007: TOTP enrollment — returns the base32 secret + otpauth URL.
  @Post('2fa/enroll')
  async enroll2fa(@Body() dto: TwoFaEnrollDto, @Headers('authorization') authorization?: string) {
    const phone = this.resolvePhone(dto.phone, authorization);
    const secret = this.totp.generateSecret();
    await this.auth.setTotpSecret(phone, secret);
    this.audit.record({ actor: phone, tenantId: null, action: 'auth.2fa.enroll', resource: 'user', reason: 'totp' });
    return { secret, otpauth_url: this.totp.otpauthUrl(secret, phone) };
  }

  // FR-AUTH-007: disable 2FA after proving possession of the current code.
  @Post('2fa/disable')
  async disable2fa(@Body() dto: TwoFaDisableDto, @Headers('authorization') authorization?: string) {
    const phone = this.resolvePhone(dto.phone, authorization);
    const secret = await this.auth.getTotpSecret(phone);
    if (!secret) {
      throw new HttpException({ code: 'TOTP_NOT_ENABLED', message: 'Two-factor authentication is not enabled' }, 404);
    }
    if (!this.totp.verify(secret, dto.code)) {
      throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid two-factor code' }, 401);
    }
    await this.auth.setTotpSecret(phone, null);
    this.audit.record({ actor: phone, tenantId: null, action: 'auth.2fa.disable', resource: 'user', reason: 'totp' });
    return { disabled: true };
  }

  // FR-AUTH-007: whether the caller has TOTP enrolled (dashboard security UI).
  @Get('2fa/status')
  async twoFaStatus(@Query('phone') phone?: string, @Headers('authorization') authorization?: string) {
    const resolved = this.resolvePhone(phone, authorization);
    const secret = await this.auth.getTotpSecret(resolved);
    return { enabled: !!secret };
  }

  // FR-AUTH-007: verify a TOTP code without changing state (post-enroll QR check).
  @Post('2fa/verify')
  async verify2fa(@Body() dto: TwoFaVerifyDto, @Headers('authorization') authorization?: string) {
    const phone = this.resolvePhone(dto.phone, authorization);
    const secret = await this.auth.getTotpSecret(phone);
    if (!secret) {
      throw new HttpException({ code: 'TOTP_NOT_ENABLED', message: 'Two-factor authentication is not enabled' }, 404);
    }
    if (!this.totp.verify(secret, dto.code)) {
      throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid two-factor code' }, 401);
    }
    return { valid: true };
  }

  // SEC-01: production always derives the phone from the caller's token.
  private resolvePhone(bodyPhone: string | undefined, authorization: string | undefined): string {
    let phone: string;
    if (process.env.NODE_ENV === 'production') {
      if (!authorization?.startsWith('Bearer ')) {
        throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Bearer token required' }, 401);
      }
      try {
        const payload = this.jwt.verify(authorization.slice(7)) as Record<string, unknown>;
        phone = String(payload.sub);
      } catch {
        throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Invalid or expired token' }, 401);
      }
    } else {
      phone = bodyPhone ?? '';
    }
    if (!phone) {
      throw new HttpException({ code: 'PIN_PHONE_REQUIRED', message: 'Phone is required' }, 400);
    }
    return phone;
  }
}
