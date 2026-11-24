// Pure TypeScript Code 128 barcode encoder (ISO/IEC 15417), no dependencies.
// Used for label printing (FR-BAR-005/006) and shared by the POS barcode
// pipeline. Symbols 0..105 are 11 modules wide (6 alternating bar/space
// elements); the STOP symbol (106) is 13 modules wide (7 elements).
//
// The 107-entry width table below is the canonical ISO 15417 pattern table.
// Each entry lists [bar, space, bar, space, bar, space] widths.

export const CODE128_PATTERNS: number[][] = [
  [2, 1, 2, 2, 2, 2], // 0
  [2, 2, 2, 1, 2, 2], // 1
  [2, 2, 2, 2, 2, 1], // 2
  [1, 2, 1, 2, 2, 3], // 3
  [1, 2, 1, 3, 2, 2], // 4
  [1, 3, 1, 2, 2, 2], // 5
  [1, 2, 2, 2, 1, 3], // 6
  [1, 2, 2, 3, 1, 2], // 7
  [1, 3, 2, 2, 1, 2], // 8
  [2, 2, 1, 2, 1, 3], // 9
  [2, 2, 1, 3, 1, 2], // 10
  [2, 3, 1, 2, 1, 2], // 11
  [1, 1, 2, 2, 3, 2], // 12
  [1, 2, 2, 1, 3, 2], // 13
  [1, 2, 2, 2, 3, 1], // 14
  [1, 1, 3, 2, 2, 2], // 15
  [1, 2, 3, 1, 2, 2], // 16
  [1, 2, 3, 2, 2, 1], // 17
  [2, 2, 3, 2, 1, 1], // 18
  [2, 2, 1, 1, 3, 2], // 19
  [2, 2, 1, 2, 3, 1], // 20
  [2, 1, 3, 2, 1, 2], // 21
  [2, 2, 3, 1, 1, 2], // 22
  [3, 1, 2, 1, 3, 1], // 23
  [3, 1, 1, 2, 2, 2], // 24
  [3, 2, 1, 1, 2, 2], // 25
  [3, 2, 1, 2, 2, 1], // 26
  [3, 1, 2, 2, 1, 2], // 27
  [3, 2, 2, 1, 1, 2], // 28
  [3, 2, 2, 2, 1, 1], // 29
  [2, 1, 2, 1, 2, 3], // 30
  [2, 1, 2, 3, 2, 1], // 31
  [2, 3, 2, 1, 2, 1], // 32
  [1, 1, 1, 3, 2, 3], // 33
  [1, 3, 1, 1, 2, 3], // 34
  [1, 3, 1, 3, 2, 1], // 35
  [1, 1, 2, 3, 1, 3], // 36
  [1, 3, 2, 1, 1, 3], // 37
  [1, 3, 2, 3, 1, 1], // 38
  [2, 1, 1, 3, 1, 3], // 39
  [2, 3, 1, 1, 1, 3], // 40
  [2, 3, 1, 3, 1, 1], // 41
  [1, 1, 2, 1, 3, 3], // 42
  [1, 1, 2, 3, 3, 1], // 43
  [1, 3, 2, 1, 3, 1], // 44
  [1, 1, 3, 1, 2, 3], // 45
  [1, 1, 3, 3, 2, 1], // 46
  [1, 3, 3, 1, 2, 1], // 47
  [3, 1, 3, 1, 2, 1], // 48
  [2, 1, 1, 3, 3, 1], // 49
  [2, 3, 1, 1, 3, 1], // 50
  [2, 1, 3, 1, 1, 3], // 51
  [2, 1, 3, 3, 1, 1], // 52
  [2, 1, 3, 1, 3, 1], // 53
  [3, 1, 1, 1, 2, 3], // 54
  [3, 1, 1, 3, 2, 1], // 55
  [3, 3, 1, 1, 2, 1], // 56
  [3, 1, 2, 1, 1, 3], // 57
  [3, 1, 2, 3, 1, 1], // 58
  [3, 3, 2, 1, 1, 1], // 59
  [3, 1, 4, 1, 1, 1], // 60
  [2, 2, 1, 4, 1, 1], // 61
  [4, 3, 1, 1, 1, 1], // 62
  [1, 1, 1, 2, 2, 4], // 63
  [1, 1, 1, 4, 2, 2], // 64
  [1, 2, 1, 1, 2, 4], // 65
  [1, 2, 1, 4, 2, 1], // 66
  [1, 4, 1, 1, 2, 2], // 67
  [1, 4, 1, 2, 2, 1], // 68
  [1, 1, 2, 2, 1, 4], // 69
  [1, 1, 2, 4, 1, 2], // 70
  [1, 2, 2, 1, 1, 4], // 71
  [1, 2, 2, 4, 1, 1], // 72
  [1, 4, 2, 1, 1, 2], // 73
  [1, 4, 2, 2, 1, 1], // 74
  [2, 4, 1, 2, 1, 1], // 75
  [2, 2, 1, 1, 1, 4], // 76
  [4, 1, 3, 1, 1, 1], // 77
  [2, 4, 1, 1, 1, 2], // 78
  [1, 3, 4, 1, 1, 1], // 79
  [1, 1, 1, 2, 4, 2], // 80
  [1, 2, 1, 1, 4, 2], // 81
  [1, 2, 1, 2, 4, 1], // 82
  [1, 1, 4, 2, 1, 2], // 83
  [1, 2, 4, 1, 1, 2], // 84
  [1, 2, 4, 2, 1, 1], // 85
  [4, 1, 1, 2, 1, 2], // 86
  [4, 2, 1, 1, 1, 2], // 87
  [4, 2, 1, 2, 1, 1], // 88
  [2, 1, 2, 1, 4, 1], // 89
  [2, 1, 4, 1, 2, 1], // 90
  [4, 1, 2, 1, 2, 1], // 91
  [1, 1, 1, 1, 4, 3], // 92
  [1, 1, 1, 3, 4, 1], // 93
  [1, 3, 1, 1, 4, 1], // 94
  [1, 1, 4, 1, 1, 3], // 95
  [1, 1, 4, 3, 1, 1], // 96
  [4, 1, 1, 1, 1, 3], // 97
  [4, 1, 1, 3, 1, 1], // 98
  [1, 1, 3, 1, 4, 1], // 99
  [1, 1, 4, 1, 3, 1], // 100
  [3, 1, 1, 1, 4, 1], // 101
  [4, 1, 1, 1, 3, 1], // 102
  [2, 1, 1, 4, 1, 2], // 103 START A
  [2, 1, 1, 2, 1, 4], // 104 START B
  [2, 1, 1, 2, 3, 2], // 105 START C
];

