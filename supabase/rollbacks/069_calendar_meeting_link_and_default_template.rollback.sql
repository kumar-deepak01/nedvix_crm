-- ============================================================
-- 069_calendar_meeting_link_and_default_template.rollback.sql
-- ============================================================

ALTER TABLE appointment_notification_rules
  DROP COLUMN IF EXISTS auto_include_meeting_link;
