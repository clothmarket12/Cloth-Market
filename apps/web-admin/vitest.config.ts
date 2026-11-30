import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Unit-test runner for web-admin (cycle-5: frontend smoke coverage).
//
// AUD-C3-024: the Cycle-2 "dep optimizer disable" below was a no-op and has
// been removed. Root cause: vitest 5.1.1 keys `test.server.deps.optimizer` by
// Vite ENVIRONMENT NAME (here "client" for jsdom) and defaults it to OFF
// (dist: `resolved.deps.optimizer.client.enabled ??= false`). The committed
// block set `web` — a deprecated/ignored Vitest-3 alias for `client` — plus
// `ssr`, which jsdom tests never consume. The "esbuild JSON crash in the full
// App graph" it claimed to mitigate does NOT reproduce with the optimizer
// genuinely enabled (`client: { enabled: true }` passes 54/54 on this tree and
// vitest version). If that crash ever returns, capture the offending .json
// input and the exact vitest version in a comment here instead of silently
// turning the optimizer off.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    globals: false
  }
});
