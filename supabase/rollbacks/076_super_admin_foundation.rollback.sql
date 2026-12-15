-- ============================================================
-- 076_super_admin_foundation.rollback.sql
--
-- Safe rollback for Phase SA1 Super Admin foundation.
-- Does not touch existing accounts, profiles, or CRM tables.
-- ============================================================

REVOKE ALL ON FUNCTION public.manage_platform_admin(UUID, UUID, TEXT, TEXT, TEXT) FROM service_role;
DROP FUNCTION IF EXISTS public.manage_platform_admin(UUID, UUID, TEXT, TEXT, TEXT);

REVOKE ALL ON FUNCTION public.check_platform_rate_limit(TEXT, INTEGER, INTEGER) FROM service_role;
DROP FUNCTION IF EXISTS public.check_platform_rate_limit(TEXT, INTEGER, INTEGER);

DROP POLICY IF EXISTS "Platform admins can view platform_audit_logs" ON public.platform_audit_logs;
DROP POLICY IF EXISTS "Platform admins can view platform_admins" ON public.platform_admins;

REVOKE ALL ON FUNCTION public.is_platform_admin(TEXT) FROM authenticated, service_role;
DROP FUNCTION IF EXISTS public.is_platform_admin(TEXT);

DROP TABLE IF EXISTS public.platform_rate_limits;
DROP TABLE IF EXISTS public.platform_audit_logs;
DROP TRIGGER IF EXISTS set_updated_at ON public.platform_admins;
DROP TABLE IF EXISTS public.platform_admins;
