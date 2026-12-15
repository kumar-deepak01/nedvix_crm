-- ============================================================
-- 068_calendar_booking_and_notifications.sql
--   1. Account-level Calendar Booking Preferences (overlapping & capacity)
--   2. Transactional trigger replacing rigid exclusion constraint
--   3. C3 Appointment Message Templates, Notification Rules & Delivery Logs
-- ============================================================

-- 1. Account-level Booking & Scheduling Preferences
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS calendar_allow_overlapping BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS calendar_max_simultaneous INTEGER NULL,
  ADD COLUMN IF NOT EXISTS calendar_show_overlap_warning BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE accounts
  DROP CONSTRAINT IF EXISTS accounts_calendar_max_simultaneous_check;
ALTER TABLE accounts
  ADD CONSTRAINT accounts_calendar_max_simultaneous_check
  CHECK (calendar_max_simultaneous IS NULL OR calendar_max_simultaneous >= 1);

-- 2. Replace static exclusion constraint with policy-aware transactional trigger
ALTER TABLE calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_no_double_booking;

CREATE OR REPLACE FUNCTION public.enforce_calendar_booking_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allow_overlapping BOOLEAN;
  v_max_simultaneous INTEGER;
  v_overlap_count INTEGER;
BEGIN
  -- Non-blocking, all-day, unassigned, or cancelled/no_show events never consume capacity.
  IF NEW.assigned_user_id IS NULL
     OR NEW.all_day = true
     OR NEW.blocks_availability = false
     OR NEW.status IN ('cancelled', 'no_show') THEN
    RETURN NEW;
  END IF;

  -- On UPDATE, skip if slot/assignee/blocking state did not change.
  IF TG_OP = 'UPDATE'
     AND NEW.account_id = OLD.account_id
     AND NEW.assigned_user_id IS NOT DISTINCT FROM OLD.assigned_user_id
     AND NEW.start_at = OLD.start_at
     AND NEW.end_at = OLD.end_at
     AND NEW.all_day = OLD.all_day
     AND NEW.blocks_availability = OLD.blocks_availability
     AND OLD.status NOT IN ('cancelled', 'no_show') THEN
    RETURN NEW;
  END IF;

  -- Serialize concurrent bookings for the same (account_id, assigned_user_id).
  PERFORM pg_advisory_xact_lock(
    hashtext(NEW.account_id::text || ':' || NEW.assigned_user_id::text)
  );

  SELECT calendar_allow_overlapping, calendar_max_simultaneous
  INTO v_allow_overlapping, v_max_simultaneous
  FROM accounts
  WHERE id = NEW.account_id;

  v_allow_overlapping := COALESCE(v_allow_overlapping, false);

  -- Unlimited overlapping mode: allow immediately.
  IF v_allow_overlapping AND v_max_simultaneous IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*)
  INTO v_overlap_count
  FROM calendar_events ce
  WHERE ce.account_id = NEW.account_id
    AND ce.assigned_user_id = NEW.assigned_user_id
    AND ce.id <> NEW.id
    AND ce.all_day = false
    AND ce.blocks_availability = true
    AND ce.status NOT IN ('cancelled', 'no_show')
    AND tstzrange(ce.start_at, ce.end_at, '[)') && tstzrange(NEW.start_at, NEW.end_at, '[)');

  IF NOT v_allow_overlapping AND v_overlap_count >= 1 THEN
    RAISE EXCEPTION 'Time slot conflicts with an existing appointment'
      USING ERRCODE = '23P01';
  END IF;

  IF v_allow_overlapping AND v_max_simultaneous IS NOT NULL AND v_overlap_count >= v_max_simultaneous THEN
    RAISE EXCEPTION 'Simultaneous appointment capacity (% max) reached for this time slot', v_max_simultaneous
      USING ERRCODE = '23P01';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_calendar_booking_capacity_trg ON calendar_events;
CREATE TRIGGER enforce_calendar_booking_capacity_trg
  BEFORE INSERT OR UPDATE ON calendar_events
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_calendar_booking_capacity();

