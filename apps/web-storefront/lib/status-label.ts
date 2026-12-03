// SYS5-WEB-007: dynamic status values ('status.' + value) must never render
// the literal translation key. Known values resolve through the dictionaries;
// an unknown value falls back to 'status.unknown'; the raw value is shown only
// as a last resort when even the fallback key is missing. Pure (no React/Next
// imports) so node unit tests can cover it; re-exported by lib/i18n.
export type StatusT = (key: string, vars?: Record<string, string | number>) => string;

export function statusLabel(t: StatusT, status: string): string {
  const key = 'status.' + status;
  const label = t(key);
  if (label !== key) return label;
  const unknown = t('status.unknown');
  return unknown !== 'status.unknown' ? unknown : status;
}
