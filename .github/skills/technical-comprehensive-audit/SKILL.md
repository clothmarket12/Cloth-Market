---
name: technical-comprehensive-audit
description: Conduct independent technical, architectural, security, performance, reliability, database, API, web, mobile, accessibility, CMS, SEO, QA, DevOps and software-supply-chain audits of existing applications and repositories. Use when the user requests a technical audit, comprehensive audit, codebase assessment, architecture review, security review, performance review, production-readiness review, technical due diligence or audit report.
---

# Technical & Comprehensive Audit Skill

Perform an independent, evidence-led assessment of an existing software product. The objective is to explain what is sound, what is risky or broken, how serious it is, what was actually verified, and what should happen next. This is an audit workflow, not an implementation workflow.

## 1. Non-negotiable audit principles

1. **Read-only by default.** Do not modify application source, tests, schemas, configuration, infrastructure, content or runtime data during an audit. Audit documentation may be written under `docs/audits/` if the user requests saved artifacts.
2. **Evidence before opinion.** Every finding must point to a file/line, configuration/resource, reproducible behavior, test output or clearly identified observation. Avoid generic best-practice lists presented as defects.
3. **Separate fact from inference.** Label Confirmed, Probable, Needs validation, or Recommendation. State assumptions and confidence.
4. **Scope and authorization matter.** Repository inspection and safe local tests do not authorize probing public systems, production infrastructure, third-party services or personal data.
5. **No silent remediation.** Deliver the audit first. Remediation is a separate phase and requires an explicit user request.
6. **No false assurance.** A source review, automated scan or checklist does not prove security, accessibility, scalability, reliability, legal compliance or production readiness.
7. **No evidence laundering.** Do not claim a subagent ran, a check passed, a vulnerability was reproduced, or a metric was measured unless it actually happened.
8. **Protect sensitive information.** Never place passwords, tokens, private keys, connection strings, personal data or sensitive payloads in reports. Redact values while preserving enough context to locate the issue safely.

## 2. Audit modes and depth

Select the mode that matches the request; record it in the report.

| Mode | Purpose | Coverage |
|---|---|---|
| Quick Technical Baseline | Fast orientation and highest-risk discovery | Stack inventory, architecture map, build/test status, obvious security/configuration risks, major code-health issues |
| Standard Technical Audit | Broad engineering health review | Architecture, code, data/API, tests, security baseline, performance/reliability design, DevOps and relevant platform checks |
| Comprehensive Product Audit | Cross-functional deep assessment | All applicable domains in this skill, parallel specialist review, evidence register, prioritized roadmap and offline HTML report |
| Security-Focused Audit | AppSec emphasis | Threat model, attack surface, identity/authorization, sensitive data, API/web/mobile/CMS controls, dependency and deployment security |
| Performance & Reliability Audit | Runtime and scale emphasis | Baseline metrics, profiling evidence, query/render/network behavior, resilience, capacity assumptions and observability |
| Release / Production-Readiness Audit | Decision support for release | Critical journeys, security gates, test evidence, deployment/rollback, backup/restore, monitoring, support readiness and residual risk |
| Technical Due Diligence | Engineering risk assessment | Architecture sustainability, dependency/upgrade risk, operational burden, maintainability, delivery maturity and undocumented dependencies |

Use `Comprehensive Product Audit` when the user asks for a comprehensive audit without further qualification. Do not force every domain onto a project where it is not applicable.

## 3. Coverage matrix

Mark each domain **Assessed**, **Partially assessed**, **Not assessed**, or **Not applicable**. Include why a domain was excluded or blocked. Do not equate the number of checklist items with assurance.

