-- ============================================================
-- 062_whatsapp_coexistence.sql — WhatsApp Business App Coexistence
-- Additive only. Does not drop or rename any existing tables/columns.
-- ============================================================

-- 1. Workspace-level feature flag (default OFF)
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS coexistence_enabled boolean NOT NULL DEFAULT false;

-- 2. Connection type tracking on whatsapp_config (existing rows = manual_api)
ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS connection_type text NOT NULL DEFAULT 'manual_api';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'whatsapp_config_connection_type_check'
      AND conrelid = 'whatsapp_config'::regclass
  ) THEN
    ALTER TABLE whatsapp_config
      ADD CONSTRAINT whatsapp_config_connection_type_check
      CHECK (connection_type IN ('manual_api', 'coexistence'));
  END IF;
END $$;

-- 3. Dedicated Coexistence connections table
CREATE TABLE IF NOT EXISTS whatsapp_coexistence_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'syncing', 'active', 'disconnected', 'error')),
  waba_id text NOT NULL,
  phone_number_id text NOT NULL,
  display_phone_number text,
  business_id text,
  is_on_biz_app boolean NOT NULL DEFAULT false,
  platform_type text,
  access_token text NOT NULL, -- AES-256-GCM encrypted
  onboarded_at timestamptz,
  sync_deadline_at timestamptz,
  contacts_sync_requested_at timestamptz,
  history_sync_requested_at timestamptz,
  contacts_sync_status text NOT NULL DEFAULT 'pending'
    CHECK (contacts_sync_status IN ('pending', 'requested', 'completed', 'declined', 'failed', 'manual_recovery')),
  history_sync_status text NOT NULL DEFAULT 'pending'
    CHECK (history_sync_status IN ('pending', 'requested', 'completed', 'declined', 'failed', 'manual_recovery')),
  contacts_sync_request_id text,
  history_sync_request_id text,
  history_progress integer NOT NULL DEFAULT 0
    CHECK (history_progress BETWEEN 0 AND 100),
  last_webhook_at timestamptz,
  disconnected_reason text,
  disconnected_by text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, phone_number_id)
);

CREATE INDEX IF NOT EXISTS idx_wa_coex_phone_number_id
  ON whatsapp_coexistence_connections(phone_number_id);

ALTER TABLE whatsapp_coexistence_connections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wa_coex_select ON whatsapp_coexistence_connections;
CREATE POLICY wa_coex_select ON whatsapp_coexistence_connections FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS wa_coex_insert ON whatsapp_coexistence_connections;
CREATE POLICY wa_coex_insert ON whatsapp_coexistence_connections FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS wa_coex_update ON whatsapp_coexistence_connections;
CREATE POLICY wa_coex_update ON whatsapp_coexistence_connections FOR UPDATE
  USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS wa_coex_delete ON whatsapp_coexistence_connections;
CREATE POLICY wa_coex_delete ON whatsapp_coexistence_connections FOR DELETE
  USING (is_account_member(account_id, 'admin'));

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS coexistence_connection_id uuid
    REFERENCES whatsapp_coexistence_connections(id) ON DELETE SET NULL;

-- 4. Lossless backup of Manual API credentials when switching to Coexistence
CREATE TABLE IF NOT EXISTS whatsapp_connection_backups (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  phone_number_id text NOT NULL,
  waba_id text,
  access_token text NOT NULL,
  verify_token text,
  registered_at timestamptz,
  subscribed_apps_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE whatsapp_connection_backups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wa_conn_backups_admin ON whatsapp_connection_backups;
CREATE POLICY wa_conn_backups_admin ON whatsapp_connection_backups FOR ALL
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

-- 5. Raw history webhook chunk persistence & idempotency
CREATE TABLE IF NOT EXISTS whatsapp_history_sync_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  phone_number_id text NOT NULL,
  waba_id text,
  phase integer NOT NULL,
  chunk_order integer NOT NULL,
  progress integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processed', 'declined', 'failed')),
  raw_payload jsonb NOT NULL,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (account_id, phone_number_id, phase, chunk_order)
);

ALTER TABLE whatsapp_history_sync_chunks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wa_history_chunks_select ON whatsapp_history_sync_chunks;
CREATE POLICY wa_history_chunks_select ON whatsapp_history_sync_chunks FOR SELECT
  USING (is_account_member(account_id, 'admin'));

-- 6. Single-use OAuth CSRF state nonces for Embedded Signup
CREATE TABLE IF NOT EXISTS whatsapp_coexistence_oauth_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_hash text NOT NULL UNIQUE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wa_coex_oauth_states_expires
  ON whatsapp_coexistence_oauth_states(expires_at);

ALTER TABLE whatsapp_coexistence_oauth_states ENABLE ROW LEVEL SECURITY;

-- 7. Additive message classification & edit/revoke tracking
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'cloud_api';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'messages_source_check'
      AND conrelid = 'messages'::regclass
  ) THEN
    ALTER TABLE messages
      ADD CONSTRAINT messages_source_check
      CHECK (source IN ('cloud_api', 'app_echo', 'history_import'));
  END IF;
END $$;

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS is_edited boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_revoked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS edited_at timestamptz;

