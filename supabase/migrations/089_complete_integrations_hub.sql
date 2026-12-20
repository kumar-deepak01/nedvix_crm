-- ============================================================
-- 089_complete_integrations_hub.sql
--
-- Additive migration for NEDVIXCRM Complete Integrations Hub:
--   - Google Sheets, Google Calendar, Google Ads
--   - Custom Webhooks, Make, Razorpay
--   - Provider-Independent AI Voice Calling
--   - Simple Automation Builder & Reusable Action Logs
-- ============================================================

BEGIN;

-- 1. Extend server-only organization_integrations with refresh/secondary secrets
ALTER TABLE public.organization_integrations
  ADD COLUMN IF NOT EXISTS encrypted_refresh_token TEXT,
  ADD COLUMN IF NOT EXISTS encrypted_secondary_secret TEXT,
  ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMPTZ;

REVOKE ALL ON public.organization_integrations FROM PUBLIC, authenticated, anon;

-- 2. Short-lived OAuth PKCE & CSRF state (server-only)
CREATE TABLE IF NOT EXISTS public.integration_oauth_states (
  state_hash TEXT PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  redirect_path TEXT NOT NULL DEFAULT '/settings?tab=integrations',
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.integration_oauth_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.integration_oauth_states FROM PUBLIC, authenticated, anon;

-- 3. Reusable external record sync mappings (Google Sheets rows, Google Calendar events)
CREATE TABLE IF NOT EXISTS public.integration_sync_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  external_id TEXT NOT NULL,
  external_container_id TEXT,
  sync_origin TEXT NOT NULL DEFAULT 'crm',
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (account_id, provider, entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_integration_sync_mappings_external
  ON public.integration_sync_mappings (account_id, provider, external_id);

ALTER TABLE public.integration_sync_mappings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.integration_sync_mappings FROM PUBLIC, authenticated, anon;

-- 4. Razorpay payment links & verified payments
CREATE TABLE IF NOT EXISTS public.integration_payment_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'razorpay',
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  external_link_id TEXT NOT NULL,
  external_payment_id TEXT,
  short_url TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  paid_amount_minor BIGINT NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'partially_paid', 'paid', 'cancelled', 'expired', 'refunded')),
  mode TEXT NOT NULL DEFAULT 'test' CHECK (mode IN ('test', 'live')),
  expires_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, provider, external_link_id)
);

CREATE INDEX IF NOT EXISTS idx_integration_payment_links_account_created
  ON public.integration_payment_links (account_id, created_at DESC);

ALTER TABLE public.integration_payment_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.integration_payment_links FROM PUBLIC, authenticated, anon;
GRANT ALL ON public.integration_payment_links TO service_role;

-- 5. Google Ads website-to-CRM click attributions (never fabricated)
CREATE TABLE IF NOT EXISTS public.integration_click_attributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  platform TEXT NOT NULL DEFAULT 'google_ads',
  gclid TEXT,
  gbraid TEXT,
  wbraid TEXT,
  landing_page_url TEXT,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days')
);

CREATE INDEX IF NOT EXISTS idx_integration_click_attr_contact
  ON public.integration_click_attributions (account_id, contact_id, captured_at DESC);

ALTER TABLE public.integration_click_attributions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.integration_click_attributions FROM PUBLIC, authenticated, anon;
GRANT ALL ON public.integration_click_attributions TO service_role;

