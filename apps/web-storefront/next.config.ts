import path from "node:path";
import type { NextConfig } from "next";
import { IMAGE_HOST, IMAGE_PROTOCOL } from './lib/image-host';
import { securityHeaders } from './lib/security-headers';

const nextConfig: NextConfig = {
  // AUD-C1-003: Turbopack requires an absolute root (Next 16 docs); resolve
  // from this config's own location so the monorepo root is correct no matter
  // which cwd `next build`/`next dev` is launched from. The out-of-tree
  // @clothmarket/shared dependency depends on this resolving to the repo root.
  turbopack: {
    root: path.resolve(__dirname, '../..')
  },
  // cms-017: image-optimizer allowlist — the CDN host from env (default
  // storage.clothmarket.pk) plus localhost for dev uploads.
  images: {
    remotePatterns: [
      { protocol: IMAGE_PROTOCOL, hostname: IMAGE_HOST, pathname: '/**' },
      { protocol: 'http', hostname: 'localhost', pathname: '/**' }
    ]
  },
  // cms-011: baseline security headers on every route. CSP is Report-Only
  // first — a nonce would force dynamic rendering and break the ISR/static
  // prerender contract (4.15/4.24/4.25). Header config applies at serve time,
  // not render time, so it does not disturb the prerender gate.
  headers: async () => securityHeaders()
};

export default nextConfig;
