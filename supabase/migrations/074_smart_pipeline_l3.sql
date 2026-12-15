-- ============================================================
-- 074_smart_pipeline_l3.sql — Smart Pipeline L3
-- Smart Follow-ups, Event Automation, Lead Aging/Decay & Cron Jobs
-- Additive & backward-compatible. Reuses 072 & 073.
-- ============================================================

-- 1. Extend deals with last_decay_at for aging/decay auditability
ALTER TABLE deals
  ADD COLUMN IF NOT EXISTS last_decay_at TIMESTAMPTZ NULL;

-- 2. Extend lead_intelligence_settings with L3 controls
--    All outbound / automatic mutations default to safe values (WA messaging OFF).
ALTER TABLE lead_intelligence_settings
  ADD COLUMN IF NOT EXISTS auto_followups_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS default_followup_due_minutes INTEGER NOT NULL DEFAULT 1440,
  ADD COLUMN IF NOT EXISTS decay_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hot_to_warm_days INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS warm_to_cold_days INTEGER NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS decay_skip_if_upcoming_appointment BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS decay_skip_if_pending_followup BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS reengagement_alerts_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS auto_whatsapp_followups_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS whatsapp_followup_max_attempts INTEGER NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS whatsapp_followup_min_interval_hours INTEGER NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS whatsapp_followup_business_hours_only BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS whatsapp_followup_business_start_hour INTEGER NOT NULL DEFAULT 9,
  ADD COLUMN IF NOT EXISTS whatsapp_followup_business_end_hour INTEGER NOT NULL DEFAULT 19,
  ADD COLUMN IF NOT EXISTS whatsapp_followup_stop_on_reply BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS whatsapp_followup_stop_on_conversion BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS internal_notifications_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_on_hot_lead BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_on_followup_due BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_on_followup_overdue BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_on_reengagement BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_on_no_show BOOLEAN NOT NULL DEFAULT true;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.lead_intelligence_settings'::regclass
      AND conname = 'lead_intel_settings_decay_days_check'
  ) THEN
    ALTER TABLE lead_intelligence_settings
      ADD CONSTRAINT lead_intel_settings_decay_days_check
      CHECK (
        default_followup_due_minutes > 0
        AND hot_to_warm_days > 0
        AND warm_to_cold_days > 0
        AND whatsapp_followup_max_attempts BETWEEN 1 AND 10
        AND whatsapp_followup_min_interval_hours >= 1
        AND whatsapp_followup_business_start_hour BETWEEN 0 AND 23
        AND whatsapp_followup_business_end_hour BETWEEN 1 AND 24
        AND whatsapp_followup_business_end_hour > whatsapp_followup_business_start_hour
      );
  END IF;
END $$;

-- 3. Extend lead_intelligence_rules.trigger_event for Calendar, Flow & Re-engagement events
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  SELECT conname INTO v_conname
  FROM pg_constraint
  WHERE conrelid = 'public.lead_intelligence_rules'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) ILIKE '%trigger_event%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.lead_intelligence_rules DROP CONSTRAINT %I', v_conname);
  END IF;
END $$;

ALTER TABLE lead_intelligence_rules
  ADD CONSTRAINT lead_intelligence_rules_trigger_event_check
  CHECK (
    trigger_event IN (
      'customer_message',
      'new_enquiry',
      'appointment_created',
      'appointment_confirmed',
      'appointment_rescheduled',
      'appointment_cancelled',
      'appointment_completed',
      'appointment_no_show',
      'flow_completed',
      'flow_button_clicked',
      'flow_list_selected',
      'lead_reengaged'
    )
  );

-- 4. Smart Follow-ups table
CREATE TABLE IF NOT EXISTS lead_followups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  contact_id UUID NULL REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id UUID NULL REFERENCES conversations(id) ON DELETE SET NULL,
  assigned_to UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  reason TEXT NULL,
  due_at TIMESTAMPTZ NOT NULL,
  priority TEXT NOT NULL DEFAULT 'medium'
    CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'completed', 'cancelled')),
  creation_source TEXT NOT NULL DEFAULT 'manual'
    CHECK (creation_source IN ('manual', 'rule', 'calendar_event', 'flow_event', 'decay_reengagement')),
  source_rule_id UUID NULL REFERENCES lead_intelligence_rules(id) ON DELETE SET NULL,
  reminder_status TEXT NOT NULL DEFAULT 'none'
    CHECK (reminder_status IN ('none', 'scheduled', 'sent', 'skipped', 'failed')),
  completed_at TIMESTAMPTZ NULL,
  completed_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  cancelled_at TIMESTAMPTZ NULL,
  whatsapp_attempt_count INTEGER NOT NULL DEFAULT 0,
  last_whatsapp_sent_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lead_followups_account_status_due
  ON lead_followups(account_id, status, due_at ASC);