-- 8. Monotonic history_progress RPC (concurrency-safe via GREATEST)
CREATE OR REPLACE FUNCTION public.advance_coexistence_history_progress(
  p_connection_id uuid,
  p_progress integer,
  p_now timestamptz DEFAULT now()
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clamped integer := LEAST(100, GREATEST(0, COALESCE(p_progress, 0)));
BEGIN
  UPDATE whatsapp_coexistence_connections
  SET history_progress = GREATEST(history_progress, v_clamped),
      history_sync_status = CASE
        WHEN history_sync_status = 'completed' OR GREATEST(history_progress, v_clamped) >= 100
          THEN 'completed'
        ELSE 'requested'
      END,
      status = CASE
        WHEN status = 'active' OR GREATEST(history_progress, v_clamped) >= 100
          THEN 'active'
        ELSE status
      END,
      last_webhook_at = p_now,
      updated_at = p_now
  WHERE id = p_connection_id;
END;
$$;

ALTER FUNCTION public.advance_coexistence_history_progress(uuid, integer, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.advance_coexistence_history_progress(uuid, integer, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.advance_coexistence_history_progress(uuid, integer, timestamptz) TO service_role;

-- 9. Atomic Connection Switching & Rollback RPCs (row-level FOR UPDATE locks)
CREATE OR REPLACE FUNCTION public.switch_whatsapp_to_coexistence(
  p_account_id uuid,
  p_user_id uuid,
  p_coex_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_admin boolean := false;
  v_coex whatsapp_coexistence_connections%ROWTYPE;
  v_cur whatsapp_config%ROWTYPE;
  v_has_cur boolean := false;
  v_now timestamptz := now();
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE user_id = p_user_id
      AND account_id = p_account_id
      AND account_role IN ('owner', 'admin')
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    RAISE EXCEPTION 'Admin role required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_coex
  FROM whatsapp_coexistence_connections
  WHERE id = p_coex_id
    AND account_id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Coexistence connection not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_cur
  FROM whatsapp_config
  WHERE account_id = p_account_id
  FOR UPDATE;
  v_has_cur := FOUND;

  IF v_has_cur AND v_cur.connection_type = 'manual_api' THEN
    INSERT INTO whatsapp_connection_backups (
      account_id, phone_number_id, waba_id, access_token, verify_token,
      registered_at, subscribed_apps_at, created_at, updated_at
    ) VALUES (
      p_account_id, v_cur.phone_number_id, v_cur.waba_id, v_cur.access_token,
      v_cur.verify_token, v_cur.registered_at, v_cur.subscribed_apps_at, v_now, v_now
    )
    ON CONFLICT (account_id) DO UPDATE SET
      phone_number_id = EXCLUDED.phone_number_id,
      waba_id = EXCLUDED.waba_id,
      access_token = EXCLUDED.access_token,
      verify_token = EXCLUDED.verify_token,
      registered_at = EXCLUDED.registered_at,
      subscribed_apps_at = EXCLUDED.subscribed_apps_at,
      updated_at = v_now;
  END IF;

  IF v_has_cur THEN
    UPDATE whatsapp_config
    SET user_id = p_user_id,
        phone_number_id = v_coex.phone_number_id,
        waba_id = v_coex.waba_id,
        access_token = v_coex.access_token,
        connection_type = 'coexistence',
        coexistence_connection_id = v_coex.id,
        status = CASE WHEN v_coex.status = 'disconnected' THEN 'disconnected' ELSE 'connected' END,
        connected_at = v_now,
        subscribed_apps_at = v_now,
        last_registration_error = NULL,
        updated_at = v_now
    WHERE id = v_cur.id;
  ELSE
    INSERT INTO whatsapp_config (
      user_id, account_id, phone_number_id, waba_id, access_token,
      connection_type, coexistence_connection_id, status, connected_at,
      subscribed_apps_at, last_registration_error, created_at, updated_at
    ) VALUES (
      p_user_id, p_account_id, v_coex.phone_number_id, v_coex.waba_id,
      v_coex.access_token, 'coexistence', v_coex.id,
      CASE WHEN v_coex.status = 'disconnected' THEN 'disconnected' ELSE 'connected' END,
      v_now, v_now, NULL, v_now, v_now
    );
  END IF;
END;
$$;

ALTER FUNCTION public.switch_whatsapp_to_coexistence(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.switch_whatsapp_to_coexistence(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.switch_whatsapp_to_coexistence(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rollback_whatsapp_to_manual(
  p_account_id uuid,
  p_user_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_admin boolean := false;
  v_backup whatsapp_connection_backups%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE user_id = p_user_id
      AND account_id = p_account_id
      AND account_role IN ('owner', 'admin')
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    RAISE EXCEPTION 'Admin role required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_backup
  FROM whatsapp_connection_backups
  WHERE account_id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Manual API backup found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM whatsapp_config WHERE account_id = p_account_id FOR UPDATE;

  UPDATE whatsapp_config
  SET user_id = p_user_id,
      phone_number_id = v_backup.phone_number_id,
      waba_id = v_backup.waba_id,
      access_token = v_backup.access_token,
      verify_token = v_backup.verify_token,
      registered_at = v_backup.registered_at,
      subscribed_apps_at = v_backup.subscribed_apps_at,
      connection_type = 'manual_api',
      coexistence_connection_id = NULL,
      status = 'connected',
      updated_at = v_now
  WHERE account_id = p_account_id;
END;
$$;

ALTER FUNCTION public.rollback_whatsapp_to_manual(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rollback_whatsapp_to_manual(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rollback_whatsapp_to_manual(uuid, uuid) TO service_role;

-- 10. Guard redeem_invitation against deleting accounts with Coexistence data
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
