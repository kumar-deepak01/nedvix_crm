-- ============================================================
-- Rollback 086_pipeline_default_selection.sql
-- ============================================================

BEGIN;

ALTER TABLE public.lead_intelligence_settings
  DROP COLUMN IF EXISTS default_pipeline_id;

COMMIT;
