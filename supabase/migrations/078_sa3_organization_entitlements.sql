-- ============================================================
-- 078_sa3_organization_entitlements.sql
--
-- Phase SA3:
--   1. Add optional display_name to platform_admins (e.g. Nedvix19)
--   2. Create organization_entitlements table (existing orgs keep
--      all features unlocked by default via empty locked_modules)
--   3. SECURITY DEFINER is_module_enabled() + update_organization_entitlements()
--   4. Narrow RESTRICTIVE RLS policies on module-specific tables
--      while preserving shared dependencies (contacts/inbox/auth)
--   5. Publish organization_entitlements to supabase_realtime
-- ============================================================

-- 1. Optional display name on platform_admins
ALTER TABLE public.platform_admins
  ADD COLUMN IF NOT EXISTS display_name TEXT;

-- 2. Organization Entitlements table
CREATE TABLE IF NOT EXISTS public.organization_entitlements (
  account_id UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  locked_modules TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_valid_locked_modules CHECK (
    locked_modules <@ ARRAY[
      'dashboard',
      'inbox',
      'notifications',
      'contacts',
      'calendar',
      'pipelines',
      'broadcasts',
      'automations',
      'flows',
      'agents',
      'settings'
    ]::TEXT[]
  )
);

ALTER TABLE public.organization_entitlements ENABLE ROW LEVEL SECURITY;

-- 3. Helper: check whether a module is enabled for an account
CREATE OR REPLACE FUNCTION public.is_module_enabled(
  p_account_id UUID,
  p_module TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM public.organization_entitlements oe
    WHERE oe.account_id = p_account_id
      AND p_module = ANY(oe.locked_modules)
  );
$$;

ALTER FUNCTION public.is_module_enabled(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_module_enabled(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_module_enabled(UUID, TEXT) TO authenticated, service_role;

-- 4. RLS on organization_entitlements: members can read their own, platform admins can read all.
--    Zero client INSERT/UPDATE/DELETE policies (must go through service_role RPC).
DROP POLICY IF EXISTS "Members and platform admins can view organization_entitlements" ON public.organization_entitlements;
CREATE POLICY "Members and platform admins can view organization_entitlements"
  ON public.organization_entitlements FOR SELECT
  TO authenticated
  USING (
    public.is_account_member(account_id, 'viewer')
    OR public.is_platform_admin('admin')
  );

-- 5. Atomic Super-Admin Entitlement Update RPC (service_role only)
CREATE OR REPLACE FUNCTION public.update_organization_entitlements(
  p_actor_user_id UUID,
  p_account_id UUID,
  p_locked_modules TEXT[],
  p_action TEXT DEFAULT 'entitlement.updated',
  p_request_id TEXT DEFAULT NULL
)
RETURNS public.organization_entitlements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor public.platform_admins;
  v_prev_locked TEXT[];
  v_next_locked TEXT[];
  v_row public.organization_entitlements;
BEGIN
  IF p_actor_user_id IS NULL OR p_account_id IS NULL THEN
    RAISE EXCEPTION 'Actor and account IDs are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_actor
  FROM public.platform_admins
  WHERE user_id = p_actor_user_id
    AND is_active = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active platform administrator privileges required' USING ERRCODE = '42501';
  END IF;

  -- Lock row for concurrent-safe entitlement updates
  SELECT oe.locked_modules INTO v_prev_locked
  FROM public.organization_entitlements oe
  WHERE oe.account_id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    v_prev_locked := '{}'::TEXT[];
  END IF;

  SELECT COALESCE(ARRAY_AGG(DISTINCT m ORDER BY m), '{}'::TEXT[])
  INTO v_next_locked
  FROM UNNEST(COALESCE(p_locked_modules, '{}'::TEXT[])) AS m;

  INSERT INTO public.organization_entitlements (
    account_id,
    locked_modules,
    updated_by,
    updated_at
  )
  VALUES (
    p_account_id,
    v_next_locked,
    p_actor_user_id,
    NOW()
  )
  ON CONFLICT (account_id) DO UPDATE
  SET locked_modules = EXCLUDED.locked_modules,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()
  RETURNING * INTO v_row;

  INSERT INTO public.platform_audit_logs (
    admin_user_id,
    target_account_id,
    action,
    previous_state,
    new_state,
    request_id
  )
  VALUES (
    p_actor_user_id,
    p_account_id,
    COALESCE(NULLIF(TRIM(p_action), ''), 'entitlement.updated'),
    jsonb_build_object('locked_modules', v_prev_locked),
    jsonb_build_object('locked_modules', v_next_locked),
    p_request_id
  );

  RETURN v_row;
END;
$$;

ALTER FUNCTION public.update_organization_entitlements(UUID, UUID, TEXT[], TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.update_organization_entitlements(UUID, UUID, TEXT[], TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_organization_entitlements(UUID, UUID, TEXT[], TEXT, TEXT) TO service_role;

-- 6. Narrow RESTRICTIVE RLS policies on module-specific tables
--    (Preserves shared tables like contacts/conversations/messages/profiles/accounts
--     so shared dependencies never break.)
DO $$
DECLARE
  v_spec RECORD;
BEGIN
  FOR v_spec IN
    SELECT * FROM (VALUES
      ('pipelines', 'pipelines'),
      ('deals', 'pipelines'),
      ('lead_followups', 'pipelines'),
      ('lead_intelligence_rules', 'pipelines'),
      ('lead_intelligence_settings', 'pipelines'),
      ('campaigns', 'broadcasts'),
      ('automations', 'automations'),
      ('flows', 'flows'),
      ('ai_configs', 'agents'),
      ('ai_knowledge', 'agents'),
      ('calendar_events', 'calendar'),
      ('calendar_event_types', 'calendar'),
      ('notifications', 'notifications')
    ) AS t(tbl, mod_name)
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_spec.tbl
    ) THEN
      EXECUTE format(
        'DROP POLICY IF EXISTS "sa3_entitlement_guard" ON public.%I;',
        v_spec.tbl
      );
      EXECUTE format(
        'CREATE POLICY "sa3_entitlement_guard" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (public.is_module_enabled(account_id, %L)) WITH CHECK (public.is_module_enabled(account_id, %L));',
        v_spec.tbl,
        v_spec.mod_name,
        v_spec.mod_name
      );
    END IF;
  END LOOP;
END $$;

-- 7. Publish organization_entitlements to Realtime for immediate permission sync
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'organization_entitlements'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.organization_entitlements;
    END IF;
  END IF;
END $$;
