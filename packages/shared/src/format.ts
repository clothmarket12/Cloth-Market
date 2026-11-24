// Pure integer currency formatting & Asia/Karachi (UTC+5, no DST) helpers.

export const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NAIVE_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function formatPaisa(paisa: number): string {
  if (!Number.isFinite(paisa)) return 'Rs 0.00';
  const rounded = Math.round(paisa);
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}Rs ${wholeStr}.${frac}`;
}

export function toPktDateKey(date: Date | string | number = new Date()): string {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    throw new Error('INVALID_DATE');
  }
  return new Date(d.getTime() + PKT_OFFSET_MS).toISOString().slice(0, 10);
}

function parseDateOnlyParts(raw: string): [number, number, number] | null {
  const match = DATE_ONLY_RE.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error('INVALID_DATE_RANGE');
  }
  return [year, month, day];
}

function parseNaivePktDateTime(raw: string): Date | null {
  const match = NAIVE_DATETIME_RE.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const ms = match[7] !== undefined ? Number(match[7].slice(0, 3).padEnd(3, '0')) : 0;

  if (hour > 23 || minute > 59 || second > 59) {
    throw new Error('INVALID_DATE_RANGE');
  }

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    throw new Error('INVALID_DATE_RANGE');
  }

  return new Date(utcMs - PKT_OFFSET_MS);
}

export function getPktDayRange(
  from?: Date | string,
  to?: Date | string,
  now: Date = new Date(),
): { fromDate: Date; toDate: Date } {
  let fromDate: Date;
  if (!from) {
    const todayKey = toPktDateKey(now);
    const [y, m, d] = parseDateOnlyParts(todayKey)!;
    fromDate = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0) - PKT_OFFSET_MS);
  } else if (typeof from === 'string') {
    const trimmed = from.trim();
    const parts = parseDateOnlyParts(trimmed);
    if (parts) {
      const [y, m, d] = parts;
      fromDate = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0) - PKT_OFFSET_MS);
    } else {
      fromDate = parseNaivePktDateTime(trimmed) ?? new Date(trimmed);
    }
  } else {
    fromDate = new Date(from.getTime());
  }

  let toDate: Date;
  if (!to) {
    toDate = new Date(now.getTime());
  } else if (typeof to === 'string') {
    const trimmed = to.trim();
    const parts = parseDateOnlyParts(trimmed);
    if (parts) {
      const [y, m, d] = parts;
      toDate = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999) - PKT_OFFSET_MS);
    } else {
      toDate = parseNaivePktDateTime(trimmed) ?? new Date(trimmed);
    }
  } else {
    toDate = new Date(to.getTime());
  }

  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate > toDate) {
    throw new Error('INVALID_DATE_RANGE');
  }

  return { fromDate, toDate };
}

export function formatPktDateTime(iso: Date | string | number): string {
  if (iso === '' || iso === null || iso === undefined) return '';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = new Date(d.getTime() + PKT_OFFSET_MS);
  const day = String(p.getUTCDate()).padStart(2, '0');
  const month = MONTHS[p.getUTCMonth()];
  const year = p.getUTCFullYear();
  const h24 = p.getUTCHours();
  const ampm = h24 >= 12 ? 'pm' : 'am';
  const h12 = String(h24 % 12 || 12).padStart(2, '0');
  const min = String(p.getUTCMinutes()).padStart(2, '0');
  return `${day} ${month} ${year}, ${h12}:${min} ${ampm} PKT`;
}
