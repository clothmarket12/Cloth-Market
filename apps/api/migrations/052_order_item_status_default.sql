-- cs-10: align order_items.status with immediate-deduction reality.
-- Both checkout flows insert items as 'deducted' and restore paths set
-- 'restored'; 'reserved' and 'refunded' are never written. The enum keeps
-- both members for compatibility (dropping them needs a type rebuild).
ALTER TABLE order_items ALTER COLUMN status SET DEFAULT 'deducted';

-- Legacy rows that inherited the old default: rows were stock-deducted at
-- checkout regardless of the stored string, and the pack-list filter
-- (shipping.service.ts:599) only includes 'deducted' lines — normalizing
-- makes any such legacy rows appear on the pack list, which is the correct
-- state for stock already deducted at checkout. No-op when none exist.
UPDATE order_items SET status = 'deducted' WHERE status = 'reserved';

COMMENT ON TYPE order_item_status IS
  'Reachable states: deducted (inserted at checkout), restored (line fully returned/cancelled). reserved and refunded are legacy members never written by the API (cs-10).';