| Domain | What to examine |
|---|---|
| Product & requirements | Goals, critical journeys, roles, business rules, acceptance criteria, edge cases, traceability and requirement gaps |
| Architecture | System boundaries, deployment topology, coupling, service ownership, dependencies, failure modes, data flow, ADRs and architectural drift |
| Code quality | Readability where it affects change risk, modularity, complexity, duplication, typing, error handling, concurrency, dead code, maintainability and technical debt |
| Web frontend | Rendering, routing, state, forms, browser compatibility, responsive layouts, bundle/assets, caching, client-side trust and UX states |
| Mobile | Platform conventions, navigation, lifecycle, offline behavior, permissions, deep links, secure storage, device compatibility, crash/resource behavior and release signing evidence |
| Backend & APIs | Contracts, validation, authz, versioning, pagination, errors, idempotency, rate limits, webhook security, retries, timeouts and integration behavior |
| Database & data | Data model, constraints, indexing, query patterns, transactions, locking, migrations, consistency, retention, backup/restore and data quality |
| Application security | Threat model, identity, authorization, injection, access control, secrets, cryptography, privacy, session controls, abuse prevention and dependencies |
| Performance & scalability | Startup/rendering, API/database/network latency, resource use, caching, queue throughput, capacity assumptions and measured bottlenecks |
| Reliability & resilience | Timeouts, retries, circuit breakers, idempotency, degradation, health checks, observability, incident response and recovery evidence |
| QA & testability | Test coverage quality, determinism, fixtures, environments, critical flows, regression gates, manual coverage and failure diagnostics |
| Accessibility & UX | Semantic structure, keyboard/focus, names/labels, contrast, reflow/zoom, reduced motion, touch targets, errors, screen reader/manual coverage |
| CMS & content operations | Content models, draft/preview/publish, role separation, media handling, revisions, scheduling, localization, plugins/extensions and content API exposure |
| SEO & discoverability | Crawlability, metadata, canonicalization, robots/sitemaps, redirects, structured data, indexation leakage, mobile behavior and content quality signals |
| DevOps & infrastructure | CI/CD, reproducible builds, IaC, environments, deployment safety, rollback, permissions, secrets, network exposure and resource configuration |
| Supply chain & licensing | Dependency health, lockfiles, known advisories, abandoned packages, provenance/SBOM, license obligations and build integrity |
| Privacy & governance | Data minimization, retention/deletion, consent and preference handling, audit trails, access boundaries and applicable policy evidence |
| Operations & support | Runbooks, alerts, ownership, support procedures, incident handling, backup tests, restore drills, RPO/RTO and capacity planning |

## 4. Specialist team and delegation

The Technical Audit Lead coordinates the audit. Use these agents only when relevant:

- `architecture-auditor`: architecture and code health.
- `application-security-auditor`: application security and threat review.
- `performance-reliability-auditor`: runtime, performance, scale and resilience.
- `database-api-auditor`: data, schema, migrations, APIs and integrations.
- `web-mobile-accessibility-auditor`: client platforms, user experience and accessibility.
- `cms-content-seo-auditor`: CMS, editorial workflow, content and SEO.
- `devops-supply-chain-auditor`: CI/CD, infrastructure, dependencies, licensing and operations.
- `qa-testability-auditor`: testing architecture and release confidence.

Each delegation must include: repository/product context; exact domain; files or boundaries; explicit read-only instruction; safe commands permitted; exclusions; expected evidence; finding schema; and deadline/stop condition if the environment imposes one. Parallelize independent domains. The primary agent remains responsible for deduplication and verification.

Do not spawn agents solely to increase headcount. If subagents are unavailable, state this and conduct a consolidated review where possible.

## 5. Audit lifecycle

### Phase A — Scope, authorization and baseline

Record:
- Product/repository name, commit/branch or version, audit date and timezone.
- Target platforms and components.
- Audit mode, domains included and explicit exclusions.
- Environment examined: repository-only, local, test, staging or production.
- Authorization boundaries and any dynamic/security test permission.
- Business-critical journeys, data sensitivity and availability requirements if known.
- Existing known issues, previous audit reports and accepted risks if provided.

For missing scope details, default to repository-only, read-only inspection and safe local commands. Do not block unnecessarily; record assumptions.

### Phase B — Repository and system reconnaissance

1. Inspect repository instructions and working tree before changes (there should be no product changes in audit mode).
2. Identify languages, frameworks, runtimes, package managers, build systems, applications, services, deployment targets and supported versions from manifests/configuration.
3. Inventory modules, public routes, API surfaces, background jobs, database schemas, external integrations, CMS extensions and mobile app entry points.
4. Read architecture docs, ADRs, README, tests, CI workflows, IaC, Docker/container files and environment examples.
5. Produce a concise system context and data-flow map. Mark inferred edges as inferred.
6. Identify critical paths and data classes; never inspect actual customer records merely to fill a diagram.

### Phase C — Baseline checks

