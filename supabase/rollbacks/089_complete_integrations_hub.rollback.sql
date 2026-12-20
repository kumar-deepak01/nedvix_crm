-- ============================================================
-- Rollback for 089_complete_integrations_hub.sql
-- ============================================================

BEGIN;

ALTER TABLE public.calendar_events
  DROP COLUMN IF EXISTS external_calendar_event_id;

DROP FUNCTION IF EXISTS public.claim_integration_action_logs(INTEGER, INTEGER, TEXT);

ALTER TABLE public.contacts
  DROP COLUMN IF EXISTS do_not_call,
  DROP COLUMN IF EXISTS calling_consent_at,
  DROP COLUMN IF EXISTS calling_consent_source,
  DROP COLUMN IF EXISTS calling_consent;

DROP TABLE IF EXISTS public.integration_calendar_watches;
DROP TABLE IF EXISTS public.integration_action_logs;
DROP TABLE IF EXISTS public.integration_automations;
DROP TABLE IF EXISTS public.ai_voice_calls;
DROP TABLE IF EXISTS public.integration_click_attributions;
DROP TABLE IF EXISTS public.integration_payment_links;
DROP TABLE IF EXISTS public.integration_sync_mappings;
DROP TABLE IF EXISTS public.integration_oauth_states;

ALTER TABLE public.organization_integrations
  DROP COLUMN IF EXISTS token_expires_at,
  DROP COLUMN IF EXISTS encrypted_secondary_secret,
  DROP COLUMN IF EXISTS encrypted_refresh_token;

COMMIT;
