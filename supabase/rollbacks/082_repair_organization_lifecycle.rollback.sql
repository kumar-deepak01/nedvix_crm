-- ============================================================
-- 082_repair_organization_lifecycle.rollback.sql
--
-- Non-destructive rollback for 082_repair_organization_lifecycle.sql.
-- Removes only the 082 lifecycle RPC and restrictive RLS policies
-- while preserving all `accounts` lifecycle columns and customer
-- lifecycle/expiry records (no DROP COLUMN data loss).
-- ============================================================

BEGIN;

DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.messages;
DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.message_templates;
DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.quick_replies;
DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.webhook_endpoints;
DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.api_keys;
DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.conversations;
DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.contacts;

DROP FUNCTION IF EXISTS public.manage_organization_lifecycle(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT);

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
  SELECT COALESCE((
    pg_catalog.current_setting('role', true) IN ('service_role', 'postgres', 'supabase_admin')
    OR (
      pg_catalog.current_setting('role', true) = 'none'
      AND session_user IN ('postgres', 'supabase_admin')
    )
    OR public.is_account_member(p_account_id)
    OR public.is_platform_admin('admin')
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.organization_entitlements oe
    WHERE oe.account_id = p_account_id
      AND p_module = ANY(oe.locked_modules)
  ), FALSE);
$$;

ALTER FUNCTION public.is_module_enabled(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_module_enabled(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_module_enabled(UUID, TEXT) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.is_account_accessible(UUID);

-- Note: `accounts.status`, `suspended_*`, `archived_*`, `activated_at`,
-- `expires_at`, and `trg_guard_accounts_lifecycle` are intentionally
-- preserved so rolling back never strips protection or deletes lifecycle history.

COMMIT;
