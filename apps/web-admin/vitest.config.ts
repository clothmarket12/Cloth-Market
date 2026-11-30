import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Unit-test runner for web-admin (cycle-5: frontend smoke coverage).
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    globals: false,
    server: { deps: { optimizer: { web: { enabled: false }, ssr: { enabled: false } } } }
  }
});
