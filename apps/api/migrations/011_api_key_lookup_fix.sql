-- Fix ambiguous OUT-parameter/column reference in api_key_lookup (010).
CREATE OR REPLACE FUNCTION api_key_lookup(p_hash text)
RETURNS TABLE (tenant_id uuid, active boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE api_keys SET last_used_at = now() WHERE key_hash = p_hash AND api_keys.active;
  RETURN QUERY SELECT k.tenant_id, k.active FROM api_keys k WHERE k.key_hash = p_hash;
END;
$$;

REVOKE ALL ON FUNCTION api_key_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_key_lookup(text) TO clothmarket;

DELETE FROM api_keys WHERE id = '77777777-7777-4777-8777-777777777777';
