// DEV-011 (6.23): in-process HTTP metrics — zero-dependency counters exposed
// in Prometheus text format behind the METRICS_ENABLED gate. Deliberately NOT
// the OpenTelemetry SDK: counters are cheap to record on every request, and
// the OTel SDK is adopted only once a collector endpoint exists (6.23
// recommendedDecision). Counters are per-process by design; a multi-instance
// deployment aggregates them at the Prometheus scrape layer.

export interface RouteDuration {
  count: number;
  sumMs: number;
  // Cumulative bucket counts, one per DURATION_BUCKETS_MS entry (+Inf = count).
  buckets: number[];
}

export interface MetricsSnapshot {
  requestsTotal: number;
  inFlight: number;
  status4xx: number;
  status5xx: number;
  byRoute: Record<string, number>;
  // SYS-TST-008: per-route latency histogram (seconds on the wire) + aggregate.
  durationBucketsMs: number[];
  durationByRoute: Record<string, RouteDuration>;
  durationAggregate: RouteDuration;
  // SYS-TST-008: approximate p99 (ms) over all requests, from the histogram.
  durationP99Ms: number;
}

const counters = {
  requestsTotal: 0,
  inFlight: 0,
  status4xx: 0,
  status5xx: 0
};
const byRoute = new Map<string, number>();

// SYS-TST-008: latency histograms. Log-scale millisecond buckets keep the
// series cheap (bounded by the same 1000-route cap as byRoute) while letting
// Prometheus compute p50/p99 via histogram_quantile; we also expose a coarse
// aggregate p99 gauge for deployments without a PromQL layer.
const DURATION_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
const byRouteDuration = new Map<string, RouteDuration>();
const aggregateDuration: RouteDuration = {
  count: 0,
  sumMs: 0,
  buckets: new Array(DURATION_BUCKETS_MS.length + 1).fill(0)
};

function emptyDuration(): RouteDuration {
  return { count: 0, sumMs: 0, buckets: new Array(DURATION_BUCKETS_MS.length + 1).fill(0) };
}

function recordDuration(stats: RouteDuration, durationMs: number): void {
  const safe = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
  stats.count += 1;
  stats.sumMs += safe;
  // Cumulative buckets: every bucket whose bound >= duration.
  for (let i = 0; i < DURATION_BUCKETS_MS.length; i++) {
    if (safe <= DURATION_BUCKETS_MS[i]) {
      for (let j = i; j < DURATION_BUCKETS_MS.length; j++) stats.buckets[j] += 1;
      break;
    }
  }
  stats.buckets[DURATION_BUCKETS_MS.length] += 1; // +Inf
}

/** Approximate quantile (0..1) in ms from a cumulative-bucket histogram. */
export function histogramQuantileMs(stats: RouteDuration, q: number): number {
  if (stats.count === 0) return 0;
  const target = Math.ceil(q * stats.count);
  for (let i = 0; i < DURATION_BUCKETS_MS.length; i++) {
    if (stats.buckets[i] >= target) return DURATION_BUCKETS_MS[i];
  }
  return DURATION_BUCKETS_MS[DURATION_BUCKETS_MS.length - 1];
}

/** METRICS_ENABLED=true serves GET /api/v1/metrics; anything else hides it (404). */
export function isMetricsEnabled(): boolean {
  return process.env.METRICS_ENABLED === 'true';
}

// UUID path segments (and bare numeric segments) collapse to :id so the
// per-route counter stays bounded instead of minting a series per resource.
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT = /^\d+$/;
// AUD-C2-033 / AUD-C3-030: order/invoice/credit-note/RMA numbers are
// per-resource identifiers. Generalize the prefix to any 2-8 uppercase letters
// so a tenant-configurable invoice_prefix (F-055) is collapsed too, rather than
// only the built-in ORD/INV/CRN/RMA/ADJ.
const DOC_NUMBER_SEGMENT = /^[A-Z]{2,8}-\d{4}-\d{6}$/i;
const MD5_SEGMENT = /^[0-9a-f]{32}$/i;
// AUD-C3-030 / AUD-C4-028: public storefront routes live at /s/<slug>/... and
// are fully unauthenticated. Without collapsing the slug the byRoute map
// mints one series per slug an anonymous requester invents (the
// requestFinished hook fires on every response, including 404s). Collapse
// POSITIONALLY — any non-empty segment immediately after 's' — instead of
// matching the raw segment against a DNS-label regex: percent-encoded
// (demo%2dshop), unicode (d%C3%A9mo) and encoded-slash variants bypassed the
// regex and each minted a distinct series.
export function normalizeRoutePath(path: string): string {
  const clean = (path ?? '').split('?')[0];
  const segments = clean.split('/');
  // AUD-C5-008: Express matches routes case-insensitively by default, so
  // '/S/...' and '/%73/...' reach the same handler as '/s/...' — decode each
  // segment (guarded) and run the positional check on the DECODED forms so
  // encoded variants collapse too.
  const decodedSegments = segments.map((seg) => {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  });
  return decodedSegments
    .map((decoded, i) => {
      // The slug occupies the /s/ position (decodedSegments[i-1] is 's',
      // case-insensitive). Any non-empty segment there is treated as a slug —
      // checking it first so a numeric/uuid-looking slug is not mistaken for
      // :id.
      if (i > 0 && decodedSegments[i - 1].toLowerCase() === 's' && decoded !== '') return ':slug';
      return UUID_SEGMENT.test(decoded) || NUMERIC_SEGMENT.test(decoded) || DOC_NUMBER_SEGMENT.test(decoded) || MD5_SEGMENT.test(decoded)
        ? ':id'
        : decoded;
    })
    .join('/');
}

