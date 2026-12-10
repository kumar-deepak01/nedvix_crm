-- ============================================================
-- 064_lead_auto_assign.sql — Automatic round-robin lead assignment
-- Additive & backward compatible. Default OFF per workspace.
-- ============================================================

-- 1. Workspace toggle (default OFF) + browser-write guard
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS auto_assign_enabled BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.enforce_account_auto_assign_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.auto_assign_enabled IS DISTINCT FROM OLD.auto_assign_enabled
     AND current_user = 'authenticated' THEN
    RAISE EXCEPTION 'auto_assign_enabled can only be updated via server route'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_account_auto_assign_column_trg ON accounts;
CREATE TRIGGER enforce_account_auto_assign_column_trg
  BEFORE UPDATE ON accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_account_auto_assign_column();

-- 2. Per-member lead eligibility toggle (default ON for existing members)
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS accepts_leads BOOLEAN NOT NULL DEFAULT true;

-- 3. Round-robin state per workspace (service role only — no client policies)
CREATE TABLE IF NOT EXISTS lead_assignment_state (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  last_agent_id UUID NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE lead_assignment_state ENABLE ROW LEVEL SECURITY;

-- 4. Allow 'unassigned_lead' notification type when no agent is available
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'unassigned_lead'));

-- 5. Atomic round-robin assignment RPC (service_role only)
--
-- Concurrency guarantee:
--   Inserting (ON CONFLICT DO NOTHING) and then `SELECT ... FOR UPDATE` on
--   `lead_assignment_state` acquires an exclusive row-level lock for `v_account_id`
--   for the duration of the transaction. Two simultaneous `assign_next_agent` calls
--   for the same account serialize on this lock: the second transaction blocks until
--   the first commits its `last_agent_id` update, so the second always reads the
--   updated pointer and picks the *next* eligible agent, never the same one.
CREATE OR REPLACE FUNCTION public.assign_next_agent(p_conversation_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_existing_agent_id UUID;
  v_last_agent_id UUID;
  v_eligible_ids UUID[];
  v_count INT;
  v_idx INT;
  v_chosen UUID;
BEGIN
  SELECT account_id, assigned_agent_id
  INTO v_account_id, v_existing_agent_id
  FROM conversations
  WHERE id = p_conversation_id;

  IF v_account_id IS NULL OR v_existing_agent_id IS NOT NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO lead_assignment_state (account_id)
  VALUES (v_account_id)
  ON CONFLICT (account_id) DO NOTHING;

  SELECT last_agent_id
  INTO v_last_agent_id
  FROM lead_assignment_state
  WHERE account_id = v_account_id
  FOR UPDATE;

  SELECT ARRAY(
    SELECT user_id
    FROM profiles
    WHERE account_id = v_account_id
      AND accepts_leads = true
      AND account_role IN ('owner', 'admin', 'agent')
    ORDER BY created_at ASC, id ASC
  ) INTO v_eligible_ids;

  v_count := COALESCE(array_length(v_eligible_ids, 1), 0);
  IF v_count = 0 THEN
    RETURN NULL;
  END IF;

  v_idx := NULL;
  IF v_last_agent_id IS NOT NULL THEN
    v_idx := array_position(v_eligible_ids, v_last_agent_id);
  END IF;

  IF v_idx IS NULL OR v_idx >= v_count THEN
    v_chosen := v_eligible_ids[1];
  ELSE
    v_chosen := v_eligible_ids[v_idx + 1];
  END IF;

  UPDATE conversations
  SET assigned_agent_id = v_chosen
  WHERE id = p_conversation_id
    AND assigned_agent_id IS NULL;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE lead_assignment_state
  SET last_agent_id = v_chosen,
      updated_at = NOW()
  WHERE account_id = v_account_id;

  RETURN v_chosen;
END;
$$;

ALTER FUNCTION public.assign_next_agent(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assign_next_agent(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_next_agent(UUID) TO service_role;
