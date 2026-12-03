# ClothHub performance and capacity acceptance profile v1

**Status:** measurable engineering targets; no benchmark has been run and no capacity is claimed.

## Approved planning load

- 1,000 retailers in Year 1; 10,000 in Year 3.
- Average 3 branches per retailer; maximum 100 branches per tenant.
- Up to 100,000 variants per tenant.
- 10,000 concurrent shoppers; 5,000 concurrent staff/POS users.
- Peak 100 business transaction writes/second.

## Proposed service objectives (to baseline and ratify during deployment sizing)

| Workload | p95 | p99 | Error budget during steady-state load |
|---|---:|---:|---:|
| Public catalogue/search read (excluding media CDN) | 300 ms | 800 ms | <0.1% |
| Authenticated merchant read | 250 ms | 750 ms | <0.1% |
| Business write / POS commit API | 500 ms | 1,500 ms | <0.1%; no duplicate commit |
| Offline sync batch (up to 100 commands) | 2 s | 5 s | <0.1%; deterministic per-command outcomes |
| Health/liveness | 50 ms | 150 ms | <0.01% |
| Outbox queue age | 5 s | 30 s | No unbounded backlog |
| DB pool acquisition wait | 100 ms | 300 ms | <0.1% request timeouts |

These are proposed product SLOs, not observed results. Media upload/download and third-party providers are measured separately.

## Required scenarios

1. Step load: 25%, 50%, 75%, 100% and 125% of target concurrency; hold each step at least 10 minutes.
2. Peak: 10,000 shopper sessions + 5,000 staff/POS sessions, with 100 transaction writes/sec for 30 minutes once the actual marketplace/POS APIs exist.
3. Soak: 50% target for at least 2 hours; inspect memory, DB connections, queue growth, cache churn and lock waits.
4. Hot SKU: concentrated concurrent sales of a small set of variants; prove no negative stock or quota over-consumption.
5. Offline reconnect: replay at least 500k durable commands using controlled batch sizes and sequence gaps/retries.
6. Failure injection: queue worker restart, DB connection interruption, slow query, cache loss and provider timeouts.

## Mandatory measurements

Record p50/p95/p99, throughput, HTTP 4xx/5xx, DB CPU/memory/storage, connection pool active/waiting, lock wait/deadlocks, queue age/retries, sync lag, stock contention, cache hit rate, search latency, object-storage egress and recovery time. Retain test data, k6 summary JSON, test commit SHA and infrastructure configuration.

## Current scaffold limitation

Only health/readiness/meta and the tenant-scoped product list/create/show endpoints exist. `tests/load/k6_foundation.js` exercises those endpoints for baseline and provides parameterization. It cannot simulate missing storefront, inventory, POS or sync endpoints. The approved peak profile must be rerun after those endpoints are implemented; no benchmark result is implied by the script's existence.
