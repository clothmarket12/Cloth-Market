# ClothMarket — Deployment Runbook

Scope: deploy **what exists in this repository today**. Kubernetes/Terraform,
Redis, managed HA Postgres, and blue-green deploys are planned but not
provisioned (see `docs/Architecture.md` status notes).

## 1. Topology

- One Node.js process serves the API (`apps/api`, port 3000).
- PostgreSQL 16 database, all data (sessions, rate limits, outbox, idempotency)
  persisted in it.
- Web apps are static builds served by any static host; the storefront is a
  Next.js app that can run `next start` or be statically hosted via `next build`
  + Node server.
- `docker-compose.yml` currently provisions a **development** Postgres only.

## 2. Environment variables

All runtime variables are documented in the two env templates —
`.env.example` (development defaults; boots out of the box after
`cp .env.example .env`) and `.env.production.example` (production defaults and
fail-closed boot warnings). The key sets are identical and
`pnpm --filter @clothmarket/api check:env` fails CI on any drift between the
templates and what the code actually reads. Critical ones:

| Var | Notes |
| --- | --- |
| `NODE_ENV` | `production` rejects weak JWT secrets, disables dev auth, and makes `migrate.ts` suspend the demo tenant |
| `JWT_SECRET` | ≥32 random chars; startup rejects placeholders (`change-me-*`, `dev-secret-*`, `REPLACE_WITH*` incl. the shipped `.env.example` value) and low-entropy secrets (<8 distinct chars) in production |
| `JWT_ADMIN_EXPIRES_IN` | Platform-admin access-token TTL; falls back to `JWT_EXPIRES_IN` when unset; production boot rejects garbage values or an admin TTL longer than the regular TTL |
| `PLATFORM_ADMIN_PHONES` | Comma-separated phone numbers that may hold platform-admin accounts (DB-001); provision with `pnpm --filter @clothmarket/api admin:provision` |
| `DATABASE_URL` | App role (least privilege; RLS fail-closed) |
| `DB_POOL_MAX` | pg pool size per API instance (default `20`); size as `max_connections / (API instances + 1)`, min 5; non-positive-integer values fail boot |
| `DB_POOL_IDLE_TIMEOUT_MS` / `DB_POOL_CONNECT_TIMEOUT_MS` | Idle connection recycle / connection timeout (defaults `30000` / `10000`) |
| `DB_STATEMENT_TIMEOUT_MS` | Per-statement cap (default `30000`); a runaway query is aborted instead of holding a pool connection forever. Deployments running large scheduled passes or heavy full-range reports (e.g. 366-day exports) may need a higher value |
| `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | Aborts sessions idle inside an open transaction (default `60000`) |
| `PG_SUPER_URL` | Only for `migrate:super`; never used by the runtime |
| `MIGRATE_LOCK_TIMEOUT` | Per-file lock timeout in ms (default `3000`; `0` disables) — migrations fail fast instead of queueing behind long writes |
| `MIGRATE_LOCK_RETRIES` | Lock-timeout retries with exponential backoff (default `5`, max `60`) |
| `CORS_ORIGINS` | Exact allowlist of browser origins |
| `TRUST_PROXY` | REQUIRED in production (PERF-002): `true` behind a TLS-terminating proxy (X-Forwarded-For trusted); `false` only for direct exposure — boot refuses while unset |
| `S3_*` | Production requires full S3 config for media uploads |
| `LOCAL_MEDIA_UPLOAD_ENABLED` | Local-disk upload (`POST /catalog/media/upload`) is rejected with 503 outside development/test unless set to `true` |
| `SMS_GATEWAY_URL` (aliases `SMS_API_URL`/`SMS_WEBHOOK_URL`), `SMS_API_KEY`, `SMS_REQUIRED` | REQUIRED in production — the API refuses to boot without a gateway URL (SEC-011); `SMS_REQUIRED=false` is the explicit PIN-only opt-out |
| `COURIER_GATEWAY_URL` | Platform-wide courier booking gateway default. Per-tenant `courier_providers` rows (`GET/POST/PATCH /shipping/couriers`) override it with `base_url`; tenant URLs pass the same SSRF guard as webhooks (DNS-resolved). A failed booking still ships with manual tracking but is surfaced as `courierBooking.warning` in the fulfill response and persisted as `booking_warning` on the shipment. A DISABLED provider row skips the gateway attempt entirely with no warning — manual-only shipping, an intentional behavior change versus the old env-var-always behavior |
| `DEV_AUTH_ENABLED` | Must be `false` (default) in production; an `admin-*` dev identity also requires `DEV_ADMIN_TOKEN` |
| `HOST` | Bind address (default `127.0.0.1`; auto `0.0.0.0` when `ALLOW_TUNNEL_HOSTS` is set; set explicitly for reverse-proxy/container deploys) |
| `ALLOW_TUNNEL_HOSTS` | Explicit quick-tunnel hostnames for demos; never a wildcard |
| `DUNNING_SCHEDULER_ENABLED` | `true` runs the overdue-subscription pass on boot and on the interval below; each pass is audit-logged (actor `system`); failures log to stderr. Safe under multi-instance — transitions are idempotent |
| `DUNNING_SCHEDULER_INTERVAL_HOURS` | Hours between scheduled dunning passes (default `24`, max `168`; invalid values warn and fall back to `24`) |
| `NOTIFICATIONS_RETENTION_ENABLED` | `true` runs the notification retention pass on boot and on the interval below (`prune_notifications()`: read notifications ≥ 90 days and any notification ≥ 365 days are deleted); each pass is audit-logged (actor `system`, action `notifications.retention_run`); failures log to stderr. Safe under multi-instance — deletes are idempotent |
| `NOTIFICATIONS_RETENTION_INTERVAL_HOURS` | Hours between notification retention passes (default `24`, max `168`; invalid values warn and fall back to `24`) |
| `RETENTION_SCHEDULER_ENABLED` | `true` runs the retention pass on boot and on the interval below (outbox done 7d / failed 90d, read notifications 12m, audit_log 2y); each pass is audit-logged (actor `system`); failures log to stderr. Safe under multi-instance — deletes are idempotent |
| `RETENTION_SCHEDULER_INTERVAL_HOURS` | Hours between retention passes (default `24`, max `168`; invalid values warn and fall back to `24`) |
| `REPORT_MAX_EXPORT_ROWS` | Row cap for CSV/PDF report exports and the COD CSV export (default `20000`); exceeding returns 400 `REPORT_TOO_LARGE` |

`NEXT_PUBLIC_*` / `VITE_*` are documented in both templates but are
**build-time** inputs, not runtime configuration — see §3.

## 3. Build

Runtime contract (SYS-DEP-004): **Node 24 LTS and pnpm 11.7.0**. The root
`packageManager` field pins `pnpm@11.7.0`, every workspace package declares
`engines.node >= 22.18.0`, and `.nvmrc` pins `24` — the same versions CI uses.
Activate the pinned package manager with `corepack enable` (or
`corepack prepare pnpm@11.7.0 --activate`). `scripts/deploy-release.sh`
refuses to run on an older Node/pnpm, so the deploy host and CI share one
contract.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm -r build                 # API (nest build), web apps (tsc + vite/next)
```

