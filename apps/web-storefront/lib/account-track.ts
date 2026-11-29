// cms-018: account→track links must never carry the customer phone in the
// URL (browser history, referrers, proxy/access logs). Token orders use the
// unguessable /track?t= link; legacy orders without a token hand off only
// the order number and let the track page collect the phone in its form.
// `slug` is tenant context, not PII, so it stays for tenant disambiguation.
export function accountTrackHref(
  order: { number: string; trackingToken: string | null },
  slug: string
): string {
  if (order.trackingToken) {
    return '/track?t=' + encodeURIComponent(order.trackingToken) + '&slug=' + encodeURIComponent(slug);
  }
  return '/track?number=' + encodeURIComponent(order.number) + '&slug=' + encodeURIComponent(slug);
}
