-- ARCH-013: align normalize_pk_phone with the shared normalizePhone contract
-- (packages/shared/src/contracts.ts). The 023 branch tested the trimmed raw
-- input against '^\+[0-9]{10,15}$', so the SQL function diverged from the
-- TypeScript canonicalizer whenever the trimmed raw input did not already
-- match that shape (function-level divergence — current call paths
-- TS-normalize before the SQL call, so this is parity + defense-in-depth,
-- not a demonstrated live-flow miss). Function replace only.
CREATE OR REPLACE FUNCTION normalize_pk_phone(p_phone text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_digits text;
BEGIN
  IF p_phone IS NULL THEN
    RETURN '';
  END IF;
  IF trim(p_phone) ~ '[a-zA-Z]' THEN
    RETURN trim(p_phone);
  END IF;
  v_digits := regexp_replace(trim(p_phone), '[^0-9]', '', 'g');
  IF v_digits ~ '^00923[0-9]{9}$' THEN
    RETURN '0' || substring(v_digits FROM 5);
  ELSIF v_digits ~ '^923[0-9]{9}$' THEN
    RETURN '0' || substring(v_digits FROM 3);
  ELSIF v_digits ~ '^03[0-9]{9}$' THEN
    RETURN v_digits;
  ELSIF v_digits ~ '^3[0-9]{9}$' THEN
    RETURN '0' || v_digits;
  ELSIF trim(p_phone) LIKE '+%' AND v_digits ~ '^[0-9]{10,15}$' THEN
    RETURN '+' || v_digits;
  END IF;
  RETURN trim(p_phone);
END;
$$;
GRANT EXECUTE ON FUNCTION normalize_pk_phone(text) TO clothmarket;
