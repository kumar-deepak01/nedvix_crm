-- ============================================================
-- 067_calendar_incremental.rollback.sql
-- ============================================================

DROP POLICY IF EXISTS calendar_events_insert ON calendar_events;
CREATE POLICY calendar_events_insert ON calendar_events FOR INSERT
  WITH CHECK (
    is_account_member(account_id, 'admin')
    OR (
      is_account_member(account_id, 'agent')
      AND (assigned_user_id IS NULL OR assigned_user_id = auth.uid())
      AND (created_by IS NULL OR created_by = auth.uid())
      AND (conversation_id IS NULL OR can_access_conversation(conversation_id))
    )
  );

DROP POLICY IF EXISTS calendar_events_update ON calendar_events;
CREATE POLICY calendar_events_update ON calendar_events FOR UPDATE
  USING (
    is_account_member(account_id, 'admin')
    OR (
      is_account_member(account_id, 'agent')
      AND can_access_calendar_event(account_id, assigned_user_id, created_by, conversation_id)
    )
  )
  WITH CHECK (
    is_account_member(account_id, 'admin')
    OR (
      is_account_member(account_id, 'agent')
      AND (assigned_user_id IS NULL OR assigned_user_id = auth.uid())
      AND (conversation_id IS NULL OR can_access_conversation(conversation_id))
    )
  );

DROP FUNCTION IF EXISTS public.can_access_calendar_contact(UUID, UUID);
