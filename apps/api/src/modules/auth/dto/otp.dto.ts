import { PHONE_PATTERN } from '@clothmarket/shared';
import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class OtpRequestDto {
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;

  @IsIn(['login', 'reset', 'staff_invite', 'pos_sensitive', 'shop_register'])
  purpose!: string;
}

export class OtpVerifyDto {
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone!: string;

  // APIDB-019: shop_register is request-side only — the verify controller
  // guard (auth.controller.ts, F-65) deliberately refuses it for token
  // issuance; shop registration consumes it via AdminService.peekVerify.
  @IsIn(['login', 'reset', 'staff_invite', 'pos_sensitive', 'shop_register'])
  purpose!: string;

  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;

  // FR-AUTH-007: required at login when the user has TOTP enabled.
  @IsOptional()
  @Matches(/^\d{6}$/, { message: 'totp must be 6 digits' })
  totp?: string;

  // Optional tenant switcher hint when a user belongs to multiple approved tenants.
  @IsOptional()
  @IsString()
  tenant_id?: string;
}

export class RefreshTokenDto {
  @IsString()
  @IsNotEmpty()
  refresh_token!: string;

  @IsOptional()
  @IsString()
  tenant_id?: string;
}

export class LogoutDto {
  @IsOptional()
  @IsString()
  refresh_token?: string;
}

// FR-AUTH-007: TOTP enrollment. Production derives the phone from the
// caller's Bearer token; dev builds may pass it (dev identity model).
export class TwoFaEnrollDto {
  @IsOptional()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone?: string;

  // AUD-C2-005: re-enrollment MUST prove possession of the CURRENT second
  // factor before a new pending secret may replace it.
  @IsOptional()
  @Matches(/^\d{6}$/, { message: 'current_code must be 6 digits' })
  current_code?: string;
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

  // AUD-C2-005: when a pending secret would REPLACE an existing active
  // secret, the promoter must also prove possession of the active factor.
  @IsOptional()
  @Matches(/^\d{6}$/, { message: 'current_code must be 6 digits' })
  current_code?: string;
}

// BR-10 / F-17: staff/manager PIN re-verification (4-6 digit static Manager PIN
// or 6-digit pos_sensitive OTP fallback).
export class PinVerifyDto {
  @Matches(/^\d{4,6}$/, { message: 'pin must be 4 to 6 digits' })
  pin!: string;

  @IsIn(['pos_sensitive'])
  purpose!: string;

  @IsOptional()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone?: string;

  @IsOptional()
  @IsString()
  tenant_id?: string;
}

export class PinSetDto {
  @Matches(/^\d{4,6}$/, { message: 'pin must be 4 to 6 digits' })
  pin!: string;

  @IsOptional()
  @Matches(PHONE_PATTERN, { message: 'phone must be 10-15 digits' })
  phone?: string;
}

// FR-AUTH-LOGIN: password login with EMAIL-based 2FA (no SMS).
export class PasswordLoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  identifier!: string; // phone or email

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;
}

export class PasswordLoginVerifyDto {
  @IsUUID()
  challenge_id!: string;

  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;

  @IsOptional()
  @IsBoolean()
  remember_me?: boolean;
}
