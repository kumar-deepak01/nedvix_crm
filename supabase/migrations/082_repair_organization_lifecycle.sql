-- ============================================================
-- 082_repair_organization_lifecycle.sql
--
-- Atomic, idempotent corrective migration for Phase SA4 lifecycle.
-- Fixes:
--   1. `guard_accounts_lifecycle_columns()` is SECURITY INVOKER
--      (so CURRENT_ROLE reflects the real caller, never postgres
--      unless invoked inside a trusted SECURITY DEFINER RPC) and
--      removes the unsafe null-uid bypass.
--   2. `is_account_accessible()` and `is_module_enabled()` enforce
--      caller membership/admin isolation (using the role GUC, not
--      CURRENT_ROLE) so authenticated users cannot probe other
--      organizations' lifecycle/entitlements.
--   3. `sa4_lifecycle_guard` on `public.messages` joins via
--      `conversations.account_id` and the generic loop verifies
--      `account_id` exists on every target table.
-- ============================================================

BEGIN;

-- 1. Idempotently add lifecycle columns to public.accounts
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS suspended_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS suspension_reason TEXT,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.accounts'::regclass
      AND conname = 'accounts_status_check'
  ) THEN
    ALTER TABLE public.accounts
      ADD CONSTRAINT accounts_status_check
      CHECK (status IN ('active', 'suspended', 'archived'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_accounts_status_expires
  ON public.accounts (status, expires_at);

-- 2. SECURITY INVOKER trigger: CURRENT_ROLE is the actual caller's role.
--    Ordinary authenticated/anon sessions can NEVER impersonate
--    service_role, postgres, or supabase_admin.
CREATE OR REPLACE FUNCTION public.guard_accounts_lifecycle_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF CURRENT_ROLE IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
     OR NEW.activated_at IS DISTINCT FROM OLD.activated_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at
     OR NEW.suspended_by IS DISTINCT FROM OLD.suspended_by
     OR NEW.suspension_reason IS DISTINCT FROM OLD.suspension_reason
     OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
     OR NEW.archived_by IS DISTINCT FROM OLD.archived_by
     OR NEW.archive_reason IS DISTINCT FROM OLD.archive_reason THEN
    RAISE EXCEPTION 'Only platform administrators can modify organization lifecycle or expiry'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.guard_accounts_lifecycle_columns() OWNER TO postgres;

DROP TRIGGER IF EXISTS trg_guard_accounts_lifecycle ON public.accounts;
CREATE TRIGGER trg_guard_accounts_lifecycle
  BEFORE UPDATE ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.guard_accounts_lifecycle_columns();

-- 3. Authoritative SQL helper with cross-tenant isolation
CREATE OR REPLACE FUNCTION public.is_account_accessible(p_account_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE((
    -- The role GUC reflects SET ROLE (including PostgREST impersonation),
    -- not the effective owner of this SECURITY DEFINER function.
    pg_catalog.current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin')
    OR (
      pg_catalog.current_setting('role', true) = 'none'
      AND session_user IN ('postgres', 'supabase_admin')
    )
    OR public.is_account_member(p_account_id)
    OR public.is_platform_admin('admin')
  )
  AND EXISTS (
    SELECT 1
    FROM public.accounts a
    WHERE a.id = p_account_id
      AND a.status = 'active'
      AND (a.activated_at IS NULL OR a.activated_at <= NOW())
      AND (a.expires_at IS NULL OR a.expires_at > NOW())
  ), FALSE);
$$;

ALTER FUNCTION public.is_account_accessible(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_account_accessible(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_account_accessible(UUID) TO authenticated, service_role;

-- 4. Update is_module_enabled() with lifecycle + cross-tenant isolation
CREATE OR REPLACE FUNCTION public.is_module_enabled(
  p_account_id UUID,
  p_module TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT public.is_account_accessible(p_account_id)
    AND NOT EXISTS (
      SELECT 1
      FROM public.organization_entitlements oe
      WHERE oe.account_id = p_account_id
        AND p_module = ANY(oe.locked_modules)
    );
$$;

ALTER FUNCTION public.is_module_enabled(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_module_enabled(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_module_enabled(UUID, TEXT) TO authenticated, service_role;

-- 5. Restrictive RLS lifecycle guard on direct account_id CRM tables
--    Verifies BOTH table existence AND account_id column existence.
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'contacts',
    'conversations',
    'api_keys',
    'webhook_endpoints',
    'quick_replies',
    'message_templates'
  ]
  LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = v_tbl
        AND column_name = 'account_id'
    ) THEN
      EXECUTE format(
        'DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.%I;',
        v_tbl
      );
      EXECUTE format(
        'CREATE POLICY "sa4_lifecycle_guard" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (public.is_account_accessible(account_id)) WITH CHECK (public.is_account_accessible(account_id));',
        v_tbl
      );
    END IF;
  END LOOP;
END $$;

-- 5b. Restrictive RLS lifecycle guard on public.messages (scoped via conversations)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'messages'
      AND column_name = 'conversation_id'
  ) THEN
    DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.messages;
    CREATE POLICY "sa4_lifecycle_guard" ON public.messages
      AS RESTRICTIVE
      FOR ALL
      TO authenticated
      USING (
        EXISTS (
          SELECT 1
          FROM public.conversations c
          WHERE c.id = messages.conversation_id
            AND public.is_account_accessible(c.account_id)
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1
          FROM public.conversations c
          WHERE c.id = messages.conversation_id
            AND public.is_account_accessible(c.account_id)
        )
      );
  END IF;
END $$;

-- 6. Publish public.accounts to supabase_realtime for immediate status sync
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'accounts'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.accounts;
    END IF;
  END IF;
END $$;

-- 7. Atomic Platform Lifecycle Management RPC (service_role only)
CREATE OR REPLACE FUNCTION public.manage_organization_lifecycle(
  p_actor_user_id UUID,
  p_account_id UUID,
  p_operation TEXT,
  p_reason TEXT DEFAULT NULL,
  p_expires_at TIMESTAMPTZ DEFAULT NULL,
  p_extend_days INTEGER DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS public.accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_actor public.platform_admins;
  v_acc public.accounts;
  v_updated public.accounts;
  v_prev_json JSONB;
  v_new_json JSONB;
  v_action TEXT;
  v_next_expiry TIMESTAMPTZ;
BEGIN
  IF p_actor_user_id IS NULL OR p_account_id IS NULL THEN
    RAISE EXCEPTION 'Actor and account IDs are required' USING ERRCODE = '22023';
  END IF;

  IF p_operation NOT IN (
    'suspend',
    'reactivate',
    'archive',
    'restore',
    'set_expiry',
    'extend_expiry',
    'clear_expiry'
  ) THEN
    RAISE EXCEPTION 'Invalid lifecycle operation: %', p_operation USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_actor
  FROM public.platform_admins
  WHERE user_id = p_actor_user_id
    AND is_active = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active platform administrator privileges required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_acc
  FROM public.accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = '22023';
  END IF;

  v_prev_json := jsonb_build_object(
    'status', v_acc.status,
    'expires_at', v_acc.expires_at,
    'suspended_at', v_acc.suspended_at,
    'archived_at', v_acc.archived_at
  );

  IF p_operation = 'suspend' THEN
    UPDATE public.accounts
    SET status = 'suspended',
        suspended_at = NOW(),
        suspended_by = p_actor_user_id,
        suspension_reason = NULLIF(TRIM(p_reason), ''),
        updated_at = NOW()
    WHERE id = p_account_id
    RETURNING * INTO v_updated;
    v_action := 'organization.suspended';

  ELSIF p_operation = 'reactivate' THEN
    UPDATE public.accounts
    SET status = 'active',
        suspended_at = NULL,
        suspended_by = NULL,
        suspension_reason = NULL,
        updated_at = NOW()
    WHERE id = p_account_id
    RETURNING * INTO v_updated;
    v_action := 'organization.reactivated';

  ELSIF p_operation = 'archive' THEN
    UPDATE public.accounts
    SET status = 'archived',
        archived_at = NOW(),
        archived_by = p_actor_user_id,
        archive_reason = NULLIF(TRIM(p_reason), ''),
        updated_at = NOW()
    WHERE id = p_account_id
    RETURNING * INTO v_updated;
    v_action := 'organization.archived';

  ELSIF p_operation = 'restore' THEN
    UPDATE public.accounts
    SET status = 'active',
        archived_at = NULL,
        archived_by = NULL,
        archive_reason = NULL,
        suspended_at = NULL,
        suspended_by = NULL,
        suspension_reason = NULL,
        updated_at = NOW()
    WHERE id = p_account_id
    RETURNING * INTO v_updated;
    v_action := 'organization.restored';

  ELSIF p_operation = 'set_expiry' THEN
    IF p_expires_at IS NULL THEN
      RAISE EXCEPTION 'Expiry timestamp is required' USING ERRCODE = '22023';
    END IF;
    UPDATE public.accounts
    SET expires_at = p_expires_at,
        updated_at = NOW()
    WHERE id = p_account_id
    RETURNING * INTO v_updated;
    v_action := 'organization.expiry_updated';

  ELSIF p_operation = 'extend_expiry' THEN
    IF p_extend_days IS NULL OR p_extend_days <= 0 OR p_extend_days > 3650 THEN
      RAISE EXCEPTION 'Extension days must be between 1 and 3650' USING ERRCODE = '22023';
    END IF;
    v_next_expiry := GREATEST(COALESCE(v_acc.expires_at, NOW()), NOW()) + make_interval(days => p_extend_days);
    UPDATE public.accounts
    SET expires_at = v_next_expiry,
        updated_at = NOW()
    WHERE id = p_account_id
    RETURNING * INTO v_updated;
    v_action := 'organization.expiry_extended';

  ELSIF p_operation = 'clear_expiry' THEN
    UPDATE public.accounts
    SET expires_at = NULL,
        updated_at = NOW()
    WHERE id = p_account_id
    RETURNING * INTO v_updated;
    v_action := 'organization.expiry_cleared';
  END IF;

  v_new_json := jsonb_build_object(
    'status', v_updated.status,
    'expires_at', v_updated.expires_at,
    'suspended_at', v_updated.suspended_at,
    'archived_at', v_updated.archived_at,
    'reason', NULLIF(TRIM(p_reason), '')
  );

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
    v_action,
    v_prev_json,
    v_new_json,
    p_request_id
  );

  RETURN v_updated;
END;
$$;

ALTER FUNCTION public.manage_organization_lifecycle(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.manage_organization_lifecycle(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manage_organization_lifecycle(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT) TO service_role;

COMMIT;
