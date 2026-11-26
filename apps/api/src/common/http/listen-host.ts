// SEC-001 host binding policy: the API binds 127.0.0.1 by default so a dev
// API with dev-auth backdoors is never reachable from the LAN. Live
// quick-tunnel demos (ALLOW_TUNNEL_HOSTS set) need 0.0.0.0 so cloudflared can
// reach the API. An explicit HOST env var overrides both (e.g. containerized
// deployments behind a reverse proxy).
export function resolveListenHost(env: NodeJS.ProcessEnv = process.env): string {
  const host = (env.HOST ?? '').trim();
  if (host) return host;
  const tunnelHosts = (env.ALLOW_TUNNEL_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return tunnelHosts.length > 0 ? '0.0.0.0' : '127.0.0.1';
}
