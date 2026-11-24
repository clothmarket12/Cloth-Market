import { Injectable } from '@nestjs/common';
import { createHmac, randomBytes } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/, '').toUpperCase();
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

// RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30 s step, ±1 window) using only
// node:crypto — no external dependency (FR-AUTH-007).
@Injectable()
export class TotpService {
  generateSecret(): string {
    return base32Encode(randomBytes(20));
  }

  otpauthUrl(secret: string, phone: string): string {
    return (
      'otpauth://totp/ClothMarket:' +
      phone +
      '?secret=' +
      secret +
      '&issuer=ClothMarket&algorithm=SHA1&digits=6&period=30'
    );
  }

  verify(secret: string, code: string, window = 1): boolean {
    return this.verifyWithStep(secret, code, window).valid;
  }

  verifyWithStep(secret: string, code: string, window = 1): { valid: boolean; step?: number } {
    if (!/^\d{6}$/.test(code)) return { valid: false };
    const key = base32Decode(secret);
    const counter = Math.floor(Date.now() / 1000 / 30);
    for (let i = -window; i <= window; i += 1) {
      if (this.codeAt(key, counter + i) === code) {
        return { valid: true, step: counter + i };
      }
    }
    return { valid: false };
  }

  private codeAt(key: Buffer, counter: number): string {
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac('sha1', key).update(buf).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const num =
      ((digest[offset] & 0x7f) << 24) |
      (digest[offset + 1] << 16) |
      (digest[offset + 2] << 8) |
      digest[offset + 3];
    return String(num % 1000000).padStart(6, '0');
  }
}
