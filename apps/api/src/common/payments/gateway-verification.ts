// SEC-002: The platform has no server-to-server payment-gateway verification
// adapter yet (no status/amount/signature check against any gateway). Until
// one is implemented, the only provider allowed to mark a payment captured is
// the dev sandbox, and only outside production. Any real GATEWAY_PROVIDER
// value is therefore rejected by canCapturePayments() callers instead of
// trusting a client-supplied reference string as proof of payment.
export const DEV_SANDBOX_GATEWAY = 'sandbox-capture';

export function canCapturePayments(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== 'production' && env.GATEWAY_PROVIDER === DEV_SANDBOX_GATEWAY;
}
