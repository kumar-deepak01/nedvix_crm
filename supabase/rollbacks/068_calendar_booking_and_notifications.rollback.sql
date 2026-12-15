-- ============================================================
-- 068_calendar_booking_and_notifications.rollback.sql
-- ============================================================

DROP FUNCTION IF EXISTS public.seed_default_appointment_notifications(UUID);

DROP POLICY IF EXISTS appt_logs_update ON appointment_notification_logs;
DROP POLICY IF EXISTS appt_logs_insert ON appointment_notification_logs;
DROP POLICY IF EXISTS appt_logs_select ON appointment_notification_logs;
DROP TABLE IF EXISTS appointment_notification_logs;

DROP POLICY IF EXISTS appt_rules_delete ON appointment_notification_rules;
DROP POLICY IF EXISTS appt_rules_update ON appointment_notification_rules;
DROP POLICY IF EXISTS appt_rules_insert ON appointment_notification_rules;
DROP POLICY IF EXISTS appt_rules_select ON appointment_notification_rules;
DROP TABLE IF EXISTS appointment_notification_rules;

DROP POLICY IF EXISTS appt_templates_delete ON appointment_message_templates;
DROP POLICY IF EXISTS appt_templates_update ON appointment_message_templates;
DROP POLICY IF EXISTS appt_templates_insert ON appointment_message_templates;
DROP POLICY IF EXISTS appt_templates_select ON appointment_message_templates;
DROP TABLE IF EXISTS appointment_message_templates;

DROP TRIGGER IF EXISTS enforce_calendar_booking_capacity_trg ON calendar_events;
DROP FUNCTION IF EXISTS public.enforce_calendar_booking_capacity();

ALTER TABLE accounts
  DROP CONSTRAINT IF EXISTS accounts_calendar_max_simultaneous_check;
ALTER TABLE accounts
  DROP COLUMN IF EXISTS calendar_show_overlap_warning,
  DROP COLUMN IF EXISTS calendar_max_simultaneous,
  DROP COLUMN IF EXISTS calendar_allow_overlapping;
