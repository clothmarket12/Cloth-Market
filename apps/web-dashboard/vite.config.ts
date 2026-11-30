import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import type { Plugin } from 'vite'

const CSP_META_RE = /<meta http-equiv="Content-Security-Policy"[^>]*>/

// SEC-002: the shop dashboard stores 30-day refresh tokens in localStorage, so
// ship a Content-Security-Policy on the only web surface that had none.
// `script-src 'self'` holds in the production build; dev must allow Vite's
// inline React-refresh preamble and the HMR WebSocket. The policy is injected
// into index.html (meta) and served as a response header (dev/preview), where
// frame-ancestors is also enforceable.
function cspPlugin(apiUrl: string): Plugin {
  const apiOrigin = (() => {
    try {
      return new URL(apiUrl).origin
    } catch {
      return 'http://localhost:3000'
    }
  })()

  const policy = (dev: boolean, withFrameAncestors = false): string => {
    const directives = [
      "default-src 'self'",
      dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https:",
      `connect-src 'self' ${apiOrigin}${dev ? ' ws: wss:' : ''}`,
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'"
    ]
    if (withFrameAncestors) directives.push("frame-ancestors 'none'")
    return directives.join('; ')
  }

  const devPolicy = policy(true, true)
  const prodPolicy = policy(false, true)

  return {
    name: 'clothmarket-csp',
    transformIndexHtml(html, ctx) {
      const meta = `<meta http-equiv="Content-Security-Policy" content="${policy(Boolean(ctx.server))}" />`
      return CSP_META_RE.test(html) ? html.replace(CSP_META_RE, meta) : html.replace('</head>', `  ${meta}\n  </head>`)
    },
    configureServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', devPolicy)
        res.setHeader('X-Frame-Options', 'DENY')
        next()
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', prodPolicy)
        res.setHeader('X-Frame-Options', 'DENY')
        next()
      })
    }
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiUrl = process.env.VITE_API_URL ?? env.VITE_API_URL ?? 'http://localhost:3000/api/v1'
  return {
    plugins: [react(), cspPlugin(apiUrl)],
    // Permit ephemeral cloudflared quick-tunnel hosts for live demos; regular
    // localhost/network hosts are unaffected.
    server: { allowedHosts: ['.trycloudflare.com'] },
  }
})
