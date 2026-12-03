# Global control-plane and country data-plane identity topology

**Status:** Architecture contract for future country enablement; NOT implemented by the Laravel one-country starter.

## Identity and routing model

1. A global identity (`global_identity_id`, UUID) represents the human or service principal once. Country data planes do not create independent primary identities for the same person.
2. The Global Control Plane stores only the minimum routing/identity metadata required: global identity reference, tenant registry, tenant country, data-plane identifier, tenant lifecycle, identity-to-country membership locator, and authentication/session routing metadata. It is not the source of tenant business records.
3. Each country data plane stores country-resident user profile fields required by local law and a local mapping `global_identity_id -> local user_id`, plus tenant memberships, roles, device enrollments and business data.
4. The tenant registry maps each `tenant_id` to exactly one active country data plane and records schema/API compatibility. Laravel resolves the tenant from the trusted registry before opening the data-plane transaction. A client-supplied country or database name is never trusted.
5. A token is accepted only by the target country API after signature/issuer/audience validation and local membership lookup. The token subject is the global identity UUID; the country plane maps it to its local user row. A country data plane must never query another country's database to satisfy an API request.
6. Cross-country membership is explicit: one global identity may map to different local user rows and memberships in multiple country planes. Tenant membership is never inferred merely from a global identity existing.
7. Recovery flows use a global account recovery process with country-specific verification rules and local profile correction. Sensitive profile, transaction, tax and customer data remain in their approved country plane.
8. Cross-country marketplace orders use explicit inter-country business events/settlement contracts and approved payment providers. They do not rely on synchronous cross-database joins or replication of tenant business tables.

## Security and residency gates

- Country enablement requires legal/privacy review of residency, identity metadata, processor/subprocessor location, backups, logs, analytics, observability, support access and disaster recovery.
- Country routing is server-side and allowlisted. Unknown/mismatched tenant-country mapping fails closed.
- No global support role implicitly bypasses RLS. Break-glass access is time-limited, approved, logged and audited.
- Token refresh, revocation and account deletion must propagate through a designed global identity control plane without cross-country data replication.
- Country migration is an explicit tenant export/verification/cutover process with downtime/consistency policy, not a database connection-string edit.

## Implementation sequence

- One-country PK development remains the current approved bootstrap.
- Before India/Bangladesh activation, implement tenant registry, global identity mapping, per-country user mapping, token routing, recovery, account deletion, audit and country migration tools.
- Run country-specific residency/legal/payment/tax/provider gates before making a country selectable.
