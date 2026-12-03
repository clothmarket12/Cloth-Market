# Claude Opus 5.5 — required remediation prompt

Read `06_ADVERSARIAL_REVIEW/ADVERSARIAL_REVIEW_v3_6.md` completely before changing code. Treat it as the current review findings register. Do not begin implementing unrelated product modules until M0 is complete.

## Objective

Correct and prove the ClothHub foundation issues in CH-AR-001 through CH-AR-008. Preserve the approved product decisions DEC-001 through DEC-024. Do not weaken tenant isolation, offline auditability, accounting invariants, or AI privacy to make tests pass.

## Rules

1. Do not access or modify a production Supabase project. Use disposable local PostgreSQL for all RLS/migration tests.
2. Do not silently pick between contradictory specifications. Resolve the RLS context lifecycle in a short ADR and update every affected code file, schema, guide, and diagram.
3. Do not invent provider credentials, payment capabilities, country legal rules, model licenses, or cloud-region approvals.
4. Do not mark a task complete without executable test evidence, commands run, and observed results.
5. Preserve the original handoff package; work on a branch and keep the review report intact. Add a separate remediation changelog.
6. Do not replace the single-authority Laravel backend with client-side business writes.

## Mandatory work order

### M0.1 — RLS correctness
- Repair the malformed dynamic policy SQL.
- Inventory every tenant-owned table, including outbox/event tables, and specify tenant versus system-worker access.
- Select one transaction/session context model and record the ADR.
- Create PostgreSQL integration tests using a least-privilege role that is neither table owner nor BYPASSRLS.
- Test no-context denial, tenant-A isolation from tenant-B, allowed same-tenant reads/writes, unauthorized writes, exceptions, rollbacks, concurrent requests, connection reuse and cleanup failure.

### M0.2 — UUID Sanctum tokens
- Publish or own the Sanctum migration in source control.
- Explicitly use UUID morph columns for `tokenable` or set the schema morph default to UUID before migration execution.
- Test migrations from empty DB, token creation for UUID user, bearer authentication, device token scopes and revocation.

### M0.3 — offline protocol canonicalization
- Use one OpenAPI 3.x file as the source of truth.
- Reconcile `/sync/batches`, delta pull, acknowledgement, batch/command envelopes, device sequence, payload version, quota lease IDs, signature/canonicalization, hash, cursor and all result types (accepted, duplicate, rejected, conflict, review_required).
- Generate/validate server DTOs and client contracts against it.

### M0.4 — offline database parity
- Align SQLite and desktop PostgreSQL schemas to the v3.5 offline table catalogue.
- Include device/register/actor context, immutable price/tax snapshots, quota lines and stock locations, offline cash tenders, ordered sequence-based outbox, batches, cursor, conflicts/reviews and receipt print jobs.
- Add migration/versioning tests and an end-to-end offline cash sale scenario.

### M0.5 — relational and authorization integrity
- Add composite constraints tying branch to legal entity, stock location to branch, device/register to branch, sales to their entity/register/device, journal period and account to journal legal entity, and variants to their parent product for media/reviews.
- Add negative database tests proving mismatches are rejected.
- Add `viewAny` and explicit permission enforcement for product listing; define the baseline role policy without treating tenant scope as authorization.

### M0.6 — CI proof
- Add a reproducible CI pipeline with locked dependencies and PostgreSQL.
- Run migrations, RLS tests, Sanctum tests and offline protocol tests on every push.
- Report PHP lint, Composer validation, PHPUnit, PostgreSQL version, migrations, test counts and failures separately.

## Definition of done

M0 is complete only when all CH-AR-001 to CH-AR-008 findings are either fixed with tests or explicitly dispositioned with a technical reason accepted by the product owner. Update `00_AI_AGENT_GUIDE/PROGRESS.md`, create `06_ADVERSARIAL_REVIEW/REMEDIATION_CHANGELOG.md`, record the commit hash and attach real CI output. Do not claim production readiness; M1 and country/legal/operations gates remain separate.
