-- Increase the configurable maximum AI auto-replies per conversation from 20 to 50.
-- Preserves existing default (3), all existing rows, and all other constraints.

DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.ai_configs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%auto_reply_max_per_conversation%'
  LOOP
    EXECUTE format('ALTER TABLE public.ai_configs DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE public.ai_configs
  ADD CONSTRAINT ai_configs_auto_reply_max_per_conversation_check
  CHECK (auto_reply_max_per_conversation BETWEEN 1 AND 50);