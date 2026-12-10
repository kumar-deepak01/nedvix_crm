-- ============================================================
-- 065_chat_lock.sql — Admin-only assignment & agent chat lock
-- Additive & backward compatible for owner, admin, viewer, and
-- service_role (webhooks, auto-assign, flows, automations, AI).
-- ============================================================

-- 1. Helper: may the current authenticated user access a conversation?
--    True for owner/admin/viewer of that account, or agent when
--    conversations.assigned_agent_id = auth.uid().
CREATE OR REPLACE FUNCTION public.can_access_conversation(p_conversation_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_assigned_agent_id UUID;
  v_role account_role_enum;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT c.account_id, c.assigned_agent_id
  INTO v_account_id, v_assigned_agent_id
  FROM conversations c
  WHERE c.id = p_conversation_id;

  IF v_account_id IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT p.account_role
  INTO v_role
  FROM profiles p
  WHERE p.user_id = auth.uid()
    AND p.account_id = v_account_id;

  IF v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_role IN ('owner', 'admin', 'viewer') THEN
    RETURN TRUE;
  END IF;

  RETURN v_role = 'agent' AND v_assigned_agent_id = auth.uid();
END;
$$;

ALTER FUNCTION public.can_access_conversation(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.can_access_conversation(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_conversation(UUID) TO authenticated, service_role;

-- 2. Trigger: only owner/admin (or service_role when auth.uid() IS NULL)
--    may set or change conversations.assigned_agent_id.
CREATE OR REPLACE FUNCTION public.enforce_conversation_assignment_admin()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    IF TG_OP = 'INSERT' AND NEW.assigned_agent_id IS NOT NULL THEN
      IF NOT is_account_member(NEW.account_id, 'admin') THEN
        RAISE EXCEPTION 'Only owner or admin can assign conversations'
          USING ERRCODE = '42501';
      END IF;
    ELSIF TG_OP = 'UPDATE' AND NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id THEN
      IF NOT is_account_member(NEW.account_id, 'admin') THEN
        RAISE EXCEPTION 'Only owner or admin can assign conversations'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_conversation_assignment_admin_trg ON conversations;
CREATE TRIGGER enforce_conversation_assignment_admin_trg
  BEFORE INSERT OR UPDATE ON conversations
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_conversation_assignment_admin();

-- 3. Update RLS policies on conversations & conversation-scoped tables

-- ---- conversations ---------------------------------------------
DROP POLICY IF EXISTS conversations_select ON conversations;
DROP POLICY IF EXISTS conversations_insert ON conversations;
DROP POLICY IF EXISTS conversations_update ON conversations;
DROP POLICY IF EXISTS conversations_delete ON conversations;

CREATE POLICY conversations_select ON conversations FOR SELECT
  USING (can_access_conversation(id));

CREATE POLICY conversations_insert ON conversations FOR INSERT
  WITH CHECK (
    is_account_member(account_id, 'admin')
    OR (is_account_member(account_id, 'agent') AND assigned_agent_id = auth.uid())
  );

CREATE POLICY conversations_update ON conversations FOR UPDATE
  USING (
    is_account_member(account_id, 'admin')
    OR (is_account_member(account_id, 'agent') AND assigned_agent_id = auth.uid())
  )
  WITH CHECK (
    is_account_member(account_id, 'admin')
    OR (is_account_member(account_id, 'agent') AND assigned_agent_id = auth.uid())
  );

CREATE POLICY conversations_delete ON conversations FOR DELETE
  USING (
    is_account_member(account_id, 'admin')
    OR (is_account_member(account_id, 'agent') AND assigned_agent_id = auth.uid())
  );

-- ---- messages --------------------------------------------------
DROP POLICY IF EXISTS messages_select ON messages;
DROP POLICY IF EXISTS messages_modify ON messages;

CREATE POLICY messages_select ON messages FOR SELECT
  USING (can_access_conversation(conversation_id));

CREATE POLICY messages_modify ON messages FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = messages.conversation_id
        AND is_account_member(c.account_id, 'agent')
        AND can_access_conversation(c.id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = messages.conversation_id
        AND is_account_member(c.account_id, 'agent')
        AND can_access_conversation(c.id)
    )
  );

-- ---- message_reactions -----------------------------------------
DROP POLICY IF EXISTS message_reactions_select ON message_reactions;
DROP POLICY IF EXISTS message_reactions_modify ON message_reactions;

CREATE POLICY message_reactions_select ON message_reactions FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM messages m
      WHERE m.id = message_reactions.message_id
        AND can_access_conversation(m.conversation_id)
    )
  );

CREATE POLICY message_reactions_modify ON message_reactions FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = message_reactions.message_id
        AND is_account_member(c.account_id, 'agent')
        AND can_access_conversation(c.id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = message_reactions.message_id
        AND is_account_member(c.account_id, 'agent')
        AND can_access_conversation(c.id)
    )
  );

-- ---- flow_runs -------------------------------------------------
DROP POLICY IF EXISTS flow_runs_select ON flow_runs;

CREATE POLICY flow_runs_select ON flow_runs FOR SELECT
  USING (
    is_account_member(account_id)
    AND (conversation_id IS NULL OR can_access_conversation(conversation_id))
  );

-- 4. RPC: list_locked_conversations()
--    Returns ONLY metadata (id, assigned_agent_id, last_message_at, status)
--    for conversations in the caller's account that an agent cannot access.
--    Returns empty set for owner, admin, and viewer.
CREATE OR REPLACE FUNCTION public.list_locked_conversations()
RETURNS TABLE (
  id UUID,
  assigned_agent_id UUID,
  last_message_at TIMESTAMPTZ,
  status TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_role account_role_enum;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  SELECT p.account_id, p.account_role
  INTO v_account_id, v_role
  FROM profiles p
  WHERE p.user_id = auth.uid();

  IF v_account_id IS NULL OR v_role <> 'agent' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT c.id, c.assigned_agent_id, c.last_message_at, c.status
  FROM conversations c
  WHERE c.account_id = v_account_id
    AND (c.assigned_agent_id IS NULL OR c.assigned_agent_id <> auth.uid())
  ORDER BY c.last_message_at DESC NULLS LAST;
END;
$$;

ALTER FUNCTION public.list_locked_conversations() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_locked_conversations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_locked_conversations() TO authenticated, service_role;