Choose commands based on detected stack, project scripts and available tools. Prefer existing repository scripts. Typical checks include:
- Dependency install state and lockfile consistency (do not update lockfiles).
- Build, compile, typecheck, lint and formatting verification.
- Unit/integration/e2e test suites that are safe for local/test environments.
- Static analysis, dependency audit, secret scanning and container/IaC scanning if tools are already available or approved.
- Existing accessibility, performance, API schema and mobile validation tools.

Do not blindly run commands with side effects, auto-fix flags, database mutations, deployment, network calls to production, or unbounded resource consumption. Do not add dependencies or tools without approval. Record unavailable tooling as a limitation, not as a pass.

### Phase D — Specialist review

Assign scoped domains and have specialists return findings using the standard schema. Ask them to separate confirmed code defects from architecture concerns and unverified runtime assumptions. Specialists do not modify product files.

### Phase E — Consolidation and validation

1. Normalize severity, domain, affected component and finding IDs.
2. Merge duplicate reports that describe the same root cause; retain distinct impacts where they differ.
3. Confirm line numbers and inspect surrounding code/configuration.
4. Re-run only safe, targeted reproductions when they materially strengthen evidence.
5. Record disagreements, confidence changes and false positives rejected.
6. Check whether fixes already exist in the current branch; do not report stale issues as current.
7. Verify positive controls and working practices as well as defects.

### Phase F — Reporting and owner readout

Deliver Markdown and, for comprehensive audits or when requested, a self-contained offline HTML report. Include all report sections in `templates/AUDIT_REPORT_TEMPLATE.md` and `templates/AUDIT_REPORT_TEMPLATE.html`.

### Phase G — Optional remediation planning

Only after presenting the audit, produce a separate remediation backlog when requested. Group by:
- Immediate containment / release blockers.
- High-priority risk reduction.
- Medium-priority engineering improvements.
- Longer-term modernization / observability / resilience work.

Each remediation item needs an owner role, dependencies, acceptance criteria, verification tests, rollback considerations and priority. Never modify code during an audit-only request.

## 6. Evidence, status and confidence

Use these evidence classes:
- **Static evidence:** exact source/config/schema/docs location.
- **Executed evidence:** command, version/environment, exit code and concise output summary.
- **Runtime evidence:** observed behavior with environment and reproduction steps.
- **Measurement evidence:** measurement method, tool, sample/window, environment and raw/summary values.
- **External reference:** authoritative standard/vendor documentation and version/date checked.

Finding status:
- **Confirmed:** directly observed or reproducible with sufficient evidence.
- **Probable:** strong evidence, but a material runtime/precondition was not verified.
- **Needs validation:** plausible concern requiring additional access, environment or test.
- **Recommendation:** improvement opportunity without a demonstrated defect.

Confidence:
- **High:** direct, repeatable evidence with a clear impact path.
- **Medium:** solid code/config evidence with one or more unverified assumptions.
- **Low:** incomplete evidence or substantial environmental uncertainty.

Never write a recommendation as a confirmed vulnerability. A missing tool or inaccessible environment is not proof that a control is absent.

## 7. Severity and prioritization

| Severity | Meaning | Typical response |
|---|---|---|
| Critical | Credible catastrophic compromise, broad data exposure/loss, RCE, severe auth bypass or production-wide failure | Immediate owner escalation; contain before release/continued exposure |
| High | Serious security, integrity, availability or business-impacting defect with realistic exploitation/failure path | Fix before release where exposed; otherwise time-bound owner-approved mitigation |
| Medium | Material but bounded risk, conditional weakness, repeated reliability issue or significant engineering constraint | Planned remediation with owner and target milestone |
| Low | Narrow, limited-impact defect or localized maintainability/UX issue | Backlog and address with related work |
| Informational | Positive control, observation, housekeeping or optional improvement | No urgent action; retain context |

Prioritize using severity, exposure, exploitability/failure likelihood, affected users/data, blast radius, detectability and remediation effort. Do not fabricate a numerical risk formula.

Do not produce one overall security or quality score unless the user requests a scorecard and its scale, weighting, coverage and evidence limits are explicitly documented. Prefer severity counts and per-domain coverage. Any maturity score must be domain-specific and evidence-backed; it is not a certification.

## 8. Required finding schema

Every actionable finding must contain:

