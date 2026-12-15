-- ============================================================
-- Rollback for 075_smart_pipeline_l5.sql
-- ============================================================

DROP FUNCTION IF EXISTS public.claim_lead_ai_quota(UUID, DATE, INTEGER, INTEGER);
DROP TABLE IF EXISTS lead_ai_usage_daily CASCADE;
DROP TABLE IF EXISTS lead_ai_analysis_windows CASCADE;

ALTER TABLE lead_classification_history
  DROP COLUMN IF EXISTS application_mode,
  DROP COLUMN IF EXISTS ai_confidence,
  DROP COLUMN IF EXISTS model,
  DROP COLUMN IF EXISTS provider;

DELETE FROM lead_scheduled_jobs WHERE job_type = 'analyze_lead_ai';
ALTER TABLE lead_scheduled_jobs
  DROP CONSTRAINT IF EXISTS lead_scheduled_jobs_job_type_check;
ALTER TABLE lead_scheduled_jobs
  ADD CONSTRAINT lead_scheduled_jobs_job_type_check
  CHECK (job_type IN ('create_followup', 'send_whatsapp_followup', 'followup_due_reminder'));

ALTER TABLE lead_intelligence_settings
  DROP CONSTRAINT IF EXISTS lead_intel_settings_ai_limits_check;

ALTER TABLE lead_intelligence_settings
  DROP COLUMN IF EXISTS ai_max_output_tokens,
  DROP COLUMN IF EXISTS ai_max_context_messages,
  DROP COLUMN IF EXISTS ai_monthly_limit,
  DROP COLUMN IF EXISTS ai_daily_limit,
  DROP COLUMN IF EXISTS ai_min_confidence,
  DROP COLUMN IF EXISTS ai_suggestion_only,
  DROP COLUMN IF EXISTS ai_analysis_window_minutes,
  DROP COLUMN IF EXISTS ai_classification_enabled;

ALTER TABLE deals
  DROP CONSTRAINT IF EXISTS deals_ai_confidence_check,
  DROP CONSTRAINT IF EXISTS deals_ai_analysis_status_check;

ALTER TABLE deals
  DROP COLUMN IF EXISTS ai_pending_suggestion,
  DROP COLUMN IF EXISTS ai_human_attention_required,
  DROP COLUMN IF EXISTS ai_confidence,
  DROP COLUMN IF EXISTS ai_objections,
  DROP COLUMN IF EXISTS ai_evidence,
  DROP COLUMN IF EXISTS ai_suggested_action,
  DROP COLUMN IF EXISTS ai_intent_summary,
  DROP COLUMN IF EXISTS ai_last_analyzed_at,
  DROP COLUMN IF EXISTS ai_analysis_status;

DROP INDEX IF EXISTS idx_deals_auto_open_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_deals_auto_open_unique
  ON deals(account_id, contact_id, pipeline_id)
  WHERE status = 'open' AND contact_id IS NOT NULL AND source = 'whatsapp';

ALTER TABLE deals
  DROP COLUMN IF EXISTS auto_created;
