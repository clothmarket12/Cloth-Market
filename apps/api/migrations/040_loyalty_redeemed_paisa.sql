-- 040_loyalty_redeemed_paisa.sql
-- loy-01 (Phase 1 item 1.20): track the paisa value of loyalty points
-- redeemed at checkout so reversal paths (cancel / void / full return) can
-- credit the points back idempotently. The redemption ledger entry is keyed
-- by cartId (which is gone after checkout), so the order row is the durable
-- linkage.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_redeemed_paisa bigint NOT NULL DEFAULT 0;
