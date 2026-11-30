import type { Lang } from './i18n';

// AUD-C3-016: internal links must keep the active locale prefix. The proxy's
// invisible /en rewrite is a legacy fallback for external/crawler URLs only —
// the app's own navigation must be explicit, otherwise a click from /ur drops
// the user back onto English (URL bar, reload and shared links all lose /ur).
const LOCALE_PREFIX = /^\/(en|ur)(?=[/?#]|$)/;

/**
 * Prefix an internal href with the current UI locale. Leaves untouched:
 * - same-page anchors ('#shops') and any non-root path (external/absolute),
 * - protocol-relative URLs ('//cdn...'),
 * - hrefs that already carry an en/ur prefix.
 * '/' , '/?q=' and '/#anchor' are normalized so they never become a double slash.
 */
export function localizeHref(lang: Lang, href: string): string {
  if (!href.startsWith('/') || href.startsWith('//')) return href;
  if (LOCALE_PREFIX.test(href)) return href;
  if (href === '/') return `/${lang}`;
  if (href.startsWith('/?') || href.startsWith('/#')) return `/${lang}${href.slice(1)}`;
  return `/${lang}${href}`;
}