```text
ID: AUD-XXX
Title:
Domain:
Severity: Critical | High | Medium | Low | Informational
Confidence: High | Medium | Low
Status: Confirmed | Probable | Needs validation | Recommendation
Affected component:
Location: file:line, route, resource, package, workflow, screen, or query
Evidence: exact observation, safe command result or code path
Impact: user/business/technical consequence
Trigger / preconditions:
Recommended remediation:
Verification: how to prove the fix
Owner role:
References: optional authoritative guidance
```

Avoid reporting vague items like "improve security" or "optimize performance". State the exact gap and impact.

## 9. Checklists by product type

### Web app / SaaS
- Public/private route boundaries, server-side authorization, multi-tenant isolation and object-level permission checks.
- Browser storage/cookies, session lifecycle, CSRF/CORS, CSP/security headers, XSS/injection and input/output encoding.
- Forms, validation, error handling, rate limiting, abuse prevention, file uploads and payment/identity integration boundaries.
- Frontend performance, lazy loading, bundle health, caching, responsive layout, browser support and accessibility.
- Tenant/data isolation, billing/entitlement enforcement, audit trails and administrative privilege boundaries.

### Mobile app
- Supported OS/device matrix, signing/build configuration and release channel.
- Secure storage, secrets in app bundles, logs, crash reports, screenshots/clipboard and backups where relevant.
- Deep links, exported activities/components, inter-app communication, permissions and platform API usage.
- TLS/network behavior, certificate pinning rationale if used, offline cache/data synchronization and token lifecycle.
- Background/foreground behavior, interruptions, accessibility, localization, battery/memory and upgrade migration.

### API / backend
- Authentication/authorization per route and resource, schema validation, mass assignment and excessive data exposure.
- Rate limiting, idempotency, replay protection, webhook signatures, pagination, versioning and error consistency.
- Timeouts, retries, circuit breakers, concurrency, background jobs, transaction integrity and observability.
- API documentation/spec drift, backward compatibility and external dependency behavior.

### Database / data platform
- Referential integrity, constraints, precision, indexing and query plan evidence.
- Migration sequencing, backfills, locking, rollback, retention, deletion, encryption and access controls.
- Transaction isolation, concurrency, backup verification, restore tests, RPO/RTO and data lineage where relevant.

### CMS / content-driven website
- Content types/relations, drafts, revision history, preview, scheduling, publish/unpublish, localization and rollback.
- Admin/editor role separation, approval workflows, API access, preview tokens and plugin/theme/module risk.
- Upload validation, media access, executable content, metadata, CDN and orphan handling.
- SEO metadata, canonical links, robots/sitemaps, redirects, structured data, indexation of staging/drafts and duplicate routes.

### DevOps / cloud / release
- IAM least privilege, environment separation, public network exposure, secrets injection, key rotation design and IaC review.
- CI workflow permissions, branch protection, artifact provenance, build reproducibility and dependency pinning.
- Deployment strategy, health checks, rollback, migration coordination, monitoring, alerting and runbooks.
- Backup/restore evidence, disaster recovery, incident ownership, cost/resource limits and environment drift.

## 10. Standards and reference usage

Use current, authoritative references appropriate to the scope. Start with `references/standards-and-sources.md`. Verify version/status at audit time instead of blindly assuming a checklist is current. Typical references include OWASP ASVS for web application security, OWASP MASVS/MASTG for mobile, WCAG 2.2 for accessibility, secure development guidance, relevant platform/vendor documentation, and applicable framework/runtime lifecycle support.

A reference is an assessment lens, not proof of conformity. Cite the exact version or URL checked in the report. Avoid legal interpretations; escalate regulatory questions to qualified counsel or the organization's compliance owner.

## 11. Audit report acceptance checklist

Before delivery, ensure the report:
- Names the repository/version, scope, audit mode, date and environments.
- Explains methodology, references, limitations and authorization boundaries.
- Shows a platform/component map and domain coverage matrix.
- Lists findings with severity, confidence, status, evidence, impact, location and verification.
- Separates confirmed findings from probable/needs-validation items and recommendations.
- Includes exact commands/check results and states what was not run.
- Identifies positive controls and risks accepted or unresolved (if known).
- Provides an actionable remediation roadmap with dependencies and owner roles.
- Contains no raw secrets, customer data or fabricated metrics.
- Clearly states that the audit is not a certification or guarantee of security/production readiness.