Client-facing URLs are **build-time** inputs (SYS-SF-001 / SYS-DEP-001):
Next.js and Vite inline `NEXT_PUBLIC_*` / `VITE_*` values into the client
bundles during `pnpm -r build`. Setting them at `next start` or `vite preview`
does **not** change browser code. Build with the real origins:

```bash
NEXT_PUBLIC_API_BASE=https://api.example.com/api/v1 \
NEXT_PUBLIC_SITE_URL=https://shop.example.com \
NEXT_PUBLIC_S3_ENDPOINT=cdn.example.com \
VITE_API_URL=https://api.example.com/api/v1 \
VITE_DASHBOARD_URL=https://admin.example.com \
  pnpm -r build
```

For a same-origin reverse proxy, build the apps with relative bases
(`NEXT_PUBLIC_API_BASE=/api/v1`, `VITE_API_URL=/api/v1`) and proxy `/api/v1`
to the API — then no absolute origin is baked in and `CORS_ORIGINS` need not
list the web origins. The release workflow reads the five variables above from
**repository variables** of the same names; a production tag build fails the
release gate (SYS-DEP-001) when a bundle given a production API origin still
contains the `http://localhost:3000/api/v1` fallback.

## 4. Database migration

```bash
cd apps/api
NODE_ENV=production pnpm migrate:super   # applies all pending migrations (see the schema_migrations ledger), checksum-verified
```

