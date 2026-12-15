-- ============================================================
-- 076_super_admin_foundation.sql
--
-- Phase SA1: Secure Platform Administrator & Control Center
-- foundation. Additive only; preserves all existing accounts,
-- profiles, memberships, and CRM data.
-- ============================================================

-- 1. Platform Administrators table
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_platform_admins_active_role
  ON public.platform_admins (role, is_active)
  WHERE is_active = TRUE;

ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS set_updated_at ON public.platform_admins;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.platform_admins
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 2. Platform Audit Logs table (append-only via service_role / RPCs)
CREATE TABLE IF NOT EXISTS public.platform_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  target_account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  target_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  previous_state JSONB,
  new_state JSONB,
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_platform_audit_logs_created_at
  ON public.platform_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_platform_audit_logs_admin_user
  ON public.platform_audit_logs (admin_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_platform_audit_logs_target_account
  ON public.platform_audit_logs (target_account_id, created_at DESC);

ALTER TABLE public.platform_audit_logs ENABLE ROW LEVEL SECURITY;

-- 3. Distributed Rate Limit table for privileged endpoints
CREATE TABLE IF NOT EXISTS public.platform_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  hit_count INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.platform_rate_limits ENABLE ROW LEVEL SECURITY;

-- 4. SECURITY DEFINER helper for non-recursive RLS + SQL checks
CREATE OR REPLACE FUNCTION public.is_platform_admin(p_min_role TEXT DEFAULT 'admin')
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID;
  v_role TEXT;
  v_active BOOLEAN;
  v_confirmed TIMESTAMPTZ;
  v_user_rank INTEGER;
  v_min_rank INTEGER;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT pa.role, pa.is_active, u.email_confirmed_at
    INTO v_role, v_active, v_confirmed
  FROM public.platform_admins pa
  JOIN auth.users u ON u.id = pa.user_id
  WHERE pa.user_id = v_uid;

  IF NOT FOUND OR v_active IS NOT TRUE OR v_confirmed IS NULL THEN
    RETURN FALSE;
  END IF;

  v_user_rank := CASE v_role WHEN 'owner' THEN 2 WHEN 'admin' THEN 1 ELSE 0 END;
  v_min_rank := CASE p_min_role WHEN 'owner' THEN 2 WHEN 'admin' THEN 1 ELSE 99 END;

  RETURN v_user_rank >= v_min_rank;
END;
$$;

ALTER FUNCTION public.is_platform_admin(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_platform_admin(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_platform_admin(TEXT) TO authenticated, service_role;

-- 5. RLS Policies (read-only for verified active platform admins; zero client writes)
DROP POLICY IF EXISTS "Platform admins can view platform_admins" ON public.platform_admins;
CREATE POLICY "Platform admins can view platform_admins"
  ON public.platform_admins FOR SELECT
  TO authenticated
  USING (public.is_platform_admin('admin'));

DROP POLICY IF EXISTS "Platform admins can view platform_audit_logs" ON public.platform_audit_logs;
CREATE POLICY "Platform admins can view platform_audit_logs"
  ON public.platform_audit_logs FOR SELECT
  TO authenticated
  USING (public.is_platform_admin('admin'));

-- 6. Distributed Rate Limit RPC (service_role only)
CREATE OR REPLACE FUNCTION public.check_platform_rate_limit(
  p_bucket_key TEXT,
  p_limit INTEGER,
  p_window_seconds INTEGER
)
RETURNS TABLE(allowed BOOLEAN, remaining INTEGER, reset_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_window_start TIMESTAMPTZ;
  v_hit_count INTEGER;
  v_reset_at TIMESTAMPTZ;
BEGIN
  IF p_limit <= 0 OR p_window_seconds <= 0 THEN
    RAISE EXCEPTION 'Invalid rate limit parameters';
  END IF;

  INSERT INTO public.platform_rate_limits (bucket_key, window_start, hit_count, updated_at)
  VALUES (p_bucket_key, v_now, 1, v_now)
  ON CONFLICT (bucket_key) DO UPDATE
  SET
    window_start = CASE
      WHEN public.platform_rate_limits.window_start + make_interval(secs => p_window_seconds) <= v_now
      THEN v_now
      ELSE public.platform_rate_limits.window_start
    END,
    hit_count = CASE
      WHEN public.platform_rate_limits.window_start + make_interval(secs => p_window_seconds) <= v_now
      THEN 1
      ELSE public.platform_rate_limits.hit_count + 1
    END,
    updated_at = v_now
  RETURNING
    public.platform_rate_limits.window_start,
    public.platform_rate_limits.hit_count
  INTO v_window_start, v_hit_count;

  v_reset_at := v_window_start + make_interval(secs => p_window_seconds);

  RETURN QUERY SELECT
    (v_hit_count <= p_limit),
    GREATEST(0, p_limit - v_hit_count),
    v_reset_at;
END;
$$;

ALTER FUNCTION public.check_platform_rate_limit(TEXT, INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_platform_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_platform_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

-- 7. Atomic Platform Admin Management RPC with Final-Owner Protection
CREATE OR REPLACE FUNCTION public.manage_platform_admin(
  p_actor_user_id UUID,
  p_target_user_id UUID,
  p_operation TEXT,
  p_role TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS public.platform_admins
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor public.platform_admins;
  v_existing public.platform_admins;
  v_result public.platform_admins;
  v_target_confirmed TIMESTAMPTZ;
  v_active_owners INTEGER;
  v_prev_json JSONB;
  v_new_json JSONB;
  v_action TEXT;
BEGIN
  IF p_actor_user_id IS NULL OR p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Actor and target user IDs are required' USING ERRCODE = '22023';
  END IF;

  IF p_operation NOT IN ('add', 'update_role', 'deactivate', 'reactivate') THEN
    RAISE EXCEPTION 'Invalid platform admin operation: %', p_operation USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent admin mutations to guarantee final-owner protection.
  PERFORM 1 FROM public.platform_admins FOR UPDATE;

  SELECT * INTO v_actor
  FROM public.platform_admins
  WHERE user_id = p_actor_user_id
    AND is_active = TRUE
    AND role = 'owner';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only an active platform owner can manage platform administrators' USING ERRCODE = '42501';
  END IF;

  SELECT email_confirmed_at INTO v_target_confirmed
  FROM auth.users
  WHERE id = p_target_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user does not exist in auth.users' USING ERRCODE = '22023';
  END IF;

  IF v_target_confirmed IS NULL THEN
    RAISE EXCEPTION 'Target user must have a verified email address' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
  FROM public.platform_admins
  WHERE user_id = p_target_user_id;

  IF p_operation = 'add' THEN
    IF p_role IS NULL OR p_role NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Valid platform role (owner or admin) is required' USING ERRCODE = '22023';
    END IF;
    IF FOUND THEN
      RAISE EXCEPTION 'User is already a platform administrator' USING ERRCODE = '23505';
    END IF;

    INSERT INTO public.platform_admins (user_id, role, is_active, created_by)
    VALUES (p_target_user_id, p_role, TRUE, p_actor_user_id)
    RETURNING * INTO v_result;

    v_action := 'platform_admin.added';
    v_prev_json := NULL;
    v_new_json := jsonb_build_object('user_id', v_result.user_id, 'role', v_result.role, 'is_active', v_result.is_active);

  ELSIF p_operation = 'update_role' THEN
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Platform administrator not found' USING ERRCODE = '22023';
    END IF;
    IF p_role IS NULL OR p_role NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Valid platform role (owner or admin) is required' USING ERRCODE = '22023';
    END IF;

    IF v_existing.role = 'owner' AND v_existing.is_active = TRUE AND p_role <> 'owner' THEN
      SELECT COUNT(*) INTO v_active_owners
      FROM public.platform_admins
      WHERE role = 'owner' AND is_active = TRUE;

      IF v_active_owners <= 1 THEN
        RAISE EXCEPTION 'Cannot demote the final active platform owner' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    UPDATE public.platform_admins
    SET role = p_role, updated_at = NOW()
    WHERE user_id = p_target_user_id
    RETURNING * INTO v_result;

    v_action := 'platform_admin.role_updated';
    v_prev_json := jsonb_build_object('role', v_existing.role, 'is_active', v_existing.is_active);
    v_new_json := jsonb_build_object('role', v_result.role, 'is_active', v_result.is_active);

  ELSIF p_operation = 'deactivate' THEN
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Platform administrator not found' USING ERRCODE = '22023';
    END IF;

    IF v_existing.role = 'owner' AND v_existing.is_active = TRUE THEN
      SELECT COUNT(*) INTO v_active_owners
      FROM public.platform_admins
      WHERE role = 'owner' AND is_active = TRUE;

      IF v_active_owners <= 1 THEN
        RAISE EXCEPTION 'Cannot deactivate the final active platform owner' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    UPDATE public.platform_admins
    SET is_active = FALSE, updated_at = NOW()
    WHERE user_id = p_target_user_id
    RETURNING * INTO v_result;

    v_action := 'platform_admin.deactivated';
    v_prev_json := jsonb_build_object('role', v_existing.role, 'is_active', v_existing.is_active);
    v_new_json := jsonb_build_object('role', v_result.role, 'is_active', v_result.is_active);

  ELSIF p_operation = 'reactivate' THEN
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Platform administrator not found' USING ERRCODE = '22023';
    END IF;

    UPDATE public.platform_admins
    SET is_active = TRUE, updated_at = NOW()
    WHERE user_id = p_target_user_id
    RETURNING * INTO v_result;

    v_action := 'platform_admin.reactivated';
    v_prev_json := jsonb_build_object('role', v_existing.role, 'is_active', v_existing.is_active);
    v_new_json := jsonb_build_object('role', v_result.role, 'is_active', v_result.is_active);
  END IF;

  INSERT INTO public.platform_audit_logs (
    admin_user_id,
    target_user_id,
    action,
    previous_state,
    new_state,
    request_id
  )
  VALUES (
    p_actor_user_id,
    p_target_user_id,
    v_action,
    v_prev_json,
    v_new_json,
    p_request_id
  );

  RETURN v_result;
END;
$$;

ALTER FUNCTION public.manage_platform_admin(UUID, UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.manage_platform_admin(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manage_platform_admin(UUID, UUID, TEXT, TEXT, TEXT) TO service_role;
