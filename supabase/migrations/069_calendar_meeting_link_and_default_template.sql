-- ============================================================
-- 069_calendar_meeting_link_and_default_template.sql
--   1. Add auto_include_meeting_link preference on appointment_notification_rules
--   2. Update default template seeder for new accounts (preserves existing)
-- ============================================================

ALTER TABLE appointment_notification_rules
  ADD COLUMN IF NOT EXISTS auto_include_meeting_link BOOLEAN NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.seed_default_appointment_notifications(p_account_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tpl_id UUID;
BEGIN
  IF p_account_id IS NULL THEN
    RETURN;
  END IF;

  SELECT id INTO v_tpl_id
  FROM appointment_message_templates
  WHERE account_id = p_account_id
    AND trigger_type = 'appointment.created'
    AND is_default = true
  LIMIT 1;

  IF v_tpl_id IS NULL THEN
    INSERT INTO appointment_message_templates (
      account_id, name, description, trigger_type, body, is_active, is_default
    ) VALUES (
      p_account_id,
      'Appointment Scheduled',
      'Default confirmation sent when an appointment is scheduled.',
      'appointment.created',
      E'🎓 *{{meeting.type}} Confirmed*\n\nHi {{contact.first_name}}! 👋\n\nYour {{meeting.type}} with *{{organization.name}}* has been successfully scheduled.\n\n━━━━━━━━━━━━━━━━━━\n📅 *Date:* {{meeting.date}}\n⏰ *Time:* {{meeting.time}} – {{meeting.end_time}} ({{meeting.timezone}})\n⏳ *Duration:* {{meeting.duration}}\n👤 *Assigned to:* {{agent.name}}\n{{meeting.link_section}}\n━━━━━━━━━━━━━━━━━━\n\nWe look forward to connecting with you!\n\n*Team {{organization.name}}*',
      true,
      true
    )
    RETURNING id INTO v_tpl_id;
  END IF;

  INSERT INTO appointment_notification_rules (
    account_id, trigger_type, is_enabled, default_send_on_schedule, template_id, auto_include_meeting_link
  ) VALUES
    (p_account_id, 'appointment.created', true, true, v_tpl_id, true),
    (p_account_id, 'appointment.rescheduled', false, true, NULL, true),
    (p_account_id, 'appointment.cancelled', false, true, NULL, false),
    (p_account_id, 'appointment.meeting_link_updated', false, true, NULL, true),
    (p_account_id, 'appointment.completed', false, false, NULL, false),
    (p_account_id, 'appointment.no_show', false, false, NULL, false)
  ON CONFLICT (account_id, trigger_type) DO NOTHING;
END;
$$;

ALTER FUNCTION public.seed_default_appointment_notifications(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.seed_default_appointment_notifications(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seed_default_appointment_notifications(UUID) TO authenticated, service_role;
