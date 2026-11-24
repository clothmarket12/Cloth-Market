# Audit Playbook

## Recommended staffing by scope

| Audit request | Recommended specialists |
|---|---|
| Quick codebase baseline | Architecture & Code, QA & Testability |
| Full-stack web/SaaS | Architecture & Code, Application Security, Database & API, Performance & Reliability, Web/Mobile/Accessibility, QA, DevOps & Supply Chain |
| Native/cross-platform mobile | Application Security, Web/Mobile/Accessibility, Performance & Reliability, QA, Architecture & Code, DevOps |
| API/backend platform | Application Security, Database & API, Performance & Reliability, QA, Architecture & Code, DevOps |
| CMS/public website | CMS/Content/SEO, Application Security, Web/Mobile/Accessibility, Performance & Reliability, QA, DevOps |
| Technical due diligence | Architecture & Code, Database & API, Performance & Reliability, DevOps & Supply Chain, QA; add Security for sensitive/high-risk products |

## Standard specialist brief

```text
ROLE: [audit specialist]
GOAL: Independent assessment of [domain]
CONTEXT: [stack, platform, repository version, business-critical flows]
SCOPE: [exact modules, files, services or environments]
OUT OF SCOPE: [explicit exclusions]
PERMISSIONS: READ-ONLY. Safe local/repository commands only.
DO NOT: Modify product files, access production/customer data, publish, deploy or probe unauthorized systems.
EVIDENCE REQUIRED: [file/line, exact command, observation, measurement environment]
RETURN: Findings using AUD-XXX schema; positive controls; checks not run; assumptions; limitations; references
```

## Check execution register

Use this format for every meaningful check:

```text
Check ID:
Command / method:
Tool and version:
Environment:
Started / finished:
Exit code / outcome: PASS | FAIL | BLOCKED | NOT RUN
Evidence summary:
Limitations:
```

A `PASS` means only that the named check passed in the recorded environment. It does not prove the entire application is defect-free.

## Maturity rubric (optional)

Use only when the product owner asks for a maturity scorecard. Score each domain independently and explain evidence:

- 0 — Not present / no evidence.
- 1 — Ad hoc / informal and person-dependent.
- 2 — Repeatable in some areas but inconsistent.
- 3 — Defined and consistently applied.
- 4 — Measured, monitored and periodically improved.
- 5 — Optimized with feedback loops and demonstrated outcomes.
- N/A — Not applicable.
- NE — Not enough evidence.

Do not calculate a misleading overall average. Do not convert maturity into a security rating or compliance assertion.

## Remediation priority worksheet

| Priority | Entry criteria | Expected response |
|---|---|---|
| P0 | Critical issue or immediate severe exposure | Contain and escalate immediately; explicit owner decision |
| P1 | High risk or release blocker | Fix/mitigate before release or set documented exception with owner and expiry |
| P2 | Medium risk / important reliability or data integrity weakness | Schedule to a named milestone and track verification |
| P3 | Low risk / maintainability or usability improvement | Backlog and group with related changes |
| P4 | Informational / optional enhancement | Record only if useful |

Priority is a planning decision, not a substitute for severity. A finding may move priority based on exposure, timing, compensating controls and business context; record the reason.
