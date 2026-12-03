# ClothHub Approved Decision Register (DEC-001 to DEC-024)

**Authority:** Canonical approved product/founder decisions. Revision v3.16 reference index; no approved decision has been changed by this document remediation.

This file is the concise precedence source for the implementation agent. The detailed decision register and SRS documents in the specification set provide the full context.

| ID | Approved decision | Selected baseline |
|---|---|---|
| DEC-001 | Marketplace seller/payment ownership | Retailer is contractual seller of its own products. |
| DEC-002 | Country rollout | Pakistan first, then India, then Bangladesh; architecture prepared for all. |
| DEC-003 | Payment integration | Hybrid: connected seller accounts for marketplace; approved retailer gateways for independent storefronts. |
| DEC-004 | Courier integration | Hybrid retailer-owned and platform-negotiated accounts; manual and authorized automatic selection. |
| DEC-005 | Growth capacity | Profile B: 1,000 retailers Y1; 10,000 Y3; 3 branches average; 500,000 daily transactions; 10,000 shoppers and 5,000 staff/POS concurrently; peak 100 business writes/sec. |
| DEC-006 | Hosting/data planes | Shared global control plane + country data planes; one primary cloud provider; same-country or approved-jurisdiction DR by default. |
| DEC-007 | Desktop application | Tauri v2 + Rust; Windows 11 x64 first, macOS/Linux later certified. |
| DEC-008 | Offline POS | Controlled offline; device-specific stock quota leases and conflict reconciliation. |
| DEC-009 | Accounting | Full native double-entry, accrual, perpetual inventory; moving weighted average default, configurable FIFO where approved. |
| DEC-010 | Migration | Self-service CSV/Excel + assisted + enterprise/API migration; dry run and reconciliation. |
| DEC-011 | AI inference | Hybrid; local AI on certified desktop and mobile devices; regional inference for web. |
| DEC-012 | TTS | Hybrid local-first TTS; local/system voice fallback; no silent cloud audio fallback. |
| DEC-013 | Voice languages | Pakistan: Urdu/English/Urdu-English; India: Hindi/English/Hinglish; Bangladesh: Bengali/English/Banglish; auto detect and respond in same language. |
| DEC-014 | Voice availability | Merchant operational agent on mobile/desktop; customer shopping assistant on customer app, tenant storefront and marketplace. |
| DEC-015 | AI pricing | Separate AI module, included usage, 70/90/100% alerts, prepaid packs, explicit opt-in overage and spend caps. |
| DEC-016 | AI privacy | Strict privacy by default; no raw audio/transcript retention by default; separate consent for diagnostics/training. |
| DEC-017 | AI device quality | Balanced certification; full/compact/standard tiers; provisional targets pending benchmarks. |
| DEC-018 | SaaS commercial model | Standard plans + individual modules + custom enterprise contracts; hybrid fixed/module/resource/usage pricing. |
| DEC-019 | Backend framework | Laravel 13.x/PHP baseline, API-first modular monolith. |
| DEC-020 | Cloud database | Supabase-managed PostgreSQL selected, subject to per-country region/legal validation. |
| DEC-021 | Offline databases | Flutter POS uses SQLite; Tauri desktop POS uses local PostgreSQL; sync through Laravel. |
| DEC-022 | Product media | Product image gallery; uploaded video 15-60 seconds, max 720p; YouTube embed supported with provider quality caveat. |
| DEC-023 | Product visibility | Each product has Public/Private switch. Private hidden from all public channels but remains available to authorized staff/POS/inventory/history. |
| DEC-024 | Product reviews | 1-5 star reviews, comments, moderation, sentiment and aspect analysis; sentiment never changes stars or auto-suppresses reviews. |

## Precedence rules
1. These approved decisions supersede older proposals.
2. The latest v3.5 technical blueprint supersedes earlier v3.4 documents where conflicts exist.
3. A coding agent must not silently turn an open decision into an approved fact. Use an ADR and seek owner approval.
4. Provider, region, tax/legal, pricing, exact AI model and exact hardware certification remain open unless separately approved.
