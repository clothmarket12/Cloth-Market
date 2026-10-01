import { IsIn, IsOptional, Matches } from 'class-validator';

const PHONE_PATTERN = /^\+?[0-9]{10,15}$/;

export class OtpRequestDto {
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;

  @IsIn(['login', 'reset', 'staff_invite', 'pos_sensitive'])
  purpose!: string;
}

export class OtpVerifyDto {
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;

  @IsIn(['login', 'reset', 'staff_invite', 'pos_sensitive'])
  purpose!: string;

  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;

  // FR-AUTH-007: required at login when the user has TOTP enabled.
  @IsOptional()
  @Matches(/^\d{6}$/, { message: 'totp must be 6 digits' })
  totp?: string;

  // SEC-01: tenantId was removed. Tenant identity is resolved server-side
  // from role_assignments — never from the request body.
}

// FR-AUTH-007: TOTP enrollment. Production derives the phone from the
// caller's Bearer token; dev builds may pass it (dev identity model).
export class TwoFaEnrollDto {
  @IsOptional()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone?: string;
}

export class TwoFaDisableDto {
  @IsOptional()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone?: string;

  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}

// FR-AUTH-007: prove possession of a TOTP code without mutating state — lets
// the security UI confirm a freshly scanned QR before relying on the setup.
export class TwoFaVerifyDto {
  @IsOptional()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone?: string;

  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}

// BR-10: staff PIN re-verification (docs/API-Spec.md POST /auth/pin/verify).
export class PinVerifyDto {
  @Matches(/^\d{6}$/, { message: 'pin must be 6 digits' })
  pin!: string;

  @IsIn(['pos_sensitive'])
  purpose!: string;

  // Dev-only convenience (the header-based dev identity has no phone);
  // production derives the phone from the caller's Bearer token instead.
  @IsOptional()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone?: string;
}
