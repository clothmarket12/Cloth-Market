# M4 entry decision — Inventory Ledger and Warehouse Management

**Default status: BLOCKED.** This form may be approved only after M0, M1, M2 and M3 are all runtime/release accepted.

## Mandatory evidence check

| Precondition | Evidence reference | Reviewer | Result (PASS/FAIL) |
|---|---|---|---|
| M0 green PostgreSQL 16/RLS/least-privilege CI | | | |
| M1 Laravel boot/API/PHPUnit CI green | | | |
| M2 identity/tenant/RBAC tests green under runtime role | | | |
| M3 database/catalogue/media/public-private acceptance green | | | |
| No unresolved P0/P1 security or data-integrity defects | | | |
| Source tag and rollback plan recorded | | | |
| Inventory accounting/negative-stock/WAC ADRs approved | | | |

## M4 design decisions requiring explicit ADRs before stock writes

- Transactional stock-balance projection alongside immutable ledger; projection must be rebuildable.
- Negative stock policy per tenant/branch/channel and override authority.
- Reservation expiry, extension, priority and race semantics.
- Transfer ownership, in-transit stock and partial receipt discrepancy.
- Cost precision, WAC rounding, backdated receipt/return correction policy.
- Applicability of lot/batch/serial tracking to apparel SKUs.

## Approval

- Product Owner:
- Inventory/Retail Operations:
- Finance Controller:
- Engineering/Architecture:
- Security/QA:
- Decision: BLOCKED / APPROVED TO START M4
- Conditions / evidence URI:
- Signature/e-sign reference and date:
