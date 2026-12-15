-- Rollback for 073_smart_pipeline_l2.sql

ALTER TABLE lead_classification_history
  DROP COLUMN IF EXISTS matched_rule_id,
  DROP COLUMN IF EXISTS matched_rule_name,
  DROP COLUMN IF EXISTS event_id,
  DROP COLUMN IF EXISTS classification_source;

DROP TABLE IF EXISTS lead_intelligence_events;
DROP TABLE IF EXISTS lead_intelligence_rules;

DROP INDEX IF EXISTS idx_deals_auto_open_unique;

ALTER TABLE lead_intelligence_settings
  DROP CONSTRAINT IF EXISTS lead_intel_settings_default_temp_check;

ALTER TABLE lead_intelligence_settings
  DROP COLUMN IF EXISTS auto_create_deals,
  DROP COLUMN IF EXISTS auto_create_pipeline_id,
  DROP COLUMN IF EXISTS auto_create_stage_id,
  DROP COLUMN IF EXISTS auto_create_default_temperature,
  DROP COLUMN IF EXISTS auto_move_stages,
  DROP COLUMN IF EXISTS auto_scoring_enabled,
  DROP COLUMN IF EXISTS respect_manual_override;