import type { NextConfig } from "next";
import { IMAGE_HOST, IMAGE_PROTOCOL } from './lib/image-host';

const nextConfig: NextConfig = {
  turbopack: {
    root: '../..'
  },
  // cms-017: image-optimizer allowlist — the CDN host from env (default
  // storage.clothmarket.pk) plus localhost for dev uploads.
  images: {
    remotePatterns: [
      { protocol: IMAGE_PROTOCOL, hostname: IMAGE_HOST, pathname: '/**' },
      { protocol: 'http', hostname: 'localhost', pathname: '/**' }
    ]
  }
};

export default nextConfig;
