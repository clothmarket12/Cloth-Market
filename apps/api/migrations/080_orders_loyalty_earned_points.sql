-- 080_orders_loyalty_earned_points.sql
-- SYS2-backend-api-006: persist the points EARNED by an order so reversals
-- claw back the exact count instead of reconstructing it from paisa at the
-- CURRENT earnDivisorPaisa.
--
-- Points are awarded as floor(amount / earnDivisorPaisa-at-sale-time). If the
-- tenant later changes the divisor, the old reconstruction floor(refund /
-- current divisor) claws the wrong number (divisor 100 -> 200: 10 earned but 5
-- clawed; 100 -> 50: 10 earned but 20 computed, floored at balance). 075 fixed
-- the redeemed side the same way; this is the earned-side equivalent.
--
-- Expand-only and nullable: NULL means "written before this column existed"
-- (reversals fall back to paisa / current rate). New awards always write it.
-- No index/constraint change, so the default transaction is safe.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_earned_points bigint;
