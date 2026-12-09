-- ============================================================
-- Rollback for 063_whatsapp_own_app_webhook.sql
-- Preserves existing rows; restores table-level SELECT and drops
-- own_app columns. Does NOT drop phone_number_id/access_token NOT NULL
-- if own_app NULL rows exist (delete/populate them first if needed).
-- ============================================================

GRANT SELECT ON whatsapp_config TO authenticated;

ALTER TABLE whatsapp_config
  DROP CONSTRAINT IF EXISTS whatsapp_config_connection_mode_check,
  DROP COLUMN IF EXISTS last_signature_failure_at,
  DROP COLUMN IF EXISTS last_inbound_at,
  DROP COLUMN IF EXISTS webhook_verified_at,
  DROP COLUMN IF EXISTS connection_mode,
  DROP COLUMN IF EXISTS app_id,
  DROP COLUMN IF EXISTS app_secret;