- Migrations are immutable once applied (checksum ledger,
  `schema_migrations`). Never edit an applied migration; add a new one.
  **One-time reconcile for environments that applied the old 023** (which
  seeded a platform admin): the next `migrate:super` run fails with a
  checksum-drift error — run `pnpm migrate:super -- --reconcile-checksums`
  once. Before that reconciled run, provision a replacement platform admin
  on a different phone:
  `PLATFORM_ADMIN_PHONES='+923001234567' pnpm --filter @clothmarket/api admin:provision`.
  036 then demotes the legacy seed (only when it has no TOTP) and enforces
  TOTP for every platform admin.
- `002_dev_setup.sql` is never applied by the runner. Demo seed (`003`) IS
  applied (later migrations reference its IDs), but with
  `NODE_ENV=production` the runner suspends the demo tenant so it is not
  live-exposed.
- **Rollback:** there is no down-migration. Restore the database from backup,
  or apply a compensating migration.
- **060/061 ordering (PERF-009 expand/contract):** `060_marketplace_search_keyset.sql`
  adds the keyset+max_price overload; `061_marketplace_search_drop_legacy.sql`
  drops the legacy 2/3/4-arg overloads. The runner applies ALL pending super
  files in one `migrate:super` pass, so do NOT run 061 in the same release as
  the API deploy that ships the 060 controller — pre-upgrade API instances
  fall back to the legacy 4-arg overload on 42883 and would 500 once it is
  gone. Sequence: deploy 060 + API → drain old instances → run 061 (and only
  then remove the controller's 42883 fallback).

## 5. Start services

```bash
# API
cd apps/api && NODE_ENV=production node dist/main.js

# Storefront (SSR requires a Node runtime — not a pure static host).
# NEXT_PUBLIC_API_BASE was BAKED INTO the client bundle by `next build` (§3);
# setting it here at start time does NOT reach browser code. The server-side
# render also reads it, so the baked value must be reachable from the server
# as well as from browsers.
cd apps/web-storefront && pnpm start

# Dashboard / Admin are STATIC builds: VITE_API_URL (and VITE_DASHBOARD_URL for
# web-admin's "Open Shop Dashboard" deep link) were baked in at build time
# (§3 / the release workflow). Serve dist/ as-is:
#   nginx -> <release>/app/dashboard/dist and <release>/app/admin/dist
```

### Clickjacking headers for the static consoles (SYS2-ADM-005)

The dashboard and admin consoles hold long-lived (30-day) refresh JWTs in
localStorage, so they must never be frameable. Vite's **dev and preview**
servers set `Content-Security-Policy: …; frame-ancestors 'none'` and
`X-Frame-Options: DENY`, but the production artifacts are plain `dist/`
directories and the shipped `<meta>` CSP cannot express `frame-ancestors`.
The static host therefore MUST add the headers itself:

```nginx
# dashboard: <release>/app/dashboard/dist, admin: <release>/app/admin/dist
location / {
  add_header Content-Security-Policy "frame-ancestors 'none'" always;
  add_header X-Frame-Options "DENY" always;
  try_files $uri /index.html;
}
```

Both bundles also ship a `dist/_headers` file (copied from `public/_headers`)
with the same two headers for Netlify/Cloudflare-Pages-style static hosts;
use the equivalent project config for Vercel or any other host. A policy that
contains only `frame-ancestors` is enforced separately from the `<meta>` CSP,
so it narrows framing without loosening script/style rules. Verify after each
deploy:

```bash
curl -sI https://<admin-host>/ | grep -i -E 'content-security-policy|x-frame-options'
```

Storefront release payload (AUD-C3-005): the release tarball ships `.next`,
`package.json`, `next.config.ts` AND `lib/`. `next.config.ts` imports
`./lib/image-host` and `./lib/security-headers`, and `next start` runs Next's
own `loadConfig` at boot — without `lib/` the released storefront throws
`Cannot find module ./lib/image-host` and never starts. Because the storefront
is a long-lived Node process, deploying a release must also restart its unit
(`deploy-release.sh` does this when `STOREFRONT_SERVICE_NAME` is set, e.g.
`clothmarket-storefront`), otherwise the old build keeps serving. Static
assets are served by Next itself out of `.next/static`; the app has no
`public/` directory (the favicon lives in `app/`).

Shop pages (`/s/[slug]`) are server-rendered with ISR (revalidate 60s): the server fetches shop + catalog from `NEXT_PUBLIC_API_BASE` at render time. If
that URL is unreachable from the server, pages still render the app shell and
fall back to client-side fetching, but that render carries a robots noindex
(cms-005) so outages do not mint indexable soft-empty shop pages. Server
fetches have a 5s AbortSignal timeout so a hung API cannot stall TTFB;
revalidation failures keep serving the last good cached page.

Health check: `GET /api/v1/health` → `{status:"ok", db:"ok", outbox_stuck:0}`.

## 6. Operational notes

### Cart pruning (SYS-MOB-005)

Stale POS carts are expired by the pruner (open/held rows age into 'expired'
via migration 063, then the retention scheduler's `pos_prune_terminal_carts`
deletes terminal rows). `CART_PRUNE_ENABLED=true` is the DEFAULT in
`.env.production.example` — the pruner runs in production out of the box. Set
`CART_PRUNE_ENABLED=false` only to deliberately disable retention (carts then
accumulate unbounded).


- Graceful shutdown is enabled (`enableShutdownHooks`); the outbox worker
  drains in-flight batches on SIGTERM.
- The outbox worker runs in-process; keep it enabled unless a dedicated worker
  is deployed (then disable via env and run the same app with a worker flag).
- `health` reports `degraded` (503) when the DB is down or outbox events are
  stuck — wire this to your load balancer.
- Rate limiting is fixed-window per identity (verified JWT sub) or client IP, persisted in PostgreSQL; production boot refuses while TRUST_PROXY is unset. Checkout uses RATE_LIMIT_CHECKOUT_MAX (60/min) instead of the strict OTP/auth tier.

### Account recovery: lost or desynced authenticator (AUD-C3-007)

Since C2-005, every 2FA enrollment/promotion path requires proof of the
*current* factor, and there is intentionally no unauthenticated reset endpoint.
A user (including a platform admin, whose TOTP is mandatory) who loses their
authenticator is recovered **out of band** by an operator with superuser DB
access:

```bash
# PG_SUPER_URL must be explicitly set (no DATABASE_URL fallback); --confirm
# acknowledges the destructive reset. The account need not be a platform admin.
PG_SUPER_URL='postgres://super@db:5432/clothmarket' \
  pnpm --filter @clothmarket/api admin:reset-totp --reset-totp +923001234567 --confirm
```

This runs in a single transaction that clears `totp_secret`,
`pending_totp_secret` and `totp_last_step`, revokes every live
`refresh_sessions` row for the account, and writes an `audit_log` row
(action `auth.2fa.reset`, `resource = user/<uuid>`; pass
`--operator <name>` to record who ran it, otherwise the actor label is
`admin-tool`). It then prints a fresh ONE-TIME `pending_totp_secret` (and its
otpauth URL). Because sessions are revoked, the account holder — and any
session holder, including an attacker holding a stolen refresh token — must
sign in from scratch; the reset therefore completes recovery for both the
"lost authenticator" and "account compromised" cases (AUD-C4-009/010).

Relay the pending secret to the user through a verified channel: at their
next login they enter the current code from the newly-provisioned
authenticator, which confirms (activates) it via `confirmTotpSecret`. Never
send the pending secret over the same channel that the 2FA protects;
bundle/relay it in person or through the verified support call. For platform
admins the 036 CHECK is satisfied because the reset writes a new
`pending_totp_secret` in the same statement; the legacy provisioning path
(`admin:provision`) still refuses to rotate an ENROLLED account, which is
exactly why this reset mode exists.

**No restart is needed — the database row is authoritative.** The API keeps a
small in-process TOTP cache, but since AUD-C4-007 it is consulted ONLY when the
users query returns no row at all. The reset leaves the row present with NULL
`totp_secret`/`pending_totp_secret`, so every replica (including one that
served the original enrollment and still holds the discarded secret in
memory) treats the account as un-enrolled and stops demanding the old factor
immediately. If a replica keeps demanding the removed factor after a reset it
is running pre-AUD-C4-007 code and must be upgraded.

## 7. Release gates (CI)

Workflows run on push/PR (security also weekly):

1. `build` (.github/workflows/ci.yml) — pnpm install, lint, test, build across
   the monorepo (tests/e2e included in the workspace since 6.28)
2. `e2e` (ci.yml) — migrations → API boot → API e2e (dev-auth), challenger,
   financial, prod-auth (suite counts single-sourced in `TEST_READY.md`)
3. `browser-e2e` (ci.yml) — Playwright chromium + harness checks + tier specs
4. `mobile` (ci.yml) — Flutter analyze + test
5. `sca` (.github/workflows/security.yml) — `pnpm audit --audit-level=high` is a
   hard gate; license inventory is informational
6. `secret-scan` (security.yml) — gitleaks over full history
7. `analyze` (.github/workflows/codeql.yml) — CodeQL javascript-typescript
   (SARIF upload)
8. `actionlint` / `zizmor` (.github/workflows/workflow-lint.yml) — workflow
   static analysis; warnings fail
9. `drill` (.github/workflows/restore-drill.yml, weekly + manual) — migrations
   → pg_dump → pg_restore into a scratch DB → row-count parity → API health
10. `mutation-sample` (.github/workflows/mutation.yml, push/PR) — a scoped
    Stryker mutation range over the discount-threshold function, so the
    mutation tooling and its command-runner config are exercised on every
    change (SYS2-TST-008); the full money-module pass stays weekly/on demand
    (`mutation` job).

A failed health wait, test suite, browser tier, audit finding, secret finding,
CodeQL upload, workflow lint, or restore drill fails the pipeline.

CI also runs on `v*` tag pushes (SYS-TST-001 / SYS2-TST-002): `ci.yml`,
`security.yml`, `workflow-lint.yml` and `codeql.yml` all trigger for the tagged
commit. Tag runs never read or write the shared pnpm dependency cache (the
setup-node cache is expression-disabled on non-branch refs), so a tag cannot
poison what branch runs consume.

Release publication is ORDERED after that battery (SYS2-TST-001 /
SYS2-DEP-001). Before packaging, `release.yml` polls the latest run of each of
those four workflows for the tag SHA and aborts unless all concluded
`success`; the publish step also stays behind the localhost bundle gate. An
ungated publish is therefore impossible without an explicit, documented
action: setting the repository variable `RELEASE_SKIP_CI_GATE=true` warns and
records the bypass in the run summary. Treat it as break-glass recovery only
(never for a red gate) and unset it immediately afterwards.

The `build` job verifies the repository-root `SHA256SUMS.txt` integrity
manifest over `.github/agents`, `.github/skills` and the repository metadata
files (SYS-DEP-005). After editing any covered file, regenerate and re-verify
it with `bash scripts/update-sha256sums.sh`; an un-regenerated edit fails CI.

All `uses:` refs are pinned to commit SHAs with a trailing `# vX.Y.Z` comment;
Dependabot proposes updates (`.github/dependabot.yml`). Keep the comment on
every pin or Dependabot cannot resolve the human-readable version.

## 8. Backups & secrets

### Rate limiting: single-instance assumption (SYS3-API-002)

The standard rate-limit tier is a per-process token bucket reconciled to the
shared store every RATE_LIMIT_SYNC_MS (10s default). Run **one API instance**
(or accept an (instances x max) overshoot inside each sync window) until the
tier is moved to the shared Postgres counter path. The API logs
RATE_LIMIT_SINGLE_INSTANCE_ASSUMPTION at boot in production as a reminder.

### Security hardening residuals (SYS3-SEC-004)

The OTP abuse controls ship with a hard per-phone daily send budget
(OTP_DAILY_SEND_LIMIT, 429 OTP_DAILY_LIMIT with a structured
OTP_DAILY_LIMIT_EXHAUSTED alert) layered on the per-phone window limit and the
per-IP strict tier. **Residual risk (owner decision, recorded here):** CAPTCHA
or proof-of-work on the public OTP endpoint and a per-IP/ASN throttle for
distributed senders are NOT implemented — an attacker rotating source IPs
against one victim phone is bounded by the daily cap, not prevented. Enable a
bot-management layer (Cloudflare Turnstile etc.) at the edge before opening
SMS to untrusted traffic at scale.


### Backups (6.27)

- Take a dump before every deploy:
  `bash scripts/pg-backup.sh` → `backups/clothmarket_<UTC>.dump`
  (custom format, compressed, verified with `pg_restore --list`).
  It uses `PG_BACKUP_URL`, else `PG_SUPER_URL`, else `DATABASE_URL`: the app
  role is least-privilege and cannot read `audit_pending`, so production should
  set a dedicated `PG_BACKUP_URL` (read-only backup role).
- Retention: the last 7 daily + 4 weekly dumps are kept automatically.
- Offsite copy is an opt-in hook: set `S3_BACKUP_BUCKET` (uses `aws s3 cp` or
  `rclone` when installed).
- Restore/verify: `bash scripts/pg-restore.sh --dump <file>` creates a scratch
  database, restores it, and asserts table-list + per-table row-count parity
  against the source. **Switchover is manual** — the script never changes the
  live database. The weekly `restore-drill` workflow (above) runs the same
  roundtrip against a fresh Postgres and boots the API on the restored DB.
- Targets: RPO ≤ 15 min, RTO ≤ 4 h. The CI drill validates the restore path,
  not production RPO/RTO.
- **DEFERRED — needs infra access:** provider-managed backups, PITR/WAL
  archiving (`archive_mode=on`, `archive_command` to an offsite bucket), backup
  monitoring/alerting, and a quarterly human restore drill on staging. These
  require a provisioned production database, which does not exist in-repo.

### Secrets (6.29)

- Keep secrets out of the repo: `.env` is gitignored; `JWT_SECRET`,
  `PG_SUPER_URL`, `S3_SECRET_KEY`, `SMS_API_KEY` are never logged (the app
  redacts connection strings in logs).
- Each developer uses their own local DB password:
  `bash scripts/init-local-db.sh` (compose reads `POSTGRES_PASSWORD` from
  `.env`; Postgres binds `127.0.0.1` only). The old public `clothmarket_dev`
  password is treated as leaked.
- Install the committed pre-commit secret scan once per clone:
  `bash scripts/install-git-hooks.sh` (zero dependencies; `.githooks/`).
  gitleaks in CI is the full-history backstop.
- Rotation procedures and the leak-response checklist:
  `docs/Credential-Rotation.md`.
- Dependencies: Dependabot covers the pnpm workspace and GitHub Actions
  weekly. Flutter (`apps/mobile`) is not supported by Dependabot — run
  `cd apps/mobile && flutter pub outdated` monthly and update `pubspec.lock`.
- **One-time repo-admin checklist** (no YAML can toggle these): enable
  Dependabot security updates; enable secret scanning + push protection;
  enable code scanning (AUD-C4-004 — `Settings > Code security > Code
  scanning`; this is a PRIVATE repo, so GitHub Advanced Security must be
  enabled first; it cannot be enabled from workflow YAML and until it is, the
  CodeQL workflow fails with "Code scanning is not enabled for this
  repository" and no SARIF reaches the dashboard — after enabling, re-run the
  CodeQL workflow once to confirm the gate goes green); protect `master`
  (require `build`, `e2e`, `browser-e2e`, `mobile`, `sca`, `secret-scan`,
  CodeQL, workflow-lint); create the `production` Environment with required
  reviewers and a wait timer; add `DEPLOY_HOST` only when a host exists.

## 9. Release, deploy & rollback (6.26)

Release artifacts are reproducible and attached to a GitHub Release:

1. Tag: `git tag v1.2.3 && git push origin v1.2.3`.
2. `.github/workflows/release.yml` installs from the frozen lockfile, builds,
   waits for the tag's CI battery to be green (SYS2-TST-001 gate above), then
   packages per-app tarballs (API incl. migrations, storefront `.next`, admin/
   dashboard `dist`), generates an SPDX SBOM with pinned syft, writes
   `SHA256SUMS.txt`, uploads artifacts, and creates the Release.
   When the mobile job produced one, the signed `app-release.apk` is
   downloaded from the tag's CI run and attached as
   `clothmarket-mobile-<tag>.apk`, covered by `SHA256SUMS.txt` (SYS2-DEP-002).
   A manual `workflow_dispatch` run builds artifacts without publishing or
   gating on CI (it is the dry-run path; see the first-tag checklist below).

   **Production repository variables** (Settings > Secrets and variables >
   Actions > Variables; set them BEFORE the first production tag):
   `NEXT_PUBLIC_API_BASE`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_S3_ENDPOINT`,
   `VITE_API_URL`, `VITE_DASHBOARD_URL`.
   They are consumed by the release build only: Next/Vite inline them into the
   client bundles, so they cannot be supplied later on the deploy host. When
   unset, the build falls back to localhost dev values (a `workflow_dispatch`
   smoke build) and the release gate requires the fallback to be absent only
   when a production origin was supplied.
3. Deploy (on the target host, from a repo checkout on the tag):
   `bash scripts/deploy-release.sh v1.2.3` — downloads the Release, verifies
   checksums, enforces the Node/pnpm version contract (Node >= 22.18.0, pnpm
   >= 11.7.0), **provisions runtime dependencies**, takes a backup, runs
   `migrate:super`, swaps the `current` symlink, restarts the API unit,
   restarts the storefront unit when `STOREFRONT_SERVICE_NAME` is set
   (AUD-C3-005 — the Next.js SSR process must be restarted to pick up a new
   `.next/` build; the tarball also ships `lib/` so `next.config.ts` resolves
   at boot), and requires `GET /api/v1/health`.
   Provisioning (AUD-C2-003 / SYS-DEP-002) is **release-private**: the script
   materializes the tagged tree (`git archive <tag>`) into
   `releases/<tag>/deps`, installs with `pnpm install --frozen-lockfile
   --store-dir releases/<tag>/.pnpm-store`, and links each app's
   `node_modules` inside the same release. The shared checkout is never
   modified, so the running release and every older release keep their own
   dependency set (the old shared-checkout symlink made rollback run old code
   against newer dependencies). It runs BEFORE the backup/migrate steps and
   with `NODE_ENV` explicitly unset (AUD-C4-005), because `migrate:super` runs
   via ts-node (a devDependency) and deploy hosts commonly export
   `NODE_ENV=production`, which would make pnpm skip devDependencies.
   Migrations run from `releases/<tag>/deps/apps/api`.
   The dashboard/admin payloads are static builds: serve them with any static
   server (nginx, or `pnpm exec serve`) pointed at
   `releases/<tag>/app/{dashboard,admin}/dist`. Whatever the server, it must
   send the framing-deny headers from §5 (SYS2-ADM-005) — `pnpm exec serve`
   does NOT, so only use it behind a reverse proxy that adds them.
   `deploy.yml` wires the same script behind the `production` Environment
   (approval required); without `DEPLOY_HOST` it is a documented no-op.
4. Rollback: `bash scripts/rollback-release.sh <previous-tag>` (code only), or
   add `--with-db-restore --backup <dump>` with `CONFIRM_ROLLBACK=yes` to
   restore into a scratch database and switch over manually. Migrations are
   forward-only — prefer the DB-restore path if a migration was applied. The
   rollback re-provisions the target release's dependencies from its own
   `deps/pnpm-lock.yaml` if they are missing or dangling (SYS-DEP-002), so it
   never boots old code against another tag's dependency tree. Set
   `STOREFRONT_SERVICE_NAME` on the host so the rollback restarts the
   storefront unit too (AUD-C4-006) — otherwise the SSR process keeps serving
   the newer build against the rolled-back API.
5. **DEFERRED — needs infra access:** container image + registry, image
   signing, SSH transport for `DEPLOY_HOST`, provider-specific restart
   automation, and the Environment/branch-protection configuration (admin
   checklist in §8). Do not fake these; the runbook is the source of truth.

### First tag: dry run and smoke checklist (SYS2-DEP-003)

No tag existed when the release path was built, so every tag-only branch (the
`cache: ''` expression on `ref_type=tag`, the release gate, the localhost
bundle gate, the reproducible tarballs, syft SBOM, `SHA256SUMS.txt`, the
publish path, the mobile artifact) had never executed. Exercise it once before
the first real production tag:

1. **Dry-run packaging without publishing** (safe, no tag):
   `gh workflow run release.yml --ref master` (or Actions → Release → Run
   workflow). Confirm the build succeeds, `release/` contains the tarballs +
   `sbom.spdx.json` + `SHA256SUMS.txt`, and the run uploads the `release-*`
   artifact. Nothing is published and the CI gate does not apply (both are
   tag-only), so this validates packaging/SBOM/reproducibility only.
2. **Disposable smoke tag** (exercises the actual tag path, then remove it):
   `git tag v0.0.0-rc0-smoke && git push origin v0.0.0-rc0-smoke`. Watch
   `gh run list --commit "$(git rev-parse v0.0.0-rc0-smoke)"`. Verify:
   - `ci.yml`, `security.yml`, `workflow-lint.yml`, `codeql.yml` all ran on
     the tag (cache disabled for that ref) and concluded success;
   - `release.yml` waited for them (the gate step's summary says PASSED) and
     only then created the Release;
   - the Release asset list includes the four tarballs, `sbom.spdx.json`,
     `SHA256SUMS.txt`, and — if Android signing secrets are configured —
     `clothmarket-mobile-v0.0.0-rc0-smoke.apk`;
   - `sha256sum -c SHA256SUMS.txt` passes against the downloaded assets.
   Clean up: `gh release delete v0.0.0-rc0-smoke --yes` and
   `git push origin :refs/tags/v0.0.0-rc0-smoke` (this is a real tag push;
   remove it only after the checks above).
3. **Mutation baseline (SYS2-TST-008):** `gh workflow run mutation.yml`, then
   read the clear-text score from the run log and record it. With a stable
   baseline, set `thresholds.break` in `apps/api/stryker.conf.json` to the
   committed minimum (a later change sets it; the sample job keeps the config
   exercised in the meantime).
4. Only after 1–3 pass: set the production repository variables (§9.2), push
   the real `vX.Y.Z` tag, and confirm the gate summary before approving the
   deploy.

## 10. Known limitations (see docs/Release-Notes.md)

- No live payment gateway — cash/COD only; card/JazzCash/Easypaisa are recorded
  payments.
- SMS goes through the HTTP gateway adapter (SMS_GATEWAY_URL); development/test fall back to console logging, production refuses to boot unconfigured, and failed OTP sends return 502 SMS_SEND_FAILED while failed notification SMS land as 'failed' in the outbox/admin view.
- No infra-as-code, container images, or managed HA in this repo.
