# ClothHub requirements baseline freeze and change control — v3.19

**Control revision:** v3.19 (4 December 2026)  
**Normative SRS:** `02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/01_Master_SRS_v3_5.docx` and matching PDF  
**Baseline status:** OWNER-APPROVED BASELINE under SRS-APP-000 (4 December 2026); independent domain/country sign-offs and evidence-dependent gate closures remain pending.

## 1. Frozen scope snapshot

- 161 unique functional requirements: 158 MUST and 3 SHOULD.
- Approved decisions: DEC-001 through DEC-024. These IDs and decisions are not to be reused or silently modified.
- Open owner decisions: OPEN-GATE-001 through OPEN-GATE-017. These are not approved decisions.
- Milestone plan: M0 through M14. Phasing changes delivery order only; it does not delete or defer approved scope without recorded change approval.
- Countries in rollout sequence: Pakistan, then India, then Bangladesh, subject to separate country enablement.

## 2. Freeze rule

Until a signed change request is approved, the 161 requirement statements, priorities, acceptance anchors, approved decisions and milestone ownership are the controlled scope. Implementation teams may clarify internal design only when behavior and acceptance remain unchanged.

No person or agent may: (a) delete/reword a requirement to reduce effort; (b) reinterpret a DEC as optional; (c) close an OPEN-GATE without its named owner and evidence; (d) treat a planned artifact ID as an implemented feature; or (e) mark a runtime/release status complete from static checks alone.

## 3. Change control process

1. Create a uniquely numbered change request using `SRS_CHANGE_REQUEST_TEMPLATE_v3_19.md`.
2. Identify affected requirement IDs, DEC/open-gate references, APIs, screens, entities, permissions, workflows, milestones, migrations, integrations, test cases and customer-visible behavior.
3. Assess security/privacy, country/legal, financial/accounting, offline/backward compatibility, data migration, performance, cost and schedule impact.
4. Obtain review from each affected domain owner and Product Owner. Changes to approved DEC-001..024 require a separate owner-approved ADR; a change request alone cannot rewrite a DEC.
5. Obtain Sponsor approval for scope/cost/date changes and Legal/Finance/Security approvals where applicable.
6. Update the Master SRS, RTM, artifact register, roadmap, API/data contracts, test catalogue and document register atomically in one revision.
7. Re-run document validation and attach the change approval evidence.

## 4. Approval status

The Project Owner approval is recorded as SRS-APP-000 on 4 December 2026 in `SRS_OWNER_APPROVAL_RECORD_v3_19.md` and `SRS_FORMAL_APPROVAL_REGISTER_v3_19.csv`. It approves the complete 161-requirement scope, 24 approved decisions, all 17 gate closure action plans in principle, and the M0-M14 sequence. Independent role-specific approvals remain pending in the same register. Blank names/signatures/dates mean **PENDING**. Do not infer or fabricate approval. Country legal approvals are conditional and must be obtained independently before each country launch. Owner authorization does not close the open gates; gate-specific evidence and accountable sign-off remain mandatory.

## 5. Runtime and release status discipline

Use separate statuses: SPECIFIED; SOURCE_PRESENT; STATIC_CHECKED; RUNTIME_TESTED; INTEGRATION_TESTED; OWNER_APPROVED; RELEASE_ACCEPTED. A status can advance only with a path, commit, environment, test run/CI URL and evidence URI. A successful static validator is not Laravel boot, PostgreSQL/RLS execution, PHPUnit, provider certification or UAT.
