-- ============================================================
-- 083_fix_claim_ai_reply_slot_auto_assign.sql
--
-- Fixes the AI Auto-Reply + Auto-Assign conflict in
-- `public.claim_ai_reply_slot(uuid, integer)`.
--
-- Migration 053 previously checked unassigned threads only, which
-- caused `claim_ai_reply_slot` to return FALSE (after Gemini had
-- already generated a response) whenever Auto-Assign assigned a
-- counsellor to the conversation.
--
-- `ai_autoreply_disabled` is the authoritative per-conversation
-- AI pause/handoff flag; counsellor assignments are preserved.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.claim_ai_reply_slot(
  conversation_id uuid,
  max_replies integer
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH claimed AS (
    UPDATE public.conversations
    SET ai_reply_count = ai_reply_count + 1
    WHERE id = conversation_id
      AND ai_reply_count < max_replies
      AND NOT ai_autoreply_disabled
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM claimed);
$$;

ALTER FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ai_reply_slot(UUID, INTEGER) TO service_role;

COMMIT;
