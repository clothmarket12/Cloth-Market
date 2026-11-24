import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Permit ephemeral cloudflared quick-tunnel hosts for live demos; regular
  // localhost/network hosts are unaffected.
  server: { allowedHosts: ['.trycloudflare.com'] },
})
