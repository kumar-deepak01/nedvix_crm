-- Rollback for 072_smart_pipeline_l1.sql

DROP TABLE IF EXISTS lead_classification_history;
DROP TABLE IF EXISTS lead_intelligence_settings;

DROP TRIGGER IF EXISTS deals_stamp_stage_entered_at ON deals;
DROP FUNCTION IF EXISTS public.deals_stamp_stage_entered_at();

DROP INDEX IF EXISTS idx_deals_account_pipeline_created;
DROP INDEX IF EXISTS idx_deals_account_temperature;
DROP INDEX IF EXISTS idx_deals_account_activity;

ALTER TABLE deals
  DROP CONSTRAINT IF EXISTS deals_lead_temperature_check,
  DROP CONSTRAINT IF EXISTS deals_lead_score_check,
  DROP CONSTRAINT IF EXISTS deals_classification_source_check;

ALTER TABLE deals
  DROP COLUMN IF EXISTS lead_temperature,
  DROP COLUMN IF EXISTS lead_score,
  DROP COLUMN IF EXISTS classification_reason,
  DROP COLUMN IF EXISTS classification_source,
  DROP COLUMN IF EXISTS matched_rule_name,
  DROP COLUMN IF EXISTS manual_override,
  DROP COLUMN IF EXISTS source,
  DROP COLUMN IF EXISTS last_customer_activity_at,
  DROP COLUMN IF EXISTS stage_entered_at;

ALTER TABLE pipeline_stages
  DROP CONSTRAINT IF EXISTS pipeline_stages_sla_hours_positive;

ALTER TABLE pipeline_stages
  DROP COLUMN IF EXISTS is_won,
  DROP COLUMN IF EXISTS is_lost,
  DROP COLUMN IF EXISTS sla_hours;