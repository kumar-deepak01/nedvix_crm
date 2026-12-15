-- ============================================================
-- 078_sa3_organization_entitlements.rollback.sql
--
-- Safe rollback for Phase SA3 organization entitlements.
-- Does not delete any customer or CRM business records.
-- ============================================================

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'pipelines',
    'deals',
    'lead_followups',
    'lead_intelligence_rules',
    'lead_intelligence_settings',
    'campaigns',
    'automations',
    'flows',
    'ai_configs',
    'ai_knowledge',
    'calendar_events',
    'calendar_event_types',
    'notifications'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = v_tbl
    ) THEN
      EXECUTE format(
        'DROP POLICY IF EXISTS "sa3_entitlement_guard" ON public.%I;',
        v_tbl
      );
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.update_organization_entitlements(UUID, UUID, TEXT[], TEXT, TEXT) FROM service_role;
DROP FUNCTION IF EXISTS public.update_organization_entitlements(UUID, UUID, TEXT[], TEXT, TEXT);

DROP POLICY IF EXISTS "Members and platform admins can view organization_entitlements" ON public.organization_entitlements;

REVOKE ALL ON FUNCTION public.is_module_enabled(UUID, TEXT) FROM authenticated, service_role;
DROP FUNCTION IF EXISTS public.is_module_enabled(UUID, TEXT);

DROP TABLE IF EXISTS public.organization_entitlements;

ALTER TABLE public.platform_admins
  DROP COLUMN IF EXISTS display_name;
