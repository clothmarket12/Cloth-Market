import { Body, Controller, Get, Headers, HttpException, Post, Query } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { normalizePhone } from '@clothmarket/shared';
import { AuditService } from '../../common/audit/audit.service';
import { getTenantContext } from '../../common/tenant/tenant-context';
import { AuthService } from './auth.service';
import {
  LogoutDto,
  OtpRequestDto,
  OtpVerifyDto,
  PinSetDto,
  PinVerifyDto,
  RefreshTokenDto,
  TwoFaDisableDto,
  TwoFaEnrollDto,
  TwoFaVerifyDto
} from './dto/otp.dto';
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
    // F-65: Only login and staff_invite OTPs may issue a session token.
    // pos_sensitive OTPs must go through /auth/pin/verify.
    if (dto.purpose !== 'login' && dto.purpose !== 'staff_invite') {
      throw new HttpException(
        { code: 'INVALID_OTP_PURPOSE', message: 'Use /auth/pin/verify for elevation codes' },
        400
      );
    }

    const phone = normalizePhone(dto.phone);
    // F-19: Peek-verify the OTP first so a missing/invalid TOTP does not burn the user's SMS code.
    if (!(await this.otp.peekVerify(phone, dto.purpose, dto.code))) {
      throw new HttpException({ code: 'PIN_INVALID', message: 'Invalid or expired code' }, 401);
    }

    // FR-AUTH-007: second factor is enforced before a token is issued.
    const totpSecret = await this.auth.getTotpSecret(phone);
    if (totpSecret) {
      if (!dto.totp) {
        throw new HttpException({ code: 'TOTP_REQUIRED', message: 'Two-factor code required' }, 401);
      }
      const totpRes = this.totp.verifyWithStep(totpSecret, dto.totp);
      if (!totpRes.valid || totpRes.step === undefined) {
        throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid two-factor code' }, 401);
      }
      if (!(await this.auth.checkAndRecordTotpStep(phone, totpRes.step))) {
        throw new HttpException({ code: 'TOTP_REPLAYED', message: 'Two-factor code already used; wait for next code' }, 401);
      }
    }

    await this.otp.consume(phone, dto.purpose);

    // SEC-01 / F-02 / F-05 / F-10: tenant identity and user UUID resolved server-side.
    const identity = await this.auth.resolveIdentity(phone, {
      purpose: dto.purpose,
      preferredTenantId: dto.tenant_id
    });

    const payload: Record<string, unknown> = {
      sub: identity.userId,
      phone: identity.phone,
      role: identity.role,
      typ: 'access'
    };
    if (identity.tenantId) payload.tenant_id = identity.tenantId;
    if (identity.isPlatformAdmin) payload.is_platform_admin = true;

    const accessToken = this.jwt.sign(payload);
    const refreshToken = await this.auth.issueRefreshToken(
      identity.userId,
      identity.phone,
      identity.tenantId,
      identity.role
    );

    this.audit.record({
      actor: identity.userId,
      tenantId: identity.tenantId ?? null,
      action: 'auth.otp.verify',
      resource: 'user/' + identity.userId,
      reason: dto.purpose
    });

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      user: {
        id: identity.userId,
        phone: identity.phone,
        name: identity.name,
        email: identity.email,
        locale: identity.locale,
        role: identity.role,
        tenant_id: identity.tenantId ?? null,
        is_platform_admin: identity.isPlatformAdmin,
        memberships: identity.memberships
      }
    };
  }

  @Post('refresh')
  async refresh(@Body() dto: RefreshTokenDto) {
    const rotated = await this.auth.rotateRefreshToken(dto.refresh_token, dto.tenant_id);
    if (!rotated) {
      throw new HttpException({ code: 'REFRESH_INVALID', message: 'Invalid or expired refresh token' }, 401);
    }
    const { identity, refreshToken } = rotated;
    const payload: Record<string, unknown> = {
      sub: identity.userId,
      phone: identity.phone,
      role: identity.role,
      typ: 'access'
    };
    if (identity.tenantId) payload.tenant_id = identity.tenantId;
    if (identity.isPlatformAdmin) payload.is_platform_admin = true;

    const accessToken = this.jwt.sign(payload);
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      user: {
        id: identity.userId,
        phone: identity.phone,
        name: identity.name,
        email: identity.email,
        locale: identity.locale,
        role: identity.role,
        tenant_id: identity.tenantId ?? null,
        is_platform_admin: identity.isPlatformAdmin,
        memberships: identity.memberships
      }
    };
  }

  @Post('logout')
  async logout(@Body() dto: LogoutDto, @Headers('authorization') authorization?: string) {
    let userId: string | undefined;
    if (authorization?.startsWith('Bearer ')) {
      try {
        const payload = this.jwt.verify(authorization.slice(7)) as Record<string, unknown>;
        userId = typeof payload.sub === 'string' ? payload.sub : undefined;
      } catch {
        // ignore expired access token on logout
      }
    }
    await this.auth.revokeRefreshToken(dto?.refresh_token, userId);
    return { logged_out: true };
  }

  // BR-10 / F-17 / F-18: exchange a static 4-6 digit Manager PIN or pos_sensitive OTP for a single-use elevation token.
  @Post('pin/verify')
  async pinVerify(
    @Body() dto: PinVerifyDto,
    @Headers('authorization') authorization?: string,
    @Headers('x-dev-tenant-id') devTenantId?: string,
    @Headers('x-dev-role') devRole?: string
  ) {
    const ctx = getTenantContext();
    const devAllowed = process.env.NODE_ENV === 'development' && process.env.DEV_AUTH_ENABLED === 'true';
    const caller = this.resolveIdentityFromCaller(
      dto.phone,
      dto.tenant_id ?? ctx?.tenantId ?? (devAllowed ? devTenantId : undefined),
      authorization,
      devRole
    );
    if (caller.scoped === true || ctx?.scoped === true) {
      throw new HttpException(
        { code: 'TOKEN_SCOPE_INVALID', message: 'Read-only support tokens cannot verify Manager PINs' },
        403
      );
    }
    // P3-H05: Always verify the manager's phone supplied in dto.phone (if provided),
    // not the logged-in staff cashier's JWT phone.
    const targetPhone = dto.phone ? normalizePhone(dto.phone) : caller.phone;
    // P4-H04: When an authenticated Bearer JWT carries tenant_id, prefer caller.tenantId over body dto.tenant_id.
    const tenantId = caller.tenantId ?? dto.tenant_id ?? ctx?.tenantId ?? (devAllowed ? devTenantId : undefined);
    const callerRole = caller.customer ? 'customer' : (ctx?.role ?? caller.role);
    const elevationToken = await this.pin.verify(targetPhone, dto.pin, dto.purpose, tenantId, callerRole);
    this.audit.record({
      actor: ctx?.userId ?? caller.phone ?? targetPhone,
      tenantId: tenantId ?? null,
      action: 'auth.pin.verify',
      resource: 'user',
      reason: dto.purpose
    });
    return { elevation_token: elevationToken, expires_in: 300, purpose: dto.purpose };
  }

  // F-17: Owner/Manager configures their 4-6 digit static Manager PIN.
  @Post('pin/set')
  async pinSet(
    @Body() dto: PinSetDto,
    @Headers('authorization') authorization?: string,
    @Headers('x-dev-tenant-id') devTenantId?: string,
    @Headers('x-dev-role') devRole?: string
  ) {
    const ctx = getTenantContext();
    const caller = this.resolveIdentityFromCaller(
      dto.phone,
      ctx?.tenantId ?? devTenantId,
      authorization,
      devRole
    );
    const effectiveRole = ctx?.role ?? caller.role;
    // F-002: Require explicit owner/manager/admin role; reject undefined/falsy role or elevation JWTs.
    if (
      caller.customer === true ||
      caller.scoped === true ||
      ctx?.scoped === true ||
      !effectiveRole ||
      (effectiveRole !== 'owner' &&
        effectiveRole !== 'manager' &&
        effectiveRole !== 'admin')
    ) {
      throw new HttpException(
        { code: 'ROLE_FORBIDDEN', message: 'Only owners or managers can set a Manager PIN' },
        403
      );
    }
    const { phone, tenantId } = caller;
    await this.auth.setManagerPin(phone, dto.pin);
    this.audit.record({
      actor: ctx?.userId ?? phone,
      tenantId: tenantId ?? null,
      action: 'auth.pin.set',
      resource: 'user',
      reason: 'manager pin updated'
    });
    return { updated: true, ok: true };
  }

  @Get('pin/status')
  async pinStatus(@Query('phone') phone?: string, @Headers('authorization') authorization?: string) {
    const resolved = this.resolvePhone(phone, authorization);
    const configured = await this.auth.hasManagerPin(resolved);
    return { configured };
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
    const status = await this.auth.getTotpStatus(resolved);
    return { enabled: status.enabled, pending: status.pending };
  }

  // FR-AUTH-007: verify a TOTP code (and confirm any pending enrollment).
  @Post('2fa/verify')
  async verify2fa(@Body() dto: TwoFaVerifyDto, @Headers('authorization') authorization?: string) {
    const phone = this.resolvePhone(dto.phone, authorization);
    const secret = await this.auth.getPendingOrActiveTotpSecret(phone);
    if (!secret) {
      throw new HttpException({ code: 'TOTP_NOT_ENABLED', message: 'Two-factor authentication is not enabled' }, 404);
    }
    if (!this.totp.verify(secret, dto.code)) {
      throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid two-factor code' }, 401);
    }
    await this.auth.confirmTotpSecret(phone);
    return { valid: true };
  }

  private resolveIdentityFromCaller(
    bodyPhone: string | undefined,
    bodyTenantId: string | undefined,
    authorization: string | undefined,
    devRole?: string
  ): { phone: string; tenantId?: string; role?: string; scoped?: boolean; customer?: boolean } {
    if (authorization?.startsWith('Bearer ')) {
      let payload: Record<string, unknown>;
      try {
        payload = this.jwt.verify(authorization.slice(7)) as Record<string, unknown>;
      } catch {
        throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Invalid or expired token' }, 401);
      }
      // F-002: Reject single-use elevation JWTs on session authentication endpoints.
      if (payload.elev === true || payload.typ === 'elevation') {
        throw new HttpException(
          { code: 'TOKEN_SCOPE_INVALID', message: 'Elevation tokens cannot be used as session access tokens' },
          403
        );
      }
      const phone = typeof payload.phone === 'string' ? payload.phone : String(payload.sub ?? '');
      const tenantId = typeof payload.tenant_id === 'string' ? payload.tenant_id : bodyTenantId;
      const role =
        payload.is_platform_admin === true
          ? 'admin'
          : typeof payload.role === 'string'
            ? payload.role
            : undefined;
      if (phone) {
        return {
          phone: normalizePhone(phone),
          tenantId,
          role,
          scoped: payload.scoped === true,
          customer: payload.customer === true
        };
      }
    }
    // P3-C02: Only allow unauthenticated dev fallback when NODE_ENV === 'development' AND DEV_AUTH_ENABLED === 'true'.
    const devAllowed = process.env.NODE_ENV === 'development' && process.env.DEV_AUTH_ENABLED === 'true';
    if (!devAllowed) {
      throw new HttpException({ code: 'AUTH_REQUIRED', message: 'Bearer access token required' }, 401);
    }
    const phone = bodyPhone ? normalizePhone(bodyPhone) : '';
    if (!phone) {
      throw new HttpException({ code: 'PIN_PHONE_REQUIRED', message: 'Phone is required' }, 400);
    }
    return {
      phone,
      tenantId: bodyTenantId,
      role: devRole ?? 'owner',
      scoped: false,
      customer: devRole === 'customer'
    };
  }

  private resolvePhone(bodyPhone: string | undefined, authorization: string | undefined): string {
    const caller = this.resolveIdentityFromCaller(bodyPhone, undefined, authorization);
    // P4-H02: Storefront customer JWTs and read-only support session JWTs must not access staff 2FA/PIN endpoints.
    if (caller.customer === true || caller.scoped === true || getTenantContext()?.scoped === true) {
      throw new HttpException(
        { code: 'TOKEN_SCOPE_INVALID', message: 'Customer or read-only support tokens cannot access staff security endpoints' },
        403
      );
    }
    return caller.phone;
  }
}
