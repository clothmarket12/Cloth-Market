// SEC-002 guard: the dashboard index.html must ship a Content-Security-Policy
// meta (vite.config.ts tightens/relaxes it per mode and also sends a header).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const candidates = [
  resolve(process.cwd(), 'index.html'),
  resolve(process.cwd(), 'apps/web-dashboard/index.html')
];
const htmlPath = candidates.find((p) => existsSync(p));
if (!htmlPath) throw new Error('index.html not found from ' + process.cwd());
const html = readFileSync(htmlPath, 'utf-8');

describe('SEC-002 dashboard CSP', () => {
  it('index.html declares a Content-Security-Policy meta tag', () => {
    const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
    expect(meta, 'missing CSP meta tag').toBeTruthy();
    const policy = meta![1];
    for (const directive of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      'connect-src',
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'"
    ]) {
      expect(policy, `missing ${directive}`).toContain(directive);
    }
    // The production meta must not allow inline scripts.
    expect(policy).not.toContain("script-src 'self' 'unsafe-inline'");
  });

  it('vite.config.ts derives connect-src from the API origin and denies framing', () => {
    const configCandidates = [
      resolve(process.cwd(), 'vite.config.ts'),
      resolve(process.cwd(), 'apps/web-dashboard/vite.config.ts')
    ];
    const configPath = configCandidates.find((p) => existsSync(p));
    expect(configPath, 'vite.config.ts not found').toBeTruthy();
    const config = readFileSync(configPath!, 'utf-8');
    expect(config).toContain('VITE_API_URL');
    expect(config).toContain("frame-ancestors 'none'");
    expect(config).toContain('Content-Security-Policy');
    // SYS2-ADM-005: the preview server (vite preview) must also send the
    // framing-deny headers; production static hosts get the shipped snippet.
    expect(config).toContain('configurePreviewServer');
    expect(config).toContain('X-Frame-Options');
  });

  it('ships a dist/_headers snippet that denies framing on static hosts (SYS2-ADM-005)', () => {
    const headersPath = resolve(process.cwd(), 'public/_headers');
    expect(existsSync(headersPath), 'public/_headers not found').toBe(true);
    const headers = readFileSync(headersPath!, 'utf-8');
    expect(headers).toContain("frame-ancestors 'none'");
    expect(headers).toContain('X-Frame-Options: DENY');
  });
});
