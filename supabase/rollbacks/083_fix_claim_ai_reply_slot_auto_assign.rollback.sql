-- ============================================================
-- 083_fix_claim_ai_reply_slot_auto_assign.rollback.sql
--
-- Restores the 053_ai_reply_integrity.sql version of
-- `public.claim_ai_reply_slot(uuid, integer)`.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.claim_ai_reply_slot(
  conversation_id uuid,
  max_replies integer
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH claimed AS (
    UPDATE conversations
    SET ai_reply_count = ai_reply_count + 1
    WHERE id = conversation_id
      AND ai_reply_count < max_replies
      AND NOT ai_autoreply_disabled
      AND assigned_agent_id IS NULL
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM claimed);
$$;

ALTER FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) TO service_role;

COMMIT;