-- 6. Lightweight Provider-Independent AI Voice Calling Operational Queue & Consent
CREATE TABLE IF NOT EXISTS public.ai_voice_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  provider_name TEXT NOT NULL DEFAULT 'custom_api',
  request_id TEXT NOT NULL,
  external_call_id TEXT,
  phone_masked TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN (
      'queued', 'initiated', 'ringing', 'answered', 'completed',
      'busy', 'no_answer', 'failed', 'cancelled'
    )),
  attempt_number INTEGER NOT NULL DEFAULT 1,
  consent_verified BOOLEAN NOT NULL DEFAULT false,
  consent_source TEXT,
  consent_at TIMESTAMPTZ,
  scheduled_for TIMESTAMPTZ,
  enquiry_boundary_at TIMESTAMPTZ,
  idempotency_key TEXT,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, request_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_voice_calls_idempotency
  ON public.ai_voice_calls (account_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ai_voice_calls_scheduled
  ON public.ai_voice_calls (account_id, status, scheduled_for)
  WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS idx_ai_voice_calls_account_created
  ON public.ai_voice_calls (account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_voice_calls_contact_active
  ON public.ai_voice_calls (account_id, contact_id, status);

ALTER TABLE public.ai_voice_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_voice_calls FROM PUBLIC, authenticated, anon;
GRANT ALL ON public.ai_voice_calls TO service_role;

-- 7. Simple Integration Automation Rules & Bounded Action Logs
CREATE TABLE IF NOT EXISTS public.integration_automations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT false,
  trigger_event TEXT NOT NULL,
  conditions JSONB NOT NULL DEFAULT '{}'::jsonb,
  actions JSONB NOT NULL DEFAULT '[]'::jsonb,
  delay_minutes INTEGER NOT NULL DEFAULT 0 CHECK (delay_minutes >= 0 AND delay_minutes <= 10080),
  require_approval BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_integration_automations_account_trigger
  ON public.integration_automations (account_id, is_enabled, trigger_event);

ALTER TABLE public.integration_automations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS integration_automations_admin_select ON public.integration_automations;
CREATE POLICY integration_automations_admin_select
  ON public.integration_automations
  FOR SELECT
  TO authenticated
  USING (public.is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS integration_automations_admin_write ON public.integration_automations;
CREATE POLICY integration_automations_admin_write
  ON public.integration_automations
  FOR ALL
  TO authenticated
  USING (public.is_account_member(account_id, 'admin'))
  WITH CHECK (public.is_account_member(account_id, 'admin'));

CREATE TABLE IF NOT EXISTS public.integration_action_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  event_type TEXT NOT NULL,
  action_type TEXT NOT NULL DEFAULT 'webhook',
  entity_id TEXT,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'retry_scheduled', 'processing', 'success', 'failed', 'skipped', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  scheduled_at TIMESTAMPTZ,
  next_retry_at TIMESTAMPTZ,
  locked_at TIMESTAMPTZ,
  locked_by TEXT,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  last_error TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, provider, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_integration_action_logs_account_provider
  ON public.integration_action_logs (account_id, provider, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_integration_action_logs_retry
  ON public.integration_action_logs (status, next_retry_at)
  WHERE status IN ('pending', 'retry_scheduled');

CREATE INDEX IF NOT EXISTS idx_integration_action_logs_due
  ON public.integration_action_logs (status, scheduled_at, next_retry_at, created_at)
  WHERE status IN ('pending', 'retry_scheduled');

ALTER TABLE public.integration_action_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS integration_action_logs_admin_select ON public.integration_action_logs;
CREATE POLICY integration_action_logs_admin_select
  ON public.integration_action_logs
  FOR SELECT
  TO authenticated
  USING (public.is_account_member(account_id, 'admin'));

-- 8. Google Calendar push notification watch channels & sync tokens (server-only)
CREATE TABLE IF NOT EXISTS public.integration_calendar_watches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  calendar_id TEXT NOT NULL DEFAULT 'primary',
  channel_id TEXT NOT NULL UNIQUE,
  resource_id TEXT,
  channel_token_hash TEXT NOT NULL,
  sync_token TEXT,
  expiration_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, calendar_id)
);

ALTER TABLE public.integration_calendar_watches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.integration_calendar_watches FROM PUBLIC, authenticated, anon;
GRANT ALL ON public.integration_oauth_states,
  public.integration_sync_mappings,
  public.integration_action_logs,
  public.integration_calendar_watches TO service_role;

-- 9. Minimal calling consent & opt-out columns on contacts
ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS calling_consent BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS calling_consent_source TEXT,
  ADD COLUMN IF NOT EXISTS calling_consent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS do_not_call BOOLEAN NOT NULL DEFAULT false;

-- 10. Atomic durable job claiming RPC (with stale-lease recovery)
CREATE OR REPLACE FUNCTION public.claim_integration_action_logs(
  p_limit INTEGER DEFAULT 25,
  p_lock_seconds INTEGER DEFAULT 120,
  p_worker_id TEXT DEFAULT 'worker'
)
RETURNS SETOF public.integration_action_logs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH candidate AS (
    SELECT l.id
    FROM public.integration_action_logs l
    WHERE (
      (
        l.status IN ('pending', 'retry_scheduled')
        AND COALESCE(l.next_retry_at, l.scheduled_at, l.created_at) <= NOW()
      )
      OR (
        l.status = 'processing'
        AND l.locked_at IS NOT NULL
        AND l.locked_at < NOW() - make_interval(secs => GREATEST(30, p_lock_seconds))
      )
    )
    ORDER BY COALESCE(l.next_retry_at, l.scheduled_at, l.created_at) ASC
    LIMIT GREATEST(1, LEAST(p_limit, 100))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.integration_action_logs t
  SET status = 'processing',
      locked_at = NOW(),
      locked_by = LEFT(COALESCE(p_worker_id, 'worker'), 120),
      updated_at = NOW()
  FROM candidate c
  WHERE t.id = c.id
  RETURNING t.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_integration_action_logs(INTEGER, INTEGER, TEXT) FROM PUBLIC, authenticated, anon;
GRANT EXECUTE ON FUNCTION public.claim_integration_action_logs(INTEGER, INTEGER, TEXT) TO service_role;

-- 11. Additive external calendar event link on calendar_events
ALTER TABLE public.calendar_events
  ADD COLUMN IF NOT EXISTS external_calendar_event_id TEXT;

COMMIT;
