-- ============================================================
-- 080_sa5_resource_monitoring.rollback.sql
--
-- Safe additive rollback for Phase SA5.
-- Preserves all existing CRM, account, media, and audit data.
-- ============================================================

DROP FUNCTION IF EXISTS public.measure_organization_usage_snapshot(UUID, DATE);
DROP FUNCTION IF EXISTS public.measure_unattributed_storage_and_db_size();
DROP FUNCTION IF EXISTS public.prune_old_usage_snapshots();
DROP FUNCTION IF EXISTS public.release_monitoring_lock(TEXT, BOOLEAN, TEXT);
DROP FUNCTION IF EXISTS public.acquire_monitoring_lock(TEXT, INTEGER);

DROP TABLE IF EXISTS public.platform_infrastructure_snapshots;
DROP TABLE IF EXISTS public.organization_usage_snapshots;
DROP TABLE IF EXISTS public.platform_monitoring_config;