// STOP symbol: 13 modules across 7 bar/space elements.
export const CODE128_STOP: number[] = [2, 3, 3, 1, 1, 1, 2];

export const CODE128_START_A = 103;
export const CODE128_START_B = 104;
export const CODE128_START_C = 105;
export const CODE128_STOP_CODE = 106;
export const CODE128_SWITCH_A = 101; // valid from code set B
export const CODE128_SWITCH_B = 100; // valid from code set C
export const CODE128_SWITCH_C = 99; // valid from code set B

// Quiet zone: 10 blank modules on each side of the symbol (ISO/IEC 15417).
export const QUIET_ZONE_MODULES = 10;

export interface Code128Result {
  /** Alternating bar/space module widths (bars at even indexes). */
  widths: number[];
  /** Weighted mod-103 check digit (see checksum()). */
  checkDigit: number;
  /** Raw symbol values (start, data, check, stop) as a latin1 string. */
  encodedText: string;
}

/**
 * ISO/IEC 15417 mod-103 checksum: the start symbol value is added once, each
 * following symbol value is multiplied by its 1-based position.
 * Example gate: [105, 12, 34] -> (105 + 12*1 + 34*2) % 103 = 185 % 103 = 82.
 */
export function checksum(values: number[]): number {
  let sum = values[0] ?? 0;
  for (let i = 1; i < values.length; i++) {
    sum += values[i] * i;
  }
  return sum % 103;
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function digitRun(text: string, from: number): number {
  let end = from;
  while (end < text.length && isDigit(text[end])) end++;
  return end - from;
}

/** Code set B value for printable ASCII (32..126) -> 0..94. */
function valueOfB(ch: string): number {
  return ch.charCodeAt(0) - 32;
}

/**
 * Encode arbitrary printable ASCII (digits, upper/lowercase, '-', spaces) with
 * automatic code set switching between C (digit pairs) and B (everything
 * else). Empty input throws CODE128_EMPTY; non-printable/ASCII >126 throws
 * CODE128_CHARSET.
 */
export function encodeCode128(text: string): Code128Result {
  if (text.length === 0) {
    throw new Error('CODE128_EMPTY: cannot encode an empty string');
  }
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code > 126) {
      throw new Error(
        'CODE128_CHARSET: only printable ASCII (32-126) is supported, got char code ' + code
      );
    }
  }

  const values: number[] = [];
  // Start in code set C when at least 4 leading digits make pairing pay off;
  // otherwise start in B.
  const startC = digitRun(text, 0) >= 4;
  values.push(startC ? CODE128_START_C : CODE128_START_B);
  let mode: 'B' | 'C' = startC ? 'C' : 'B';

  let i = 0;
  while (i < text.length) {
    if (mode === 'C') {
      if (i + 1 < text.length && isDigit(text[i]) && isDigit(text[i + 1])) {
        values.push(Number(text[i] + text[i + 1]));
        i += 2;
      } else {
        values.push(CODE128_SWITCH_B); // 100: switch to B
        mode = 'B';
      }
    } else {
      const run = digitRun(text, i);
      if (run >= 4) {
        if (run % 2 === 0) {
          values.push(CODE128_SWITCH_C); // 99: switch to C
          mode = 'C';
        } else {
          // Odd run: keep one digit in B so the rest pairs cleanly in C.
          values.push(valueOfB(text[i]));
          i += 1;
          values.push(CODE128_SWITCH_C);
          mode = 'C';
        }
      } else {
        values.push(valueOfB(text[i]));
        i += 1;
      }
    }
  }

  const checkDigit = checksum(values);
  values.push(checkDigit);
  values.push(CODE128_STOP_CODE);

  const widths: number[] = [];
  for (const v of values) {
    widths.push(...(v === CODE128_STOP_CODE ? CODE128_STOP : CODE128_PATTERNS[v]));
  }

  return {
    widths,
    checkDigit,
    encodedText: String.fromCharCode(...values)
  };
}

/**
 * Render the bar pattern as SVG `<rect>` elements (module = 1 unit, height
 * 48). Spaces are implicit gaps between the black bars; wrap the result in a
 * `<g transform="translate(...)">` and (optionally) a non-uniform scale.
 */
export function renderBars(widths: number[]): string {
  let x = 0;
  const parts: string[] = [];
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i];
    if (w > 0 && i % 2 === 0) {
      parts.push(`<rect x="${x}" y="0" width="${w}" height="48" fill="#000000"/>`);
    }
    x += w;
  }
  return parts.join('');
}
