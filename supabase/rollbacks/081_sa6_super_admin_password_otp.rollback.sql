-- ============================================================
-- 081_sa6_super_admin_password_otp.rollback.sql
--
-- Safe additive rollback for Phase SA6.
-- Preserves all existing CRM, account, and platform_admins data.
-- ============================================================

DROP FUNCTION IF EXISTS public.consume_platform_password_reset_token(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.verify_platform_password_reset_otp(UUID, TEXT, TEXT, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.create_platform_password_reset_challenge(UUID, TEXT, TIMESTAMPTZ, TEXT);
DROP FUNCTION IF EXISTS public.lookup_verified_platform_admin_by_email(TEXT);
DROP FUNCTION IF EXISTS public.constant_time_equal_text(TEXT, TEXT);

DROP TABLE IF EXISTS public.platform_password_reset_challenges;
