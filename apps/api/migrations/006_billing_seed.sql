-- Dev seed: plan catalogue (fixed UUIDs shared with the code, PLAN_IDS).
INSERT INTO plans (id, name, monthly_price_paisa, yearly_price_paisa, limits, commission_bps, active)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'Free Trial', 0, 0, '{"products":50,"staff":1}', 300, true),
  ('10000000-0000-4000-8000-000000000002', 'Starter', 300000, 2900000, '{"products":500,"staff":3}', 250, true),
  ('10000000-0000-4000-8000-000000000003', 'Growth', 800000, 7700000, '{"products":2000,"staff":10}', 150, true),
  ('10000000-0000-4000-8000-000000000004', 'Pro', 2000000, 19200000, '{"products":10000,"staff":50}', 0, true)
ON CONFLICT (id) DO NOTHING;