-- 3. C3 Appointment Message Templates
CREATE TABLE IF NOT EXISTS appointment_message_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) > 0),
  description TEXT,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN (
    'appointment.created',
    'appointment.rescheduled',
    'appointment.cancelled',
    'appointment.meeting_link_updated',
    'appointment.completed',
    'appointment.no_show'
  )),
  event_type_id UUID REFERENCES calendar_event_types(id) ON DELETE SET NULL,
  body TEXT NOT NULL CHECK (char_length(btrim(body)) > 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_appt_templates_account_trigger
  ON appointment_message_templates(account_id, trigger_type, is_active);

ALTER TABLE appointment_message_templates ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS set_updated_at ON appointment_message_templates;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON appointment_message_templates
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS appt_templates_select ON appointment_message_templates;
CREATE POLICY appt_templates_select ON appointment_message_templates FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS appt_templates_insert ON appointment_message_templates;
CREATE POLICY appt_templates_insert ON appointment_message_templates FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS appt_templates_update ON appointment_message_templates;
CREATE POLICY appt_templates_update ON appointment_message_templates FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS appt_templates_delete ON appointment_message_templates;
CREATE POLICY appt_templates_delete ON appointment_message_templates FOR DELETE
  USING (is_account_member(account_id, 'admin'));

-- 4. C3 Appointment Notification Rules
CREATE TABLE IF NOT EXISTS appointment_notification_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN (
    'appointment.created',
    'appointment.rescheduled',
    'appointment.cancelled',
    'appointment.meeting_link_updated',
    'appointment.completed',
    'appointment.no_show'
  )),
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  default_send_on_schedule BOOLEAN NOT NULL DEFAULT true,
  template_id UUID REFERENCES appointment_message_templates(id) ON DELETE SET NULL,
  fallback_meta_template_name TEXT,
  fallback_meta_template_language TEXT DEFAULT 'en_US',
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, trigger_type)
);

ALTER TABLE appointment_notification_rules ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS set_updated_at ON appointment_notification_rules;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON appointment_notification_rules
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS appt_rules_select ON appointment_notification_rules;
CREATE POLICY appt_rules_select ON appointment_notification_rules FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS appt_rules_insert ON appointment_notification_rules;
CREATE POLICY appt_rules_insert ON appointment_notification_rules FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS appt_rules_update ON appointment_notification_rules;
CREATE POLICY appt_rules_update ON appointment_notification_rules FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS appt_rules_delete ON appointment_notification_rules;
CREATE POLICY appt_rules_delete ON appointment_notification_rules FOR DELETE
  USING (is_account_member(account_id, 'admin'));

-- 5. C3 Appointment Notification Delivery Logs (persistent idempotency + tracking)
CREATE TABLE IF NOT EXISTS appointment_notification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  trigger_type TEXT NOT NULL,
  template_id UUID REFERENCES appointment_message_templates(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'pending',
    'sending',
    'accepted',
    'sent',
    'delivered',
    'read',
    'failed',
    'blocked_window_closed',
    'blocked_disconnected',
    'blocked_missing_template',
    'blocked_invalid_recipient',
    'delivery_unknown',
    'skipped_disabled'
  )),
  whatsapp_message_id TEXT,
  message_record_id UUID REFERENCES messages(id) ON DELETE SET NULL,
  rendered_body TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  read_at TIMESTAMPTZ,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_appt_logs_account_event
  ON appointment_notification_logs(account_id, event_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_appt_logs_account_created
  ON appointment_notification_logs(account_id, created_at DESC);

ALTER TABLE appointment_notification_logs ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS set_updated_at ON appointment_notification_logs;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON appointment_notification_logs
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS appt_logs_select ON appointment_notification_logs;
CREATE POLICY appt_logs_select ON appointment_notification_logs FOR SELECT
  USING (
    is_account_member(account_id)
    AND (contact_id IS NULL OR can_access_calendar_contact(account_id, contact_id))
  );

DROP POLICY IF EXISTS appt_logs_insert ON appointment_notification_logs;
CREATE POLICY appt_logs_insert ON appointment_notification_logs FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS appt_logs_update ON appointment_notification_logs;
CREATE POLICY appt_logs_update ON appointment_notification_logs FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

-- 6. Seed default appointment template & rules idempotently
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
      E'Hi {{contact.first_name}}! 👋\n\nYour {{meeting.type}} has been successfully scheduled.\n\n📅 Date: {{meeting.date}}\n⏰ Time: {{meeting.time}}\n👤 Assigned to: {{agent.name}}\n\nWe look forward to connecting with you.\n\nRegards,\nTeam {{organization.name}}',
      true,
      true
    )
    RETURNING id INTO v_tpl_id;
  END IF;

  INSERT INTO appointment_notification_rules (
    account_id, trigger_type, is_enabled, default_send_on_schedule, template_id
  ) VALUES
    (p_account_id, 'appointment.created', true, true, v_tpl_id),
    (p_account_id, 'appointment.rescheduled', false, true, NULL),
    (p_account_id, 'appointment.cancelled', false, true, NULL),
    (p_account_id, 'appointment.meeting_link_updated', false, true, NULL),
    (p_account_id, 'appointment.completed', false, false, NULL),
    (p_account_id, 'appointment.no_show', false, false, NULL)
  ON CONFLICT (account_id, trigger_type) DO NOTHING;
END;
$$;

ALTER FUNCTION public.seed_default_appointment_notifications(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.seed_default_appointment_notifications(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seed_default_appointment_notifications(UUID) TO authenticated, service_role;
