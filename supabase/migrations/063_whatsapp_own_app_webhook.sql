-- ============================================================
-- 063_whatsapp_own_app_webhook.sql — "own_app" webhook-only mode
-- Additive & backward compatible. Keeps connection_type untouched.
-- ============================================================

-- 1. Allow webhook-only rows without phone_number_id or access_token.
--    Existing UNIQUE(phone_number_id) constraint allows multiple NULLs.
ALTER TABLE whatsapp_config
  ALTER COLUMN phone_number_id DROP NOT NULL,
  ALTER COLUMN access_token DROP NOT NULL;

-- 2. Add own_app webhook credentials, mode, and health timestamps.
ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS app_secret text,
  ADD COLUMN IF NOT EXISTS app_id text,
  ADD COLUMN IF NOT EXISTS connection_mode text NOT NULL DEFAULT 'manual_api',
  ADD COLUMN IF NOT EXISTS webhook_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_inbound_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_signature_failure_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'whatsapp_config_connection_mode_check'
      AND conrelid = 'whatsapp_config'::regclass
  ) THEN
    ALTER TABLE whatsapp_config
      ADD CONSTRAINT whatsapp_config_connection_mode_check
      CHECK (connection_mode IN ('manual_api', 'coexistence', 'own_app'));
  END IF;
END $$;

-- Sync existing coexistence rows' connection_mode if any exist.
UPDATE whatsapp_config
SET connection_mode = 'coexistence'
WHERE connection_type = 'coexistence'
  AND connection_mode = 'manual_api';

-- 3. Column-level privilege hardening: browser clients (authenticated/anon)
--    must never be able to SELECT app_secret, access_token, or verify_token.
REVOKE SELECT ON whatsapp_config FROM authenticated, anon;
GRANT SELECT (
  id,
  user_id,
  account_id,
  phone_number_id,
  waba_id,
  status,
  connected_at,
  created_at,
  updated_at,
  registered_at,
  subscribed_apps_at,
  last_registration_error,
  mirror_inbound_media,
  connection_type,
  coexistence_connection_id,
  app_id,
  connection_mode,
  webhook_verified_at,
  last_inbound_at,
  last_signature_failure_at
) ON whatsapp_config TO authenticated;
