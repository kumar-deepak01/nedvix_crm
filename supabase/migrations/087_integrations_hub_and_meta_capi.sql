-- ============================================================
-- 087_integrations_hub_and_meta_capi.sql
--
-- Additive, idempotent migration for:
--   1. Organization Integrations Hub (`organization_integrations`)
--   2. WhatsApp Click-to-WhatsApp Ad Attribution (`whatsapp_ad_attributions`)
--   3. Meta Conversions API Event Delivery & Deduplication (`integration_conversion_events`)
--   4. Integration Configuration Audit Logs (`integration_audit_logs`)
--
-- Protects `encrypted_access_token` via column-level REVOKE from
-- `authenticated` and `anon` (server-side service_role only).
-- ============================================================

BEGIN;

-- 1. Organization Integrations Hub
CREATE TABLE IF NOT EXISTS public.organization_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_connected'
    CHECK (status IN ('not_connected', 'connected', 'paused', 'action_required')),
  event_sharing_enabled BOOLEAN NOT NULL DEFAULT false,
  encrypted_access_token TEXT,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_verified_at TIMESTAMPTZ,
  last_successful_event_at TIMESTAMPTZ,
  last_error TEXT,
  connected_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_org_integrations_account_provider
  ON public.organization_integrations (account_id, provider);

ALTER TABLE public.organization_integrations ENABLE ROW LEVEL SECURITY;

-- Server-only access via service_role: revoke all privileges from PUBLIC,
-- authenticated, and anon so neither encrypted_access_token nor config JSONB
-- can ever be queried or mutated directly via PostgREST/browser clients.
REVOKE ALL ON public.organization_integrations FROM PUBLIC, authenticated, anon;

DROP POLICY IF EXISTS org_integrations_admin_select ON public.organization_integrations;
DROP POLICY IF EXISTS org_integrations_admin_write ON public.organization_integrations;

-- 2. Click-to-WhatsApp Ad Attribution
CREATE TABLE IF NOT EXISTS public.whatsapp_ad_attributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  ctwa_clid TEXT,
  source_id TEXT,
  source_type TEXT,
  source_url TEXT,
  headline TEXT,
  referral_body TEXT,
  whatsapp_message_id TEXT,
  referral_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, whatsapp_message_id)
);

CREATE INDEX IF NOT EXISTS idx_wa_ad_attributions_contact_latest
  ON public.whatsapp_ad_attributions (account_id, contact_id, referral_at DESC);

CREATE INDEX IF NOT EXISTS idx_wa_ad_attributions_account_referral_at
  ON public.whatsapp_ad_attributions (account_id, referral_at DESC);

ALTER TABLE public.whatsapp_ad_attributions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wa_ad_attributions_member_select ON public.whatsapp_ad_attributions;
CREATE POLICY wa_ad_attributions_member_select
  ON public.whatsapp_ad_attributions
  FOR SELECT
  TO authenticated
  USING (public.is_account_member(account_id, 'viewer'));

-- 3. Conversion Event Delivery & Atomic Deduplication
CREATE TABLE IF NOT EXISTS public.integration_conversion_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'meta_ads',
  attribution_id UUID REFERENCES public.whatsapp_ad_attributions(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  appointment_id UUID REFERENCES public.calendar_events(id) ON DELETE SET NULL,
  crm_milestone TEXT NOT NULL,
  meta_event_name TEXT NOT NULL,
  event_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  event_time TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'retry_scheduled', 'sent', 'accepted', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  meta_events_received INTEGER,
  meta_fbtrace_id TEXT,
  last_error TEXT,
  payload_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, provider, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_integration_conv_events_dashboard
  ON public.integration_conversion_events (account_id, provider, event_time DESC);

CREATE INDEX IF NOT EXISTS idx_integration_conv_events_retry_queue
  ON public.integration_conversion_events (status, next_retry_at)
  WHERE status IN ('pending', 'retry_scheduled');

ALTER TABLE public.integration_conversion_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS integration_conv_events_admin_select ON public.integration_conversion_events;
CREATE POLICY integration_conv_events_admin_select
  ON public.integration_conversion_events
  FOR SELECT
  TO authenticated
  USING (public.is_account_member(account_id, 'admin'));

-- 4. Integration Audit Logs
CREATE TABLE IF NOT EXISTS public.integration_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_integration_audit_logs_account_created
  ON public.integration_audit_logs (account_id, provider, created_at DESC);

ALTER TABLE public.integration_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS integration_audit_logs_admin_select ON public.integration_audit_logs;
CREATE POLICY integration_audit_logs_admin_select
  ON public.integration_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_account_member(account_id, 'admin'));

COMMIT;
