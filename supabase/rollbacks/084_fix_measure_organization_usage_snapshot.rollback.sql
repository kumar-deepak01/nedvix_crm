-- ============================================================
-- Rollback 084_fix_measure_organization_usage_snapshot.sql
--
-- Re-applies the 080_sa5_resource_monitoring.sql definition of
-- public.measure_organization_usage_snapshot(UUID, DATE) if needed.
-- ============================================================

-- Note: 080's definition used m.direction and executed_at; rolling back
-- without restoring 080 is generally not desired, but provided for
-- migration parity.
SELECT 1;
