# Credential Rotation & Leak Response

Scope: the credentials this repository touches. Values are never committed;
this document names variables only. See `.env.example` for the variable list.

## 0. Baseline: `clothmarket_dev` is already leaked

`clothmarket_dev` was committed as the docker-compose/CI Postgres password and
is in the public repository history. Treat it as **already leaked**:

- The compose file no longer ships a password; each developer generates their
  own (`bash scripts/init-local-db.sh`).
- CI service containers still use `clothmarket_dev`, but they are ephemeral,
  localhost-only, and unreachable from outside the runner — not a secret.
- Any long-lived environment (staging, production) still running
  `clothmarket_dev` must rotate immediately using §1/§3.

## 1. Local database password rotation

`postgres` only applies `POSTGRES_PASSWORD` when the data directory is
initialized. **An existing `pgdata` volume keeps its old password** — editing
`.env` alone does not rotate it.

1. Generate a new password: `openssl rand -hex 24`.
2. Apply it to the running database, connecting as a superuser (the compose
   `postgres` container's `POSTGRES_USER` is `clothmarket`; the local native
   install is normally `postgres`):

   ```bash
   psql "postgres://postgres:<superuser-password>@127.0.0.1:5432/clothmarket" \
     -c "ALTER ROLE clothmarket WITH PASSWORD '<new-password>';"
   ```

3. Update `POSTGRES_PASSWORD` **and** the password inside `DATABASE_URL` in
   `.env` (`scripts/init-local-db.sh` does both when the value is a
   placeholder; otherwise edit by hand).
4. Restart the API (and `docker compose restart postgres` so new connections
   use the new value). Existing pooled connections are dropped on restart.
5. Verify: `psql "$DATABASE_URL" -c 'select current_user'`.

If the password contains URL-reserved characters (`@ : / ? # [ ]`), percent-
encode them in `DATABASE_URL` (e.g. `@` → `%40`). An unencoded `@` makes libpq
treat part of the password as the host.

Alternatively, rotate by recreating the volume from a backup:
`bash scripts/pg-backup.sh` → `docker compose down -v` → set the new password
→ `docker compose up -d` → restore with `scripts/pg-restore.sh` (manual
switchover).

## 2. Per-developer onboarding (new clone)

```bash
cp .env.example .env             # optional: init-local-db.sh does this
bash scripts/init-local-db.sh    # generates POSTGRES_PASSWORD, starts Postgres
bash scripts/install-git-hooks.sh# enables the pre-commit secret scan
```

Never reuse another developer's `.env`, and never copy a password into a
README, issue, or commit. `.env` is gitignored; the pre-commit hook blocks
staged secrets and gitleaks scans full history in CI.

## 3. Application secrets

| Variable | Impact of rotation | Procedure |
| --- | --- | --- |
| `JWT_SECRET` | **All access and refresh tokens become invalid** (every session signs out). | Coordinate a maintenance window; set the new value in the deployment secret store; restart every API instance; announce re-login. Keep the old value available only for the rollback window. |
| `JWT_ADMIN_EXPIRES_IN` / `JWT_EXPIRES_IN` | Token TTL only; not a secret. | Change config, restart. |
| `DEV_ADMIN_TOKEN` | Dev-only impersonation guard. | Rotate if a dev environment is shared; keep `DEV_AUTH_ENABLED=false` outside development. |
| `GATEWAY_API_KEY` / `GATEWAY_WEBHOOK_SECRET` | Payment gateway calls / webhook verification fail. | Rotate in the provider console first, update the secret store, restart; confirm a test webhook verifies. |
| `SMS_API_KEY` | OTP/notification SMS returns 502 until fixed. | Rotate at the provider, update the secret store, restart, send a test OTP. |
| `WHATSAPP_TOKEN` | WhatsApp notifications fail. | Rotate at Meta/provider, update secret store, restart. |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | Media uploads fail. | Create a new key pair, update the secret store, restart, verify an upload; then disable the old key. |
| `PG_SUPER_URL` | `migrate:super` only; never used at runtime. | Rotate the DBA role password, update the deploy-time secret, run a no-op migration to verify. |
| `DATABASE_URL` | The API cannot connect. | Rotate the app role with `ALTER ROLE`, update the secret store, restart, check `/api/v1/health`. |

Rules: rotate at the provider/secret store, never in git; restart every
instance (no in-process cache); verify with the health endpoint or a real
request before revoking the old credential; record the rotation date and
operator in the operations log.