export function requestStarted(): void {
  counters.inFlight += 1;
}

export function requestFinished(method: string, path: string, statusCode: number, durationMs?: number): void {
  counters.inFlight = Math.max(0, counters.inFlight - 1);
  counters.requestsTotal += 1;
  if (statusCode >= 500) counters.status5xx += 1;
  else if (statusCode >= 400) counters.status4xx += 1;
  const key = String(method ?? 'GET').toUpperCase() + ' ' + normalizeRoutePath(path);
  // AUD-C5-007: normalization collapses the known shapes, but any OTHER
  // free-form segment (and every unmatched 404 path) still mints its own
  // series — an anonymous requester can grow this map without bound. Cap
  // the series count and fold overflow into a catch-all bucket.
  let effectiveKey = key;
  if (byRoute.has(key) || byRoute.size < 1000) {
    byRoute.set(key, (byRoute.get(key) ?? 0) + 1);
  } else {
    effectiveKey = '<other>';
    byRoute.set('<other>', (byRoute.get('<other>') ?? 0) + 1);
  }
  // SYS-TST-008: record latency under the SAME bounded key so the histogram
  // inherits the series cap. The aggregate histogram backs the p99 gauge.
  const dur = Number.isFinite(durationMs) ? (durationMs as number) : 0;
  let stats = byRouteDuration.get(effectiveKey);
  if (!stats) {
    stats = emptyDuration();
    byRouteDuration.set(effectiveKey, stats);
  }
  recordDuration(stats, dur);
  recordDuration(aggregateDuration, dur);
}

/** Read-only snapshot (used by tests and the renderer). */
export function getMetricsSnapshot(): MetricsSnapshot {
  return {
    requestsTotal: counters.requestsTotal,
    inFlight: counters.inFlight,
    status4xx: counters.status4xx,
    status5xx: counters.status5xx,
    byRoute: Object.fromEntries([...byRoute.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    durationBucketsMs: [...DURATION_BUCKETS_MS],
    durationByRoute: Object.fromEntries(
      [...byRouteDuration.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([k, v]) => [k, { count: v.count, sumMs: v.sumMs, buckets: [...v.buckets] }])
    ),
    durationAggregate: {
      count: aggregateDuration.count,
      sumMs: aggregateDuration.sumMs,
      buckets: [...aggregateDuration.buckets]
    },
    durationP99Ms: histogramQuantileMs(aggregateDuration, 0.99)
  };
}

// Prometheus label values escape backslash, double quote and newline.
function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/** Prometheus text exposition format (version 0.0.4). */
export function renderMetrics(): string {
  const snap = getMetricsSnapshot();
  const lines = [
    '# HELP clothmarket_http_requests_total Total HTTP requests handled by this API process.',
    '# TYPE clothmarket_http_requests_total counter',
    'clothmarket_http_requests_total ' + snap.requestsTotal,
    '# HELP clothmarket_http_requests_in_flight Requests currently being processed.',
    '# TYPE clothmarket_http_requests_in_flight gauge',
    'clothmarket_http_requests_in_flight ' + snap.inFlight,
    '# HELP clothmarket_http_responses_4xx_total Responses with a 4xx status code.',
    '# TYPE clothmarket_http_responses_4xx_total counter',
    'clothmarket_http_responses_4xx_total ' + snap.status4xx,
    '# HELP clothmarket_http_responses_5xx_total Responses with a 5xx status code.',
    '# TYPE clothmarket_http_responses_5xx_total counter',
    'clothmarket_http_responses_5xx_total ' + snap.status5xx,
    '# HELP clothmarket_http_requests_by_route_total Requests per normalized route (path ids collapsed).',
    '# TYPE clothmarket_http_requests_by_route_total counter'
  ];
  for (const [route, count] of Object.entries(snap.byRoute)) {
    lines.push('clothmarket_http_requests_by_route_total{route="' + escapeLabelValue(route) + '"} ' + count);
  }
  // SYS-TST-008: per-route duration histogram (seconds) + aggregate p99 gauge.
  lines.push(
    '# HELP clothmarket_http_request_duration_seconds HTTP request duration in seconds (per normalized route).',
    '# TYPE clothmarket_http_request_duration_seconds histogram'
  );
  const bucketBounds = [...snap.durationBucketsMs, Infinity];
  for (const [route, stats] of Object.entries(snap.durationByRoute)) {
    const label = 'route="' + escapeLabelValue(route) + '"';
    bucketBounds.forEach((boundMs, i) => {
      const le = Number.isFinite(boundMs) ? String(boundMs / 1000) : '+Inf';
      lines.push(
        'clothmarket_http_request_duration_seconds_bucket{' + label + ',le="' + le + '"} ' + stats.buckets[i]
      );
    });
    lines.push('clothmarket_http_request_duration_seconds_sum{' + label + '} ' + stats.sumMs / 1000);
    lines.push('clothmarket_http_request_duration_seconds_count{' + label + '} ' + stats.count);
  }
  lines.push(
    '# HELP clothmarket_http_request_duration_p99_seconds Approximate p99 HTTP request duration (all routes).',
    '# TYPE clothmarket_http_request_duration_p99_seconds gauge',
    'clothmarket_http_request_duration_p99_seconds ' + snap.durationP99Ms / 1000
  );
  return lines.join('\n') + '\n';
}
