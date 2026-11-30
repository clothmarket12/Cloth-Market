'use client';

import Link from 'next/link';
import type { ComponentProps } from 'react';
import { useI18n } from '@/lib/i18n';
import { localizeHref } from '@/lib/locale-href';

type LinkProps = ComponentProps<typeof Link>;

/**
 * AUD-C3-016: locale-aware drop-in for next/link. String hrefs are prefixed
 * with the current UI locale (see localizeHref), so internal navigation from
 * /ur never silently falls back to /en. Non-string hrefs pass through as-is.
 */
export default function LocaleLink({ href, ...rest }: LinkProps) {
  const { lang } = useI18n();
  return <Link href={typeof href === 'string' ? localizeHref(lang, href) : href} {...rest} />;
}
