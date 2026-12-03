# ClothHub Offline Sync API Contract — v1.0

**Canonical contract:** `openapi_offline_sync_v1.json` (OpenAPI 3.1.0). This Markdown document is explanatory only; it must not define divergent routes or field names.

## Endpoints

- `POST /api/v1/sync/batches` — submit a signed, ordered device command batch.
- `GET /api/v1/sync/batches/{batch_id}` — retrieve the durable server acknowledgement.
- `GET /api/v1/sync/changes?device_id=...&cursor=...&limit=...` — pull authoritative changes using an opaque cursor.
- `POST /api/v1/sync/acknowledgements` — acknowledge that a device durably applied a pull cursor.

All routes require Sanctum bearer authentication and `X-Tenant-ID`; Laravel verifies membership, device enrollment, device status, tenant, branch and permissions. A tenant header is not authorization.

## Envelope and replay rules

Each batch has a UUID, tenant/device UUIDs, protocol version, first/last device sequence, creation time, contiguous ordered commands and Ed25519 signature. Every command has an immutable command UUID, monotonically increasing per-device `sequence_no`, payload version, idempotency key, payload and SHA-256 payload hash. `quota_lease_ids` identify leases consumed by a sale command.

Canonicalization is RFC 8785 JSON Canonicalization Scheme (JCS). Hash each command's canonical payload bytes. Sign the canonical batch envelope with its `signature` member omitted. The enrolled device public key is selected by `key_id`; the server verifies signature, device status, tenant and branch binding before processing commands. Never trust client time as an ordering authority.

The server enforces contiguous command sequences and a unique `(tenant_id, device_id, sequence_no)` and `(tenant_id, device_id, idempotency_key)`. An identical replay returns the original stored result as `duplicate`; same idempotency key with different hash is rejected as a security conflict. Sequence gap, stale/expired/revoked quota, insufficient quota, stale critical snapshot or non-deterministic outcome is recorded as `conflict` or `review_required`, not silently accepted.

Command result statuses are `accepted`, `duplicate`, `rejected`, `conflict`, and `review_required`. A batch is `accepted`, `partially_accepted`, `rejected`, or `review_required`. Only accepted commands create server-side business records and stock movements, in one Laravel transaction per command. A provisional offline sale is not a final server settlement.

## Quantity and money representation

Cloud canonical quantities use `NUMERIC(18,4)`. Local SQLite and desktop PostgreSQL store `quantity_scaled` as signed 64-bit integer where `quantity_scaled = quantity × 10,000`; API quantities are decimal strings with up to four fractional digits. Currency amounts use integer minor units in local clients; cloud money uses the exact decimal scales defined by the finance specification. No floating-point arithmetic is allowed.

## Compatibility

Clients persist `local_schema_version` and `protocol_version`. Server advertises supported versions in authenticated device bootstrap. Unknown major protocol versions are rejected before command processing. Older payload versions require an explicit server adapter; do not reinterpret payload fields in place.


## Quantity and UOM

See `06_ADVERSARIAL_REVIEW/QUANTITY_AND_UOM_CONTRACT_v1.md`. API payload quantities are normalized decimal strings with at most four fractional digits; local clients store `quantity_scaled = quantity * 10000` as signed 64-bit integers. Do not serialize quantities as floating-point JSON numbers.
