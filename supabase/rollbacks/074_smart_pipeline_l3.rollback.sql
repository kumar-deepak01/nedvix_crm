-- ============================================================
-- Rollback for 074_smart_pipeline_l3.sql
-- Safe & non-destructive to existing deals, contacts, conversations, messages.
-- ============================================================

DROP FUNCTION IF EXISTS public.claim_lead_scheduled_jobs(INTEGER, INTEGER);

DROP TABLE IF EXISTS lead_notification_dedupe CASCADE;
DROP TABLE IF EXISTS lead_scheduled_jobs CASCADE;
DROP TABLE IF EXISTS lead_followups CASCADE;

-- Restore notifications_type_check (only if no L3 notification rows remain)
DELETE FROM notifications
WHERE type IN ('lead_hot', 'lead_followup_due', 'lead_followup_overdue', 'lead_reengaged', 'lead_no_show');

ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'unassigned_lead'));

-- Restore lead_intelligence_rules trigger_event check
DELETE FROM lead_intelligence_rules
WHERE trigger_event NOT IN ('customer_message', 'new_enquiry');

ALTER TABLE lead_intelligence_rules
  DROP CONSTRAINT IF EXISTS lead_intelligence_rules_trigger_event_check;
ALTER TABLE lead_intelligence_rules
  ADD CONSTRAINT lead_intelligence_rules_trigger_event_check
  CHECK (trigger_event IN ('customer_message', 'new_enquiry'));

ALTER TABLE lead_intelligence_settings
  DROP CONSTRAINT IF EXISTS lead_intel_settings_decay_days_check;

ALTER TABLE lead_intelligence_settings
  DROP COLUMN IF EXISTS notify_on_no_show,
  DROP COLUMN IF EXISTS notify_on_reengagement,
  DROP COLUMN IF EXISTS notify_on_followup_overdue,
  DROP COLUMN IF EXISTS notify_on_followup_due,
  DROP COLUMN IF EXISTS notify_on_hot_lead,
  DROP COLUMN IF EXISTS internal_notifications_enabled,
  DROP COLUMN IF EXISTS whatsapp_followup_stop_on_conversion,
  DROP COLUMN IF EXISTS whatsapp_followup_stop_on_reply,
  DROP COLUMN IF EXISTS whatsapp_followup_business_end_hour,
  DROP COLUMN IF EXISTS whatsapp_followup_business_start_hour,
  DROP COLUMN IF EXISTS whatsapp_followup_business_hours_only,
  DROP COLUMN IF EXISTS whatsapp_followup_min_interval_hours,
  DROP COLUMN IF EXISTS whatsapp_followup_max_attempts,
  DROP COLUMN IF EXISTS auto_whatsapp_followups_enabled,
  DROP COLUMN IF EXISTS reengagement_alerts_enabled,
  DROP COLUMN IF EXISTS decay_skip_if_pending_followup,
  DROP COLUMN IF EXISTS decay_skip_if_upcoming_appointment,
  DROP COLUMN IF EXISTS warm_to_cold_days,
  DROP COLUMN IF EXISTS hot_to_warm_days,
  DROP COLUMN IF EXISTS decay_enabled,
  DROP COLUMN IF EXISTS default_followup_due_minutes,
  DROP COLUMN IF EXISTS auto_followups_enabled;

ALTER TABLE deals
  DROP COLUMN IF EXISTS last_decay_at;
