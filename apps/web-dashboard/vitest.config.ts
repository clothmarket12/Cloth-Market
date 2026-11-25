import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Unit-test runner for web-dashboard (cycle-5: frontend smoke coverage).
// Kept separate from vite.config.ts so `vite build` is unaffected.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    globals: false
  }
});
