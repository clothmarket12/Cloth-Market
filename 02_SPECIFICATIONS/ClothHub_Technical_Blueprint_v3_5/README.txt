CLOTHHUB TECHNICAL BLUEPRINT PACKAGE v3.5

This package preserves the v3.4 product/platform baseline and adds v3.5 engineering designs for the complete PostgreSQL database, Laravel backend implementation, and offline POS local schemas/synchronization.

START HERE (read these in order):
1. 00_README_Start_Here_v3_5.docx / pdfs/00_README_Start_Here_v3_5.pdf
2. 08_Approved_Decision_Register_v3_5.docx / pdfs/08_Approved_Decision_Register_v3_5.pdf
3. 21_Complete_PostgreSQL_Database_Design_v3_5.docx / pdfs/21_Complete_PostgreSQL_Database_Design_v3_5.pdf
4. 22_Laravel_Backend_Implementation_Blueprint_v3_5.docx / pdfs/22_Laravel_Backend_Implementation_Blueprint_v3_5.pdf
5. 23_Offline_POS_Local_Schemas_and_Sync_Protocol_v3_5.docx / pdfs/23_Offline_POS_Local_Schemas_and_Sync_Protocol_v3_5.pdf

APPROVED TECHNOLOGY / AUTHORITY BOUNDARIES:
- Laravel is the authoritative business/API layer. Laravel migrations are the schema source of truth.
- Supabase-managed PostgreSQL is the approved cloud database platform, subject to country-region/data-residency validation.
- Flutter Mobile POS uses SQLite as a limited offline working database.
- Tauri v2 Desktop POS uses a local PostgreSQL service as a limited offline working database; bind to loopback only, never expose it as a branch LAN database.
- Mobile and desktop synchronize application-level commands through Laravel APIs. Local databases are not master databases.
- Keep Supabase secret/service credentials on the backend only. Never ship them to Flutter, Tauri, or browser clients.
- Supabase Storage remains an object-storage candidate, not a separately approved provider. Database backups do not include object Storage bytes; media backup and restore require their own process.

V3.5 ADDED DELIVERABLES:
- Complete PostgreSQL logical/physical data dictionary and migration-order guidance.
- Laravel modular-monolith codebase and domain implementation blueprint.
- SQLite / local PostgreSQL offline schemas, quota leases, sync protocol and acceptance tests.
- Reference SQL DDL for representative tables (not all production migrations).
- Editable Mermaid and Graphviz architecture diagrams.

IMPORTANT LIMITATIONS / SIGN-OFF GATES:
- The SQL file is reference DDL and has NOT been applied to a live Supabase project or validated with a live database parser in this environment. Review and test it in a disposable project before any production use.
- Exact Supabase project regions, Laravel connection/pooler mode, RLS context propagation, object-storage provider, identity/auth topology, local PostgreSQL installer lifecycle, cloud budget and country legal controls remain engineering/deployment gates.
- Cross-country marketplace baskets must not be treated as one distributed ACID transaction without a separately designed saga, payment and legal settlement flow.

The detailed v3.4 companion specifications remain the prior baseline where not refined by v3.5 deliverables. The v3.4 Master SRS, start guide and approved decision register are superseded and are not included in this current-only archive. See VERSION_PRECEDENCE.txt for which v3.5 documents refine or supersede earlier sections.