## 4. Leak-response checklist

When a secret is committed, pasted, or found in an artifact:

1. **Revoke** the credential at its source (provider console / `ALTER ROLE`).
2. **Rotate** to a new value in the secret store; restart affected services.
3. **Contain**: if it was pushed, remove it from the working tree and stage a
   fix; the pre-commit hook blocks re-adding it.
4. **History purge** (policy): assume every pushed secret is compromised.
   Rewriting history (`git filter-repo`) requires owner approval, a coordinated
   freeze, and a force-push; it does not make the old value safe — revocation is
   mandatory regardless. Coordinate with the repository owner before any
   history rewrite.
5. **Review access logs** for the credential's lifetime (provider audit log,
   database `pg_stat_activity`/connection logs where available).
6. **Record** the incident: what leaked, exposure window, who had access,
   rotation evidence, and follow-up.
7. **Verify CI**: `.github/workflows/security.yml` runs gitleaks over full
   history on every push/PR and weekly; a new finding is a release blocker.

## 5. Where secrets live

- Local: `.env` (gitignored, chmod 600).
- CI: GitHub Actions secrets (never in workflow files). Current workflows use
  only the read-only `GITHUB_TOKEN`; no application secret is required by CI.
- Production: the deployment secret store. `docs/Deployment-Runbook.md` §2
  documents the variable semantics; the store itself is DEFERRED — needs
  infra access.

## 6. Rotation log

| Date | Credential | Action | Evidence |
| --- | --- | --- | --- |
| 2026-12-04 | Local PostgreSQL superuser (`postgres` role, `PG_SUPER_URL`) | Rotated — SYS5-SEC-004; old password was embedded in scratch scripts (`scripts/tmp-*.cjs`, deleted) and had leaked into the pre-scrub v5 audit report (scrubbed before commit). New 32-hex random password written to `.env`; old credentials verified rejected. App role (`clothmarket`, `DATABASE_URL`) verified unaffected. Tool: `tools/rotate-local-superuser.js` (owner-approved 2026-12-04). Plaintext copy saved owner-requested at `C:/Users/myyou/ClothHub-demo-credentials/LOCAL_POSTGRES_SUPERUSER_PASSWORD.txt` (outside any git tree; .env remains authoritative). A second rotation followed outside this session (administrator service restarts at 03:48–03:51); the authoritative owner copy is now `E:/My Apps and websites/LOCAL_POSTGRES_SUPERUSER_PASSWORD.txt` and `.env` + the home copy are aligned to it. `tools/rotate-local-superuser.js` was fixed to URL-encode via the URL API (the split-on-@ rewrite corrupted passwords containing @). | PASS (rotation tool output + connection re-verified) |
| 2026-12-04 | Demo shop credentials file | Moved out of the repository to `C:\Users\myyou\ClothHub-demo-credentials\SHOP_CREDENTIALS.txt` — SYS5-SEC-005. Database remains the source of truth (scrypt hashes only). | File no longer in any git tree |
| 2026-12-04 | Committed `settings.local.json` copy | Removed from tracking (commit 3296671 leak) + gitignored — SYS5-SEC-003. | `git rm --cached`, gitignore entry |
| 2026-12-04 | DeepSeek API token (`ANTHROPIC_AUTH_TOKEN` in `.claude - Copy - Copy/settings.local.json`, committed 2026-12-02 at 3296671) | **Revoked-pending-owner**: owner chose full history purge (2026-12-04). Executed: `git filter-repo --path ".claude - Copy - Copy" --invert-paths` + `--replace-text` scrub of the token value (the v5 audit artifacts in `audit-artifacts/` also carried the literal) on a fresh mirror clone; force-pushed as `dc92944` (owner-approved force-push). Verified: 0 blobs in any ref contain the token; 0 commits touch the path. **Remaining owner actions**: (1) revoke the token at the DeepSeek console — the repo is PUBLIC and the value was exposed. Owner confirmed 2026-12-04: revocation still PENDING (owner will do it later) — do not treat this incident as closed until the rotation is confirmed. (2) DONE 2026-12-04 with explicit owner approval: all 18 PRs (#1–#18) closed and their 17 branch refs deleted; `git ls-remote` now shows only `master`. (3) Optional: request a GitHub Support cache/GC purge for the public repo. | PURGED (full-history scan: 0 findings after ref cleanup) |
