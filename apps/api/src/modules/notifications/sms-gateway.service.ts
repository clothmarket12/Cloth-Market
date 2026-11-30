import { Injectable } from '@nestjs/common';
import { logJson } from '../../common/observability/json-log';
import { smsGatewayUrlFromEnv } from '../../runtime-env';

// FR-NTF-001 / SEC-011: the real SMS gateway adapter, shared by OtpService
// and NotificationService so there is exactly ONE delivery path and one
// configuration source of truth (SMS_GATEWAY_URL, with SMS_API_URL /
// SMS_WEBHOOK_URL as legacy aliases; optional SMS_API_KEY sent as a Bearer
// token). The HTTP contract (POST JSON { channel, recipient, message,
// payload }, 5s timeout) is unchanged from NotificationService.dispatch.
//
// Mode semantics:
//   - development/test without a gateway URL: log to the console (the old
//     ConsoleSmsProvider behavior) so local runs and the e2e suite work.
//   - production: boot is refused by validateRuntimeEnv when no gateway is
//     configured (SMS_REQUIRED=false is the explicit opt-out), and any send
//     failure THROWS so callers fail loud instead of returning success.
//
// Node: global fetch (Node >= 18) and AbortSignal.timeout (Node >= 17.3)
// are already used by notifications.service.ts dispatch, so this works on
// the CI Node versions (20 build/e2e, 22 browser-e2e).

const GATEWAY_TIMEOUT_MS = 5000;

/** Structural seam so unit tests can pass a plain { send } stub. */
export interface SmsSender {
  send(phone: string, message: string): Promise<void>;
}

@Injectable()
export class SmsGatewayService implements SmsSender {
  /** Resolved gateway URL ('' when unconfigured). */
  static gatewayUrl(env: NodeJS.ProcessEnv = process.env): string {
    return smsGatewayUrlFromEnv(env);
  }

  async send(
    phone: string,
    message: string,
    meta?: { payload?: Record<string, unknown> }
  ): Promise<void> {
    const url = SmsGatewayService.gatewayUrl();
    if (!url) {
      const mode = process.env.NODE_ENV ?? 'production';
      if (mode !== 'development' && mode !== 'test') {
        throw new Error('SMS_GATEWAY_URL not configured');
      }
      console.log('[DEV SMS] to ' + phone + ': ' + message);
      return;
    }

    const startedAt = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.SMS_API_KEY ? { Authorization: `Bearer ${process.env.SMS_API_KEY}` } : {})
        },
        body: JSON.stringify({
          channel: 'sms',
          recipient: phone,
          message,
          payload: meta?.payload ?? {}
        }),
        signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS)
      });
      if (!res.ok) {
        throw new Error(`SMS gateway HTTP ${res.status} ${res.statusText}`);
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      const isTimeout =
        err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      // AUD-C1-005: route through logJson so the recipient-phone redaction applies.
      logJson('warn', 'GATEWAY_BOUNDARY_ERROR', {
        type: 'GATEWAY_BOUNDARY_ERROR',
        gateway: 'sms_gateway',
        channel: 'sms',
        recipient: phone,
        durationMs: Date.now() - startedAt,
        transient: isTimeout,
        error
      });
      throw err;
    }
  }
}
