-- Rollback for 071_ai_max_reply_limit_50.sql
-- Fails loudly if any workspace has a configured limit above 20 so existing
-- configurations are never silently modified or clamped.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.ai_configs WHERE auto_reply_max_per_conversation > 20
  ) THEN
    RAISE EXCEPTION 'Cannot rollback 071_ai_max_reply_limit_50: one or more ai_configs rows have auto_reply_max_per_conversation > 20';
  END IF;
END $$;

ALTER TABLE public.ai_configs
  DROP CONSTRAINT IF EXISTS ai_configs_auto_reply_max_per_conversation_check;

ALTER TABLE public.ai_configs
  ADD CONSTRAINT ai_configs_auto_reply_max_per_conversation_check
  CHECK (auto_reply_max_per_conversation BETWEEN 1 AND 20);