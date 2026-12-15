-- ============================================================
-- 066_calendar.sql — Phase C1 Core Calendar
-- Additive, tenant-isolated, chat-lock aware, and double-booking safe.
-- ============================================================

-- Required for EXCLUDE USING gist combining UUID (=) and tstzrange (&&).
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 1. Calendar Event Types (per-account, seeded with 11 defaults)
CREATE TABLE IF NOT EXISTS calendar_event_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#6366f1',
  icon TEXT NOT NULL DEFAULT 'calendar',
  default_duration_minutes INTEGER NOT NULL DEFAULT 30
    CHECK (default_duration_minutes BETWEEN 5 AND 1440),
  blocks_availability BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_system BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_calendar_event_types_account
  ON calendar_event_types(account_id, is_active, sort_order);

ALTER TABLE calendar_event_types ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS set_updated_at ON calendar_event_types;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON calendar_event_types
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP POLICY IF EXISTS calendar_event_types_select ON calendar_event_types;
CREATE POLICY calendar_event_types_select ON calendar_event_types FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS calendar_event_types_insert ON calendar_event_types;
CREATE POLICY calendar_event_types_insert ON calendar_event_types FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS calendar_event_types_update ON calendar_event_types;
CREATE POLICY calendar_event_types_update ON calendar_event_types FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS calendar_event_types_delete ON calendar_event_types;
CREATE POLICY calendar_event_types_delete ON calendar_event_types FOR DELETE
  USING (is_account_member(account_id, 'admin') AND is_system = false);

