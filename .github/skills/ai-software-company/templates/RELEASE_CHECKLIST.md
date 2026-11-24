# Release Readiness Checklist

## Scope and ownership
- [ ] Product owner accepted the release scope.
- [ ] Release version, owner, and target environment are identified.
- [ ] Deferred work and known limitations are documented.

## Build and quality
- [ ] Formatting/lint checks passed or exceptions approved.
- [ ] Static analysis/type checks passed or exceptions approved.
- [ ] Unit tests passed.
- [ ] Integration/API/database tests passed.
- [ ] Critical end-to-end journeys passed.
- [ ] Target platform build/package checks passed.
- [ ] Accessibility, responsive, and performance checks reviewed.
- [ ] Independent code review completed.

## Security and privacy
- [ ] Authorization and tenant boundaries tested.
- [ ] Secrets are not committed or logged.
- [ ] Dependencies and security findings reviewed.
- [ ] Sensitive data collection, access, retention, and deletion behavior reviewed.
- [ ] Critical/high findings resolved or explicitly accepted by an authorized owner.

## Data and operations
- [ ] Migrations reviewed and validated.
- [ ] Backup and restore approach confirmed.
- [ ] Rollback procedure documented and feasible.
- [ ] Monitoring, logs, and alerts are configured.
- [ ] Environment configuration documented without exposing secrets.
- [ ] Support/runbook and incident owner identified.

## Product and content
- [ ] User-facing documentation/help updated where applicable.
- [ ] CMS editorial workflow and public content verified where applicable.
- [ ] SEO, redirects, metadata, and cache behavior reviewed where applicable.
- [ ] Release notes prepared.

## Final approval
- **QA status:** PASS / FAIL / BLOCKED / EXCEPTION
- **Security status:** PASS / FAIL / BLOCKED / EXCEPTION
- **Deployment status:** NOT DEPLOYED / STAGING / PRODUCTION
- **Product owner approval:** Pending / Approved / Rejected
- **Approver and date:**
- **Exceptions accepted by:**
- **Notes:**
