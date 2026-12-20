-- ============================================================
-- Rollback for 088_conversion_engine_and_goals.sql
-- ============================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_deals_conversion_engine ON public.deals;
DROP FUNCTION IF EXISTS public.enqueue_deal_conversion_on_stage_change();

DROP TABLE IF EXISTS public.conversion_business_events;
DROP TABLE IF EXISTS public.conversion_rules;
DROP TABLE IF EXISTS public.conversation_goal_completions;
DROP TABLE IF EXISTS public.conversation_goals;

COMMIT;