-- Idempotent default event-type seeder for an account.
CREATE OR REPLACE FUNCTION public.seed_default_calendar_event_types(p_account_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_account_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO calendar_event_types (
    account_id, slug, name, color, icon, default_duration_minutes,
    blocks_availability, is_active, is_system, sort_order
  ) VALUES
    (p_account_id, 'appointment',         'Appointment',         '#3b82f6', 'calendar-check',  30, true,  true, true, 1),
    (p_account_id, 'demo_class',          'Demo Class',          '#8b5cf6', 'presentation',    45, true,  true, true, 2),
    (p_account_id, 'counselling_session', 'Counselling Session', '#10b981', 'heart-handshake', 45, true,  true, true, 3),
    (p_account_id, 'follow_up_call',      'Follow-up Call',      '#f59e0b', 'phone-call',      15, true,  true, true, 4),
    (p_account_id, 'client_meeting',      'Client Meeting',      '#06b6d4', 'users',           30, true,  true, true, 5),
    (p_account_id, 'online_meeting',      'Online Meeting',      '#6366f1', 'video',           30, true,  true, true, 6),
    (p_account_id, 'offline_meeting',     'Offline Meeting',     '#ec4899', 'map-pin',         60, true,  true, true, 7),
    (p_account_id, 'sales_meeting',       'Sales Meeting',       '#f97316', 'briefcase',       30, true,  true, true, 8),
    (p_account_id, 'payment_reminder',    'Payment Reminder',    '#ef4444', 'credit-card',     15, false, true, true, 9),
    (p_account_id, 'support_session',     'Support Session',     '#14b8a6', 'life-buoy',       30, true,  true, true, 10),
    (p_account_id, 'custom_event',        'Custom Event',        '#64748b', 'sparkles',        30, false, true, true, 11)
  ON CONFLICT (account_id, slug) DO NOTHING;
END;
$$;

ALTER FUNCTION public.seed_default_calendar_event_types(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.seed_default_calendar_event_types(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seed_default_calendar_event_types(UUID) TO authenticated, service_role;

-- 2. Calendar Events
CREATE TABLE IF NOT EXISTS calendar_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  event_type_id UUID REFERENCES calendar_event_types(id) ON DELETE SET NULL,
  event_type_slug TEXT NOT NULL DEFAULT 'appointment',
  title TEXT NOT NULL CHECK (char_length(btrim(title)) > 0),
  description TEXT,
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  all_day BOOLEAN NOT NULL DEFAULT false,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN (
    'scheduled',
    'pending_confirmation',
    'confirmed',
    'in_progress',
    'completed',
    'cancelled',
    'no_show'
  )),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN (
    'low',
    'normal',
    'high',
    'urgent'
  )),
  blocks_availability BOOLEAN NOT NULL DEFAULT true,
  assigned_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES deals(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  meeting_mode TEXT NOT NULL DEFAULT 'online' CHECK (meeting_mode IN ('online', 'offline', 'phone')),
  meeting_link TEXT,
  location TEXT,
  notes TEXT,
  cancellation_reason TEXT,
  cancelled_at TIMESTAMPTZ,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT calendar_events_valid_range CHECK (end_at > start_at)
);

-- Double-booking exclusion constraint:
-- Half-open [start_at, end_at) allows back-to-back appointments at exact boundaries.
-- Unassigned events, all-day events, non-blocking event types (e.g. reminders),
-- and cancelled/no_show events do not block availability.
ALTER TABLE calendar_events
  DROP CONSTRAINT IF EXISTS calendar_events_no_double_booking;
ALTER TABLE calendar_events
  ADD CONSTRAINT calendar_events_no_double_booking
  EXCLUDE USING gist (
    account_id WITH =,
    assigned_user_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  )
  WHERE (
    assigned_user_id IS NOT NULL
    AND all_day = false
    AND blocks_availability = true
    AND status NOT IN ('cancelled', 'no_show')
  );

CREATE INDEX IF NOT EXISTS idx_calendar_events_account_range
  ON calendar_events(account_id, start_at, end_at);

CREATE INDEX IF NOT EXISTS idx_calendar_events_assigned_range
  ON calendar_events(account_id, assigned_user_id, start_at, end_at);

CREATE INDEX IF NOT EXISTS idx_calendar_events_contact
  ON calendar_events(account_id, contact_id)
  WHERE contact_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_calendar_events_deal
  ON calendar_events(account_id, deal_id)
  WHERE deal_id IS NOT NULL;

ALTER TABLE calendar_events ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS set_updated_at ON calendar_events;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON calendar_events
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Helper: role & chat-lock aware event access check.
CREATE OR REPLACE FUNCTION public.can_access_calendar_event(
  p_account_id UUID,
  p_assigned_user_id UUID,
  p_created_by UUID,
  p_conversation_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role account_role_enum;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT p.account_role
  INTO v_role
  FROM profiles p
  WHERE p.user_id = auth.uid()
    AND p.account_id = p_account_id;

  IF v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_role IN ('owner', 'admin', 'viewer') THEN
    RETURN TRUE;
  END IF;

  -- Agent: must own or be assigned to the event, and if linked to a
  -- conversation must pass chat-lock visibility.
  IF p_conversation_id IS NOT NULL AND NOT can_access_conversation(p_conversation_id) THEN
    RETURN FALSE;
  END IF;

  RETURN p_assigned_user_id = auth.uid() OR p_created_by = auth.uid();
END;
$$;

ALTER FUNCTION public.can_access_calendar_event(UUID, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.can_access_calendar_event(UUID, UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_calendar_event(UUID, UUID, UUID, UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS calendar_events_select ON calendar_events;
CREATE POLICY calendar_events_select ON calendar_events FOR SELECT
  USING (
    can_access_calendar_event(account_id, assigned_user_id, created_by, conversation_id)
  );

DROP POLICY IF EXISTS calendar_events_insert ON calendar_events;
CREATE POLICY calendar_events_insert ON calendar_events FOR INSERT
  WITH CHECK (
    is_account_member(account_id, 'admin')
    OR (
      is_account_member(account_id, 'agent')
      AND (assigned_user_id IS NULL OR assigned_user_id = auth.uid())
      AND (created_by IS NULL OR created_by = auth.uid())
      AND (conversation_id IS NULL OR can_access_conversation(conversation_id))
    )
  );

DROP POLICY IF EXISTS calendar_events_update ON calendar_events;
CREATE POLICY calendar_events_update ON calendar_events FOR UPDATE
  USING (
    is_account_member(account_id, 'admin')
    OR (
      is_account_member(account_id, 'agent')
      AND can_access_calendar_event(account_id, assigned_user_id, created_by, conversation_id)
    )
  )
  WITH CHECK (
    is_account_member(account_id, 'admin')
    OR (
      is_account_member(account_id, 'agent')
      AND (assigned_user_id IS NULL OR assigned_user_id = auth.uid())
      AND (conversation_id IS NULL OR can_access_conversation(conversation_id))
    )
  );

DROP POLICY IF EXISTS calendar_events_delete ON calendar_events;
CREATE POLICY calendar_events_delete ON calendar_events FOR DELETE
  USING (
    is_account_member(account_id, 'admin')
    OR (
      is_account_member(account_id, 'agent')
      AND can_access_calendar_event(account_id, assigned_user_id, created_by, conversation_id)
    )
  );

-- 3. Calendar Event History (append-only audit log)
CREATE TABLE IF NOT EXISTS calendar_event_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  changes JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_calendar_event_history_event
  ON calendar_event_history(event_id, created_at DESC);

ALTER TABLE calendar_event_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS calendar_event_history_select ON calendar_event_history;
CREATE POLICY calendar_event_history_select ON calendar_event_history FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM calendar_events ce
      WHERE ce.id = calendar_event_history.event_id
        AND can_access_calendar_event(ce.account_id, ce.assigned_user_id, ce.created_by, ce.conversation_id)
    )
  );

DROP POLICY IF EXISTS calendar_event_history_insert ON calendar_event_history;
CREATE POLICY calendar_event_history_insert ON calendar_event_history FOR INSERT
  WITH CHECK (
    is_account_member(account_id, 'agent')
    AND EXISTS (
      SELECT 1 FROM calendar_events ce
      WHERE ce.id = calendar_event_history.event_id
        AND ce.account_id = calendar_event_history.account_id
    )
  );

-- 4. Update redeem_invitation to guard calendar_events before deleting old account.
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_coexistence_connections WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_connection_backups WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_history_sync_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_coexistence_oauth_states WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM calendar_events WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;
