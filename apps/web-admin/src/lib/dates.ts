// ADM-004 / UX-004: the platform's calendar days are Asia/Karachi (PKT,
// UTC+05:00, no DST). The admin audit-log date pickers emit bare YYYY-MM-DD;
// converting those with JavaScript's UTC parsing shifted the window +5 hours.
// Build the inclusive day boundaries in PKT instead and normalize to an ISO
// instant for the API's timestamptz comparison (and the CSV export, which
// uses the same query string).

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Convert an admin date input to a PKT day boundary.
 * - start: YYYY-MM-DDT00:00:00.000+05:00 → previous day 19:00:00.000Z
 * - end:   YYYY-MM-DDT23:59:59.999+05:00 → same day 18:59:59.999Z
 * Non-date strings pass through for backward compatibility; invalid input
 * yields null (the filter is then simply omitted).
 */
export function dateInputToPktIso(raw: string, endOfDay: boolean): string | null {
  const v = raw.trim();
  if (!v) return null;
  const iso = ISO_DATE.test(v)
    ? v + (endOfDay ? 'T23:59:59.999+05:00' : 'T00:00:00.000+05:00')
    : v;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
