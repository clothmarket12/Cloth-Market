import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

export interface CapturedWebhookRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  jsonBody: unknown;
  receivedAt: string;
  signatureHeader?: string;
}

export interface WebhookSink {
  port: number;
  url: string;
  setResponse: (statusCode: number, body?: string) => void;
  getRequests: () => CapturedWebhookRequest[];
  clear: () => void;
  waitForRequests: (count: number, timeoutMs?: number) => Promise<CapturedWebhookRequest[]>;
  verifySignature: (req: CapturedWebhookRequest, secret: string) => boolean;
  close: () => Promise<void>;
}

/**
 * Computes the ClothMarket HMAC-SHA256 hex signature for a raw webhook payload.
 */
export function computeWebhookSignature(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a captured webhook request's `x-cm-signature` (or
 * `x-clothmarket-signature` fallback) using constant-time comparison.
 * Accepts the contract-v1 scheme (APIDB-014) — `t=<unix-seconds>,v1=<hex
 * HMAC-SHA256 over "t.body">` with a 300s tolerance window — and the legacy
 * raw-hex scheme so the harness's own synthetic requests keep verifying.
 */
export function verifyWebhookSignature(req: CapturedWebhookRequest, secret: string): boolean {
  const headerVal =
    req.signatureHeader ??
    (typeof req.headers['x-cm-signature'] === 'string'
      ? req.headers['x-cm-signature']
      : typeof req.headers['x-clothmarket-signature'] === 'string'
        ? req.headers['x-clothmarket-signature']
        : undefined);

  if (!headerVal) return false;
  const cleanHeader = headerVal.trim();
  const v1 = cleanHeader.match(/^t=(\d+),v1=([0-9a-f]{64})$/i);
  if (v1) {
    const t = Number(v1[1]);
    if (Math.abs(Math.floor(Date.now() / 1000) - t) > 300) return false;
    const expected = createHmac('sha256', secret).update(v1[1] + '.' + req.rawBody).digest('hex');
    return safeEqualHex(expected, v1[2].toLowerCase());
  }
  const legacy = cleanHeader.replace(/^sha256=/i, '').toLowerCase();
  return safeEqualHex(computeWebhookSignature(req.rawBody, secret).toLowerCase(), legacy);
}

/**
 * Starts an ephemeral local HTTP webhook sink bound to `127.0.0.1:0` (R4).
 * Supports status toggling (e.g., 500 -> 200) for Outbox retry testing.
 */
export async function startWebhookSink(initialStatus = 200): Promise<WebhookSink> {
  let responseStatus = initialStatus;
  let responseBody = JSON.stringify({ received: true });
  const requests: CapturedWebhookRequest[] = [];
  const waiters: Array<{ count: number; resolve: (reqs: CapturedWebhookRequest[]) => void }> = [];

  const notifyWaiters = (): void => {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (requests.length >= waiter.count) {
        waiters.splice(i, 1);
        waiter.resolve([...requests]);
      }
    }
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let jsonBody: unknown = null;
      try {
        jsonBody = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        jsonBody = null;
      }

      const sigHeader =
        typeof req.headers['x-cm-signature'] === 'string'
          ? req.headers['x-cm-signature']
          : typeof req.headers['x-clothmarket-signature'] === 'string'
            ? req.headers['x-clothmarket-signature']
            : undefined;

      requests.push({
        method: req.method ?? 'POST',
        url: req.url ?? '/',
        headers: { ...req.headers },
        rawBody,
        jsonBody,
        receivedAt: new Date().toISOString(),
        signatureHeader: sigHeader
      });

      res.statusCode = responseStatus;
      res.setHeader('Content-Type', 'application/json');
      res.end(responseBody);
      notifyWaiters();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind webhook sink on 127.0.0.1:0');
  }

  const port = addr.port;
  const url = `http://127.0.0.1:${port}/webhook`;

  return {
    port,
    url,
    setResponse: (statusCode: number, body?: string) => {
      responseStatus = statusCode;
      responseBody = body ?? JSON.stringify({ status: statusCode });
    },
    getRequests: () => [...requests],
    clear: () => {
      requests.length = 0;
    },
    waitForRequests: (count: number, timeoutMs = 10000) => {
      if (requests.length >= count) {
        return Promise.resolve([...requests]);
      }
      return new Promise<CapturedWebhookRequest[]>((resolve, reject) => {
        const waiter = {
          count,
          resolve: (reqs: CapturedWebhookRequest[]) => {
            clearTimeout(timer);
            resolve(reqs);
          }
        };
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(waiter);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(
            new Error(
              `Timed out waiting for ${count} webhook request(s); received ${requests.length} within ${timeoutMs}ms`
            )
          );
        }, timeoutMs);
        timer.unref();
        waiters.push(waiter);
      });
    },
    verifySignature: verifyWebhookSignature,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      })
  };
}
