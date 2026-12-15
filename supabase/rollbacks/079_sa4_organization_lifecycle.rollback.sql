-- ============================================================
-- 079_sa4_organization_lifecycle.rollback.sql
--
-- Safe rollback for Phase SA4 organization lifecycle.
-- Does not delete any organizations, contacts, or messages.
-- ============================================================

REVOKE ALL ON FUNCTION public.manage_organization_lifecycle(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT) FROM service_role;
DROP FUNCTION IF EXISTS public.manage_organization_lifecycle(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT);

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'contacts',
    'conversations',
    'messages',
    'api_keys',
    'webhook_endpoints',
    'quick_replies',
    'message_templates'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_tbl
    ) THEN
      EXECUTE format(
        'DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.%I;',
        v_tbl
      );
    END IF;
  END LOOP;
END $$;

-- Restore SA3 is_module_enabled() without lifecycle dependency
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

REVOKE ALL ON FUNCTION public.is_account_accessible(UUID) FROM authenticated, service_role;
DROP FUNCTION IF EXISTS public.is_account_accessible(UUID);

DROP TRIGGER IF EXISTS trg_guard_accounts_lifecycle ON public.accounts;
DROP FUNCTION IF EXISTS public.guard_accounts_lifecycle_columns();

DROP INDEX IF EXISTS idx_accounts_status_expires;

ALTER TABLE public.accounts
  DROP COLUMN IF EXISTS archive_reason,
  DROP COLUMN IF EXISTS archived_by,
  DROP COLUMN IF EXISTS archived_at,
  DROP COLUMN IF EXISTS suspension_reason,
  DROP COLUMN IF EXISTS suspended_by,
  DROP COLUMN IF EXISTS suspended_at,
  DROP COLUMN IF EXISTS status;
