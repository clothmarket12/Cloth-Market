# Delivery Playbook

This reference supports the AI Software Company skill with practical operating rules.

## 1. Suggested staffing by project size

| Work size | Typical staffing |
|---|---|
| Tiny fix | Primary agent; optionally Code Reviewer |
| Small feature | Product Manager or Business Analyst; one implementation specialist; QA or Reviewer |
| Medium feature | Product Manager, Business Analyst, Architect, relevant implementer(s), QA, Reviewer |
| New web product | Product Manager, Business Analyst, Architect, UX/UI, Frontend, Backend, Database, QA, Security, DevOps, Technical Writer |
| Mobile + API product | Product Manager, Business Analyst, Architect, UX/UI, Mobile, Backend, Database, QA, Security, DevOps |
| Website + CMS | Product Manager, Business Analyst, Architect, UX/UI, Frontend, CMS, Backend/Database as needed, QA, Security, DevOps, Technical Writer |
| High-risk change | Add independent Security and Code Review; require explicit human approval for risky operations |

This is a recommendation, not a headcount target. Do not spawn agents when the work is too small or their outputs would overlap.

## 2. Standard specialist brief

```text
ROLE: [specialist name]
GOAL: [business outcome]
CONTEXT: [product brief, stack, repo patterns, prior decisions]
SCOPE: [specific tasks]
OUT OF SCOPE: [explicit exclusions]
OWNERSHIP: [files/modules you may change]
DO NOT TOUCH: [shared files/areas owned by others]
PERMISSIONS: [read-only or edit; commands allowed]
DEPENDENCIES: [contracts, decisions, other owners]
ACCEPTANCE: [testable conditions]
RETURN: findings/decisions, files inspected/changed, assumptions, risks, checks run and exact results, unresolved items
```

## 3. Recommended project artifacts

Create only what the project needs, but use consistent locations when practical:

```text
docs/
├── product/
│   ├── product-brief.md
│   ├── requirements.md
│   └── user-journeys.md
├── architecture/
│   ├── architecture-overview.md
│   ├── api-contract.md
│   └── decisions/
├── design/
│   ├── information-architecture.md
│   └── design-system.md
├── quality/
│   ├── test-plan.md
│   └── traceability-matrix.md
├── operations/
│   ├── deployment.md
│   └── runbook.md
└── release-notes.md
```

Avoid duplicating authoritative information already maintained in source files, OpenAPI specs, ADRs, or the CMS.

## 4. Contract-first collaboration

Before parallel frontend, mobile, backend, and CMS integration work, agree:

- API routes and HTTP methods.
- Request/response schemas and validation rules.
- Authentication mechanism and authorization scopes.
- Error response shape.
- Pagination, sorting, filtering, and idempotency behavior.
- Time zone, currency, locale, and date/time conventions where relevant.
- API versioning and compatibility expectations.

Treat the API contract as an owned artifact. Assign a single owner. Other agents may propose changes but must not independently rewrite the contract.

## 5. Risk and change control

Classify changes before execution:

- **Low:** isolated UI copy, safe refactor with tests, additive docs.
- **Medium:** schema additions, new endpoints, authentication flow changes, new dependencies, build pipeline changes.
- **High:** destructive migrations, data deletion, permission model changes, payment or identity changes, production configuration, secrets rotation, DNS, deployment, irreversible external actions.

For medium/high risk, document impact, rollback, compatibility, and test strategy. High-risk and irreversible operations require explicit product-owner approval.

## 6. Definition of Ready

A work item is ready when:

- User/business outcome is understood.
- Scope and exclusions are clear enough to implement.
- Acceptance criteria are testable.
- Dependencies and owning modules are identified.
- UX/API/data contracts are available or explicitly part of the task.
- Security/privacy impacts are considered.

A small fix may use a lightweight version of this checklist.

## 7. Definition of Done

A work item is done only when:

- Acceptance criteria are met in the implementation.
- Code follows existing conventions and does not contain accidental secrets.
- Relevant tests are added or updated.
- Relevant checks were executed and outcomes recorded.
- Errors, loading/empty states, accessibility, and authorization are addressed where applicable.
- Schema/config changes are documented and safely deployable.
- Documentation is updated where users or operators need it.
- Independent review has been completed for substantial or risky work.
- Known gaps and deferred items are recorded.

## 8. Requirements traceability

Maintain a compact mapping:

| Requirement ID | Requirement | Acceptance criteria | Implementation area | Test ID | Status |
|---|---|---|---|---|---|
| FR-001 | Example behavior | AC-001 | feature/module | TC-001 | NOT STARTED |

Every important requirement should map to one or more acceptance criteria and verification methods. Do not claim 100% coverage unless every relevant row is checked and supported by executed evidence.

## 9. Test result format

```text
Command: [exact command]
Environment: [OS/runtime/configuration, if material]
Result: PASS | FAIL | BLOCKED | NOT RUN
Evidence: [summary, test count, relevant output]
Limitations: [what this does not verify]
```

For manual tests, include the tested build/environment, steps, expected result, observed result, and evidence. A test plan is not a test execution report.

## 10. Release gate

A release candidate should have:

- Accepted scope and unresolved-decision list.
- Successful required build/type/lint/test checks or explicit approved exceptions.
- No unaddressed release-blocking defect.
- Security/privacy findings triaged and critical/high issues resolved or explicitly accepted by an authorized human.
- Migration, backup, rollback, monitoring, and operational procedures.
- Release notes and known limitations.
- Explicit owner approval for production release.
