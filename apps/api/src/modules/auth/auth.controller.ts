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
  PasswordLoginDto,
  PasswordLoginVerifyDto,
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

// adm-04: platform-admin access tokens use JWT_ADMIN_EXPIRES_IN; when unset
// it falls back to the regular JWT_EXPIRES_IN, so the admin TTL is always
// <= the regular TTL by construction. Exported for unit tests.
export function adminAccessTtl(env: NodeJS.ProcessEnv = process.env): string {
  const normalize = (raw: string): string => {
    const v = raw.trim();
    // jsonwebtoken/ms treat bare digits as milliseconds - normalize numeric
    // values to seconds, mirroring app.module.ts JWT_EXPIRES_IN handling.
    if (/^\d+$/.test(v)) return v + 's';
    if (/^\d+\s*(s|m|h|d)$/i.test(v)) return v;
    throw new Error('Invalid TTL value: ' + raw + ' (expected e.g. 900, 15m or 1h)');
  };
  const raw = env.JWT_ADMIN_EXPIRES_IN;
  return raw && raw.trim() !== '' ? normalize(raw) : normalize(env.JWT_EXPIRES_IN ?? '12h');
}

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

  private signAccessToken(payload: Record<string, unknown>, isPlatformAdmin: boolean): string {
    if (!isPlatformAdmin) return this.jwt.sign(payload);
    // StringValue brand: same cast pattern as app.module.ts JwtModule.register.
    return this.jwt.sign(payload, { expiresIn: adminAccessTtl() as unknown as number });
  }

  @Post('login')
  async passwordLoginRequest(@Body() dto: PasswordLoginDto) {
    // FR-AUTH-LOGIN: identifier (phone/email) + password, then EMAIL-based
    // 2FA (no SMS). Returns the masked email + a devCode in development.
    return this.auth.requestLogin2fa(dto.identifier, dto.password);
  }

  @Post('login/verify')
  async passwordLoginVerify(@Body() dto: PasswordLoginVerifyDto) {
    const { refreshToken, user } = await this.auth.verifyLogin2fa(
      dto.challenge_id,
      dto.code,
      dto.remember_me === true
    );
    const accessToken = this.signAccessToken(
      { sub: user.id, phone: user.phone, role: user.role, tenant_id: user.tenant_id, typ: 'access' },
      false
    );
    return { access_token: accessToken, refresh_token: refreshToken, user };
  }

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
        // AUD-C1-004: charge the failure to the live SMS challenge so the
        // existing 3-attempt lockout also gates TOTP guessing.
        await this.otp.recordFailedTotpAttempt(phone, dto.purpose);
        throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid two-factor code' }, 401);
      }
      if (!(await this.auth.checkAndRecordTotpStep(phone, totpRes.step))) {
        throw new HttpException({ code: 'TOTP_REPLAYED', message: 'Two-factor code already used; wait for next code' }, 401);
      }
    }

    // SEC-01 / F-02 / F-05 / F-10: tenant identity and user UUID resolved server-side.
    const identity = await this.auth.resolveIdentity(phone, {
      purpose: dto.purpose,
      preferredTenantId: dto.tenant_id
    });

    // ADM-01 / DB-001: a platform admin must have TOTP enrolled before ANY
    // session token is issued. Runs AFTER resolveIdentity (so the row's
    // is_platform_admin flag is known) and immediately before token signing.
    // AUD-C1-004: the SMS OTP is consumed only after this gate (the
    // enroll-required branch consumes it explicitly before returning) so a
    // pending-secret TOTP failure can be charged to the still-live challenge.
    if (identity.isPlatformAdmin) {
      const gate = await this.auth.getPlatformAdminTotpState(identity.phone);
      if (!gate.active && !gate.pending) {
        // No secret at all: refuse the token and hand back a short-lived
        // enrollment token usable ONLY on /auth/2fa/enroll|status|verify.
        const enrollToken = this.jwt.sign(
          { sub: identity.userId, phone: identity.phone, typ: 'totp_enroll', scope: 'totp_enroll' },
          { expiresIn: '900s' }
        );
        this.audit.record({
          actor: identity.userId,
          tenantId: null,
          action: 'auth.otp.verify',
          resource: 'user/' + identity.userId,
          reason: 'totp_enroll_required'
        });
        // Consume before the gate response (existing ordering): after
        // enrolling, the admin requests a fresh OTP.
        await this.otp.consume(phone, dto.purpose);
        throw new HttpException(
          {
            code: 'TOTP_ENROLL_REQUIRED',
            message: 'Platform admin must enroll TOTP before sign in',
            enroll_token: enrollToken,
            expires_in: 900
          },
          403
        );
      }
      if (!gate.active && gate.pending) {
        // Out-of-band provisioning (scripts/admin.ts) issues a pending
        // secret: the first login proves it and confirms the enrollment.
        if (!dto.totp) {
          throw new HttpException({ code: 'TOTP_REQUIRED', message: 'Two-factor code required' }, 401);
        }
        const totpRes = this.totp.verifyWithStep(gate.pending, dto.totp);
        if (!totpRes.valid || totpRes.step === undefined) {
          // AUD-C1-004: same failure accounting as the active-secret branch.
          await this.otp.recordFailedTotpAttempt(identity.phone, dto.purpose);
          throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid two-factor code' }, 401);
        }
        if (!(await this.auth.checkAndRecordTotpStep(identity.phone, totpRes.step))) {
          throw new HttpException({ code: 'TOTP_REPLAYED', message: 'Two-factor code already used; wait for next code' }, 401);
        }
        await this.auth.confirmTotpSecret(identity.phone, gate.pending);
        // AUD-C3-009: activating/replacing the second factor is the sensitive
        // mutation this whole gate protects; give it a distinct audit event
        // (the generic auth.otp.verify below cannot tell enrollment apart).
        this.audit.record({
          actor: identity.userId,
          tenantId: null,
          action: 'auth.2fa.confirm',
          resource: 'user/' + identity.userId,
          reason: 'totp_activated'
        });
      }
    }

    // AUD-C1-004: only consume the SMS code once every second-factor check
    // passed. A correct OTP paired with a correct TOTP therefore still
    // verifies after one or two failed TOTP attempts; the challenge is only
    // rejected once it reaches the 3-attempt lockout.
    await this.otp.consume(phone, dto.purpose);

    const payload: Record<string, unknown> = {
      sub: identity.userId,
      phone: identity.phone,
      role: identity.role,
      typ: 'access'
    };
    if (identity.tenantId) payload.tenant_id = identity.tenantId;
    if (identity.isPlatformAdmin) payload.is_platform_admin = true;

    const accessToken = this.signAccessToken(payload, identity.isPlatformAdmin);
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
    // ADM-01: rotation must not keep minting platform-admin tokens after
    // TOTP was removed. getTotpSecret fails closed (503) outside development.
    if (identity.isPlatformAdmin) {
      const totp = await this.auth.getTotpSecret(identity.phone);
      if (!totp) {
        await this.auth.revokeRefreshToken(undefined, identity.userId);
        const enrollToken = this.jwt.sign(
          { sub: identity.userId, phone: identity.phone, typ: 'totp_enroll', scope: 'totp_enroll' },
          { expiresIn: '900s' }
        );
        throw new HttpException(
          {
            code: 'TOTP_ENROLL_REQUIRED',
            message: 'Platform admin must re-enroll TOTP before sign in',
            enroll_token: enrollToken,
            expires_in: 900
          },
          403
        );
      }
    }
    const payload: Record<string, unknown> = {
      sub: identity.userId,
      phone: identity.phone,
      role: identity.role,
      typ: 'access'
    };
    if (identity.tenantId) payload.tenant_id = identity.tenantId;
    if (identity.isPlatformAdmin) payload.is_platform_admin = true;

    const accessToken = this.signAccessToken(payload, identity.isPlatformAdmin);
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
      let payload: Record<string, unknown> | undefined;
      try {
        payload = this.jwt.verify(authorization.slice(7)) as Record<string, unknown>;
      } catch {
        // ignore expired access token on logout
      }
      if (payload) {
        if (payload.typ === 'totp_enroll' || payload.scope === 'totp_enroll') {
          throw new HttpException(
            { code: 'TOKEN_SCOPE_INVALID', message: 'TOTP enrollment tokens cannot revoke sessions' },
            403
          );
        }
        userId = typeof payload.sub === 'string' ? payload.sub : undefined;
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
    const phone = this.resolvePhone(dto.phone, authorization, true);
    // AUD-C5-003: an out-of-band reset leaves a one-time pending secret for
    // the account owner to verify — a still-valid access token (stateless,
    // unrevokable) must not be able to overwrite it before the owner does.
    if (await this.auth.hasPendingResetEnrollment(phone)) {
      throw new HttpException(
        {
          code: 'TOTP_ENROLLMENT_PENDING',
          message: 'A reset enrollment is pending — verify the pending secret before enrolling a new one'
        },
        409
      );
    }
    // AUD-C2-005: re-enrollment must prove possession of the CURRENT second
    // factor. Otherwise any stolen access token could silently replace the
    // victim's authenticator with an attacker-chosen secret.
    const active = await this.auth.getTotpSecret(phone);
    if (active) {
      if (!dto.current_code) {
        throw new HttpException({ code: 'TOTP_REQUIRED', message: 'Current two-factor code required to re-enroll' }, 401);
      }
      if (!this.totp.verify(active, dto.current_code)) {
        throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid current two-factor code' }, 401);
      }
    }
    const secret = this.totp.generateSecret();
    await this.auth.setTotpSecret(phone, secret);
    this.audit.record({ actor: phone, tenantId: null, action: 'auth.2fa.enroll', resource: 'user', reason: 'totp' });
    return { secret, otpauth_url: this.totp.otpauthUrl(secret, phone) };
  }

  // FR-AUTH-007: disable 2FA after proving possession of the current code.
  @Post('2fa/disable')
  async disable2fa(@Body() dto: TwoFaDisableDto, @Headers('authorization') authorization?: string) {
    const phone = this.resolvePhone(dto.phone, authorization);
    // ADM-01: a platform admin can never remove their own TOTP (the 036
    // CHECK would reject it anyway); return a clean 403 instead of a 500.
    if (await this.auth.getPlatformAdminFlag(phone)) {
      throw new HttpException(
        { code: 'PLATFORM_ADMIN_TOTP_REQUIRED', message: 'Platform admins must keep two-factor authentication enabled' },
        403
      );
    }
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
    const resolved = this.resolvePhone(phone, authorization, true);
    const status = await this.auth.getTotpStatus(resolved);
    return { enabled: status.enabled, pending: status.pending };
  }

  // FR-AUTH-007: verify a TOTP code (and confirm any pending enrollment).
  @Post('2fa/verify')
  async verify2fa(@Body() dto: TwoFaVerifyDto, @Headers('authorization') authorization?: string) {
    const phone = this.resolvePhone(dto.phone, authorization, true);
    // AUD-C2-005: read active and pending separately. Only a pending secret
    // whose code just matched may be promoted, and replacing an existing
    // active secret additionally requires proof of that active factor.
    const state = await this.auth.getTotpState(phone);
    if (!state.active && !state.pending) {
      throw new HttpException({ code: 'TOTP_NOT_ENABLED', message: 'Two-factor authentication is not enabled' }, 404);
    }
    if (state.pending) {
      if (!this.totp.verify(state.pending, dto.code)) {
        throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid two-factor code' }, 401);
      }
      if (state.active) {
        if (!dto.current_code) {
          throw new HttpException({ code: 'TOTP_REQUIRED', message: 'Current two-factor code required to replace an existing factor' }, 401);
        }
        if (!this.totp.verify(state.active, dto.current_code)) {
          throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid current two-factor code' }, 401);
        }
      }
      await this.auth.confirmTotpSecret(phone, state.pending);
      // AUD-C3-009: audit the activation/replacement. `state.active` being set
      // means an existing factor is being REPLACED (the C2-005-sensitive path).
      this.audit.record({
        actor: phone,
        tenantId: null,
        action: 'auth.2fa.confirm',
        resource: 'user',
        reason: state.active ? 'totp_replaced' : 'totp_activated'
      });
      return { valid: true };
    }
    // No pending secret: validation-only against the active factor.
    if (!this.totp.verify(state.active as string, dto.code)) {
      throw new HttpException({ code: 'TOTP_INVALID', message: 'Invalid two-factor code' }, 401);
    }
    return { valid: true };
  }

  private resolveIdentityFromCaller(
    bodyPhone: string | undefined,
    bodyTenantId: string | undefined,
    authorization: string | undefined,
    devRole?: string,
    allowTotpEnroll = false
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
      // ADM-01: TOTP-enrollment tokens are accepted ONLY by the endpoints
      // that explicitly opt in (2fa/enroll, 2fa/status, 2fa/verify). Every
      // other endpoint that resolves a caller rejects them here (default-deny
      // by the token's typ/scope purpose claims - not per-endpoint deny lists).
      if ((payload.typ === 'totp_enroll' || payload.scope === 'totp_enroll') && !allowTotpEnroll) {
        throw new HttpException(
          { code: 'TOKEN_SCOPE_INVALID', message: 'TOTP enrollment tokens are only valid on /auth/2fa enrollment endpoints' },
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

  private resolvePhone(bodyPhone: string | undefined, authorization: string | undefined, allowTotpEnroll = false): string {
    const caller = this.resolveIdentityFromCaller(bodyPhone, undefined, authorization, undefined, allowTotpEnroll);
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
