-- ============================================================
-- Rollback for 087_integrations_hub_and_meta_capi.sql
--
-- Removes only the new integration tables added in 087.
-- Preserves all existing CRM contacts, conversations, messages,
-- deals, calendar events, and WhatsApp configurations.
-- ============================================================

BEGIN;

DROP TABLE IF EXISTS public.integration_audit_logs;
DROP TABLE IF EXISTS public.integration_conversion_events;
DROP TABLE IF EXISTS public.whatsapp_ad_attributions;
DROP TABLE IF EXISTS public.organization_integrations;

COMMIT;