CREATE INDEX IF NOT EXISTS idx_lead_followups_deal_status
  ON lead_followups(account_id, deal_id, status);

CREATE INDEX IF NOT EXISTS idx_lead_followups_assignee_status
  ON lead_followups(account_id, assigned_to, status, due_at ASC);

ALTER TABLE lead_followups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_followups_select ON lead_followups;
CREATE POLICY lead_followups_select ON lead_followups
  FOR SELECT USING (
    is_account_member(account_id)
    AND (
      is_account_member(account_id, 'admin')
      OR conversation_id IS NULL
      OR can_access_conversation(conversation_id)
      OR assigned_to = auth.uid()
    )
  );

DROP POLICY IF EXISTS lead_followups_insert ON lead_followups;
CREATE POLICY lead_followups_insert ON lead_followups
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS lead_followups_update ON lead_followups;
CREATE POLICY lead_followups_update ON lead_followups
  FOR UPDATE USING (
    is_account_member(account_id, 'admin')
    OR (
      is_account_member(account_id, 'agent')
      AND (
        assigned_to = auth.uid()
        OR (conversation_id IS NOT NULL AND can_access_conversation(conversation_id))
      )
    )
  );

DROP POLICY IF EXISTS lead_followups_delete ON lead_followups;
CREATE POLICY lead_followups_delete ON lead_followups
  FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON lead_followups;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON lead_followups
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 5. Durable scheduled jobs table for delayed follow-up creation & WhatsApp follow-up dispatch
CREATE TABLE IF NOT EXISTS lead_scheduled_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL
    CHECK (job_type IN ('create_followup', 'send_whatsapp_followup', 'followup_due_reminder')),
  idempotency_key TEXT NOT NULL,
  deal_id UUID NULL REFERENCES deals(id) ON DELETE CASCADE,
  followup_id UUID NULL REFERENCES lead_followups(id) ON DELETE CASCADE,
  contact_id UUID NULL REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id UUID NULL REFERENCES conversations(id) ON DELETE SET NULL,
  rule_id UUID NULL REFERENCES lead_intelligence_rules(id) ON DELETE SET NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  run_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'skipped', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  locked_until TIMESTAMPTZ NULL,
  last_error TEXT NULL,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_lead_scheduled_jobs_due
  ON lead_scheduled_jobs(status, run_at ASC)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_lead_scheduled_jobs_account
  ON lead_scheduled_jobs(account_id, status, created_at DESC);

ALTER TABLE lead_scheduled_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_scheduled_jobs_select ON lead_scheduled_jobs;
CREATE POLICY lead_scheduled_jobs_select ON lead_scheduled_jobs
  FOR SELECT USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON lead_scheduled_jobs;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON lead_scheduled_jobs
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 6. Notification deduplication table (service_role only)
CREATE TABLE IF NOT EXISTS lead_notification_dedupe (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL,
  notification_id UUID NULL REFERENCES notifications(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, dedupe_key)
);

ALTER TABLE lead_notification_dedupe ENABLE ROW LEVEL SECURITY;

-- 7. Extend notifications.type CHECK constraint for Lead Intelligence alerts
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (
    type IN (
      'conversation_assigned',
      'unassigned_lead',
      'lead_hot',
      'lead_followup_due',
      'lead_followup_overdue',
      'lead_reengaged',
      'lead_no_show'
    )
  );

-- 8. Atomic job claiming RPC (service_role only)
CREATE OR REPLACE FUNCTION public.claim_lead_scheduled_jobs(
  p_limit INTEGER DEFAULT 50,
  p_lock_seconds INTEGER DEFAULT 120
)
RETURNS SETOF lead_scheduled_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH candidate_ids AS (
    SELECT id
    FROM public.lead_scheduled_jobs
    WHERE (
      status = 'pending' AND run_at <= now()
    ) OR (
      status = 'processing'
      AND locked_until IS NOT NULL
      AND locked_until < now()
      AND attempt_count < max_attempts
    )
    ORDER BY run_at ASC
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 200))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.lead_scheduled_jobs j
  SET
    status = 'processing',
    locked_until = now() + make_interval(secs => GREATEST(10, COALESCE(p_lock_seconds, 120))),
    attempt_count = j.attempt_count + 1,
    updated_at = now()
  FROM candidate_ids c
  WHERE j.id = c.id
  RETURNING j.*;
END;
$$;

ALTER FUNCTION public.claim_lead_scheduled_jobs(INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_lead_scheduled_jobs(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_lead_scheduled_jobs(INTEGER, INTEGER) TO service_role;
