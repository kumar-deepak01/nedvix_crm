-- ============================================================
-- 086_pipeline_default_selection.sql
--
-- Adds independent organization-wide default viewing pipeline
-- selection (`default_pipeline_id`) to `lead_intelligence_settings`,
-- decoupled from `auto_create_pipeline_id` / `auto_create_stage_id`.
--
-- Preserves all existing organization settings, automatic lead
-- routing, RLS policies, and existing deals.
-- ============================================================

BEGIN;

ALTER TABLE public.lead_intelligence_settings
  ADD COLUMN IF NOT EXISTS default_pipeline_id UUID
  REFERENCES public.pipelines(id) ON DELETE SET NULL;

-- Safely initialize default_pipeline_id for existing rows without
-- modifying auto_create_pipeline_id or auto_create_stage_id.
UPDATE public.lead_intelligence_settings s
SET default_pipeline_id = COALESCE(
  s.auto_create_pipeline_id,
  (
    SELECT p.id
    FROM public.pipelines p
    WHERE p.account_id = s.account_id
    ORDER BY p.created_at ASC
    LIMIT 1
  )
)
WHERE s.default_pipeline_id IS NULL;

COMMIT;
