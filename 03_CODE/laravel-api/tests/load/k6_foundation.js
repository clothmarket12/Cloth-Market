import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const apiErrors = new Rate('clothhub_api_errors');
const readLatency = new Trend('clothhub_product_read_ms');
const writeLatency = new Trend('clothhub_product_create_ms');
const base = __ENV.BASE_URL || 'http://127.0.0.1:8000';
const tenant = __ENV.TENANT_ID;
const token = __ENV.API_TOKEN;
const canWrite = __ENV.ENABLE_WRITES === 'true';

export const options = {
  scenarios: {
    product_reads: {
      executor: 'ramping-vus',
      startVUs: 1,
      stages: [
        { duration: '2m', target: Number(__ENV.READ_VUS || 25) },
        { duration: '5m', target: Number(__ENV.READ_VUS || 25) },
        { duration: '2m', target: 0 },
      ],
      exec: 'readProducts',
    },
    ...(canWrite ? {
      product_writes: {
        executor: 'constant-arrival-rate',
        rate: Number(__ENV.WRITE_RATE || 5),
        timeUnit: '1s',
        duration: __ENV.WRITE_DURATION || '5m',
        preAllocatedVUs: Number(__ENV.WRITE_VUS || 10),
        maxVUs: Number(__ENV.WRITE_MAX_VUS || 100),
        exec: 'createProduct',
      },
    } : {}),
  },
  thresholds: {
    http_req_failed: ['rate<0.001'],
    clothhub_api_errors: ['rate<0.001'],
    clothhub_product_read_ms: ['p(95)<250', 'p(99)<750'],
    ...(canWrite ? { clothhub_product_create_ms: ['p(95)<500', 'p(99)<1500'] } : {}),
  },
};

function requestHeaders() {
  if (!tenant || !token) throw new Error('TENANT_ID and API_TOKEN are required for protected API tests.');
  return { 'Authorization': `Bearer ${token}`, 'X-Tenant-ID': tenant, 'Accept': 'application/json' };
}

export function readProducts() {
  const response = http.get(`${base}/api/v1/products`, { headers: requestHeaders(), tags: { route: 'products.index' } });
  readLatency.add(response.timings.duration);
  const ok = check(response, { 'product read returns 200': (r) => r.status === 200 });
  apiErrors.add(!ok);
  sleep(0.2);
}

export function createProduct() {
  const code = `K6-${__VU}-${__ITER}-${Date.now()}`;
  const response = http.post(`${base}/api/v1/products`, JSON.stringify({ style_code: code, name: `Load test ${code}` }), {
    headers: { ...requestHeaders(), 'Content-Type': 'application/json' },
    tags: { route: 'products.store' },
  });
  writeLatency.add(response.timings.duration);
  const ok = check(response, { 'product creation returns 201': (r) => r.status === 201 });
  apiErrors.add(!ok);
}
