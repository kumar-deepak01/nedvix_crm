-- ============================================================
-- 081_sa6_super_admin_password_otp.sql
--
-- Phase SA6: Brevo Email OTP Password Recovery for Platform
-- Administrators. Additive only; preserves migrations 001-080
-- and ordinary CRM user password recovery.
-- ============================================================

-- 1. Persistent OTP Challenge Storage
CREATE TABLE IF NOT EXISTS public.platform_password_reset_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  otp_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'verified', 'consumed', 'invalidated', 'locked')),
  reset_token_hash TEXT,
  reset_token_expires_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  request_ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_platform_pwd_reset_admin_created
  ON public.platform_password_reset_challenges (admin_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_platform_pwd_reset_expires
  ON public.platform_password_reset_challenges (expires_at);

ALTER TABLE public.platform_password_reset_challenges ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS set_updated_at ON public.platform_password_reset_challenges;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.platform_password_reset_challenges
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Constant-time hex/text comparison helper in SQL
CREATE OR REPLACE FUNCTION public.constant_time_equal_text(a TEXT, b TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  len_a INTEGER;
  len_b INTEGER;
  diff INTEGER := 0;
  i INTEGER;
BEGIN
  IF a IS NULL OR b IS NULL THEN
    RETURN FALSE;
  END IF;
  len_a := char_length(a);
  len_b := char_length(b);
  IF len_a <> len_b THEN
    RETURN FALSE;
  END IF;
  FOR i IN 1..len_a LOOP
    diff := diff | (ascii(substr(a, i, 1)) # ascii(substr(b, i, 1)));
  END LOOP;
  RETURN diff = 0;
END;
$$;

ALTER FUNCTION public.constant_time_equal_text(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.constant_time_equal_text(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.constant_time_equal_text(TEXT, TEXT) TO service_role;

-- 2. Verified Active Platform Admin Lookup by Email (service_role only)
CREATE OR REPLACE FUNCTION public.lookup_verified_platform_admin_by_email(
  p_email TEXT
)
RETURNS TABLE(
  user_id UUID,
  email TEXT,
  display_name TEXT,
  role TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  RETURN QUERY
  SELECT
    u.id AS user_id,
    u.email::TEXT AS email,
    COALESCE(
      NULLIF(TRIM(u.raw_user_meta_data->>'display_name'), ''),
      NULLIF(TRIM(u.raw_user_meta_data->>'full_name'), ''),
      'Platform Administrator'
    )::TEXT AS display_name,
    pa.role::TEXT AS role
  FROM auth.users u
  INNER JOIN public.platform_admins pa ON pa.user_id = u.id
  WHERE LOWER(u.email) = LOWER(TRIM(p_email))
    AND u.email_confirmed_at IS NOT NULL
    AND pa.is_active = TRUE
    AND pa.role IN ('owner', 'admin')
  LIMIT 1;
END;
$$;

ALTER FUNCTION public.lookup_verified_platform_admin_by_email(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.lookup_verified_platform_admin_by_email(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_verified_platform_admin_by_email(TEXT) TO service_role;

-- 3. Create OTP Challenge (invalidates prior open challenges + prunes stale rows)
CREATE OR REPLACE FUNCTION public.create_platform_password_reset_challenge(
  p_admin_user_id UUID,
  p_otp_hash TEXT,
  p_expires_at TIMESTAMPTZ,
  p_request_ip TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_challenge_id UUID;
BEGIN
  -- Invalidate previous pending/verified challenges for this admin
  UPDATE public.platform_password_reset_challenges
  SET status = 'invalidated',
      updated_at = NOW()
  WHERE admin_user_id = p_admin_user_id
    AND status IN ('pending', 'verified');

  -- Automatic cleanup of challenges older than 24 hours
  DELETE FROM public.platform_password_reset_challenges
  WHERE created_at < NOW() - INTERVAL '24 hours';

  INSERT INTO public.platform_password_reset_challenges (
    admin_user_id,
    otp_hash,
    expires_at,
    request_ip
  )
  VALUES (
    p_admin_user_id,
    p_otp_hash,
    p_expires_at,
    p_request_ip
  )
  RETURNING id INTO v_challenge_id;

  RETURN v_challenge_id;
END;
$$;

ALTER FUNCTION public.create_platform_password_reset_challenge(UUID, TEXT, TIMESTAMPTZ, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_platform_password_reset_challenge(UUID, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_platform_password_reset_challenge(UUID, TEXT, TIMESTAMPTZ, TEXT) TO service_role;

-- 4. Atomic Row-Locked OTP Verification
CREATE OR REPLACE FUNCTION public.verify_platform_password_reset_otp(
  p_admin_user_id UUID,
  p_otp_hash TEXT,
  p_reset_token_hash TEXT,
  p_reset_token_expires_at TIMESTAMPTZ
)
RETURNS TABLE(
  verified BOOLEAN,
  challenge_id UUID,
  reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.platform_password_reset_challenges;
  v_next_attempts INTEGER;
BEGIN
  SELECT *
  INTO v_row
  FROM public.platform_password_reset_challenges
  WHERE admin_user_id = p_admin_user_id
    AND status = 'pending'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, 'no_active_challenge'::TEXT;
    RETURN;
  END IF;

  IF v_row.expires_at <= NOW() THEN
    UPDATE public.platform_password_reset_challenges
    SET status = 'invalidated', updated_at = NOW()
    WHERE id = v_row.id;

    RETURN QUERY SELECT FALSE, v_row.id, 'expired'::TEXT;
    RETURN;
  END IF;

  IF v_row.failed_attempts >= v_row.max_attempts THEN
    UPDATE public.platform_password_reset_challenges
    SET status = 'locked', updated_at = NOW()
    WHERE id = v_row.id;

    RETURN QUERY SELECT FALSE, v_row.id, 'max_attempts_exceeded'::TEXT;
    RETURN;
  END IF;

  IF NOT public.constant_time_equal_text(v_row.otp_hash, p_otp_hash) THEN
    v_next_attempts := v_row.failed_attempts + 1;
    UPDATE public.platform_password_reset_challenges
    SET failed_attempts = v_next_attempts,
        status = CASE WHEN v_next_attempts >= v_row.max_attempts THEN 'locked' ELSE 'pending' END,
        updated_at = NOW()
    WHERE id = v_row.id;

    RETURN QUERY SELECT FALSE, v_row.id,
      CASE WHEN v_next_attempts >= v_row.max_attempts THEN 'max_attempts_exceeded' ELSE 'invalid_otp' END::TEXT;
    RETURN;
  END IF;

  UPDATE public.platform_password_reset_challenges
  SET status = 'verified',
      verified_at = NOW(),
      reset_token_hash = p_reset_token_hash,
      reset_token_expires_at = p_reset_token_expires_at,
      updated_at = NOW()
  WHERE id = v_row.id;

  RETURN QUERY SELECT TRUE, v_row.id, 'ok'::TEXT;
END;
$$;

ALTER FUNCTION public.verify_platform_password_reset_otp(UUID, TEXT, TEXT, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.verify_platform_password_reset_otp(UUID, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_platform_password_reset_otp(UUID, TEXT, TEXT, TIMESTAMPTZ) TO service_role;

-- 5. Atomic Single-Use Reset Token Consumption
CREATE OR REPLACE FUNCTION public.consume_platform_password_reset_token(
  p_challenge_id UUID,
  p_admin_user_id UUID,
  p_reset_token_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.platform_password_reset_challenges;
BEGIN
  SELECT *
  INTO v_row
  FROM public.platform_password_reset_challenges
  WHERE id = p_challenge_id
    AND admin_user_id = p_admin_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF v_row.status <> 'verified'
     OR v_row.consumed_at IS NOT NULL
     OR v_row.reset_token_expires_at IS NULL
     OR v_row.reset_token_expires_at <= NOW() THEN
    RETURN FALSE;
  END IF;

  IF NOT public.constant_time_equal_text(v_row.reset_token_hash, p_reset_token_hash) THEN
    RETURN FALSE;
  END IF;

  UPDATE public.platform_password_reset_challenges
  SET status = 'consumed',
      consumed_at = NOW(),
      updated_at = NOW()
  WHERE id = v_row.id;

  -- Invalidate any other open challenges for this admin
  UPDATE public.platform_password_reset_challenges
  SET status = 'invalidated',
      updated_at = NOW()
  WHERE admin_user_id = p_admin_user_id
    AND id <> v_row.id
    AND status IN ('pending', 'verified');

  RETURN TRUE;
END;
$$;

ALTER FUNCTION public.consume_platform_password_reset_token(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.consume_platform_password_reset_token(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_platform_password_reset_token(UUID, UUID, TEXT) TO service_role;
