-- ============================================================
-- 088_conversion_engine_and_goals.sql
--
-- Additive migration for:
--   1. Defense-in-depth server-only grants on `organization_integrations`
--   2. `conversation_goals` (AI & hybrid business outcome goals)
--   3. `conversation_goal_completions` (atomic deduplication & audit)
--   4. `conversion_rules` (provider-independent Simple/Advanced rules)
--   5. `conversion_business_events` (neutral business event queue)
--   6. Failure-isolated `trg_deals_conversion_engine` (no provider or
--      Purchase logic in SQL; never blocks normal CRM stage updates)
-- ============================================================

BEGIN;

-- 1. Defense-in-depth: ensure zero browser/PostgREST access to organization_integrations
REVOKE ALL ON public.organization_integrations FROM PUBLIC, authenticated, anon;
DROP POLICY IF EXISTS org_integrations_admin_select ON public.organization_integrations;
DROP POLICY IF EXISTS org_integrations_admin_write ON public.organization_integrations;

-- 2. Organization Conversation Goals
CREATE TABLE IF NOT EXISTS public.conversation_goals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  industry_template TEXT,
  description TEXT NOT NULL DEFAULT '',
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  mode TEXT NOT NULL DEFAULT 'automatic'
    CHECK (mode IN ('automatic', 'approval_required')),
  required_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  required_intent TEXT NOT NULL DEFAULT '',
  keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_phrases JSONB NOT NULL DEFAULT '[]'::jsonb,
  negative_phrases JSONB NOT NULL DEFAULT '[]'::jsonb,
  min_confidence NUMERIC(4,3) NOT NULL DEFAULT 0.700
    CHECK (min_confidence >= 0 AND min_confidence <= 1),
  target_pipeline_id UUID REFERENCES public.pipelines(id) ON DELETE SET NULL,
  target_stage_id UUID REFERENCES public.pipeline_stages(id) ON DELETE SET NULL,
  target_temperature TEXT
    CHECK (target_temperature IN ('hot', 'warm', 'cold', 'unclassified')),
  score_delta INTEGER NOT NULL DEFAULT 0
    CHECK (score_delta >= -100 AND score_delta <= 100),
  crm_milestone TEXT NOT NULL DEFAULT 'qualified_lead',
  conversion_eligible BOOLEAN NOT NULL DEFAULT true,
  allow_requalification BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_conversation_goals_account_enabled
  ON public.conversation_goals (account_id, is_enabled);

ALTER TABLE public.conversation_goals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversation_goals_member_select ON public.conversation_goals;
CREATE POLICY conversation_goals_member_select
  ON public.conversation_goals
  FOR SELECT
  TO authenticated
  USING (public.is_account_member(account_id, 'viewer'));

DROP POLICY IF EXISTS conversation_goals_admin_write ON public.conversation_goals;
CREATE POLICY conversation_goals_admin_write
  ON public.conversation_goals
  FOR ALL
  TO authenticated
  USING (public.is_account_member(account_id, 'admin'))
  WITH CHECK (public.is_account_member(account_id, 'admin'));

-- 3. Goal Completions (atomic deduplication)
CREATE TABLE IF NOT EXISTS public.conversation_goal_completions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  goal_id UUID NOT NULL REFERENCES public.conversation_goals(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'completed'
    CHECK (status IN ('pending_approval', 'completed', 'rejected')),
  confidence NUMERIC(4,3) NOT NULL DEFAULT 1.000,
  evaluation_source TEXT NOT NULL DEFAULT 'hybrid',
  extracted_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  score_applied INTEGER NOT NULL DEFAULT 0,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_goal_completions_account_contact
  ON public.conversation_goal_completions (account_id, contact_id, completed_at DESC);

ALTER TABLE public.conversation_goal_completions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS goal_completions_member_select ON public.conversation_goal_completions;
CREATE POLICY goal_completions_member_select
  ON public.conversation_goal_completions
  FOR SELECT
  TO authenticated
  USING (public.is_account_member(account_id, 'viewer'));

-- 4. Provider-Independent Conversion Rules
CREATE TABLE IF NOT EXISTS public.conversion_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  source_type TEXT NOT NULL
    CHECK (source_type IN (
      'ai_goal',
      'rule_qualification',
      'pipeline_stage',
      'appointment_confirmed',
      'appointment_completed',
      'verified_payment',
      'deal_won',
      'manual_qualification'
    )),
  goal_id UUID REFERENCES public.conversation_goals(id) ON DELETE SET NULL,
  pipeline_id UUID REFERENCES public.pipelines(id) ON DELETE SET NULL,
  stage_id UUID REFERENCES public.pipeline_stages(id) ON DELETE SET NULL,
  conditions JSONB NOT NULL DEFAULT '{}'::jsonb,
  provider TEXT NOT NULL DEFAULT 'meta_ads',
  provider_event_name TEXT NOT NULL DEFAULT 'QualifiedLead',
  delivery_mode TEXT NOT NULL DEFAULT 'automatic'
    CHECK (delivery_mode IN ('automatic', 'require_approval', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_conversion_rules_account_enabled
  ON public.conversion_rules (account_id, is_enabled, source_type);

ALTER TABLE public.conversion_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversion_rules_admin_select ON public.conversion_rules;
CREATE POLICY conversion_rules_admin_select
  ON public.conversion_rules
  FOR SELECT
  TO authenticated
  USING (public.is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS conversion_rules_admin_write ON public.conversion_rules;
CREATE POLICY conversion_rules_admin_write
  ON public.conversion_rules
  FOR ALL
  TO authenticated
  USING (public.is_account_member(account_id, 'admin'))
  WITH CHECK (public.is_account_member(account_id, 'admin'));

-- 5. Neutral Business Event Queue (processed centrally by TypeScript engine)
CREATE TABLE IF NOT EXISTS public.conversion_business_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  deal_id UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  pipeline_id UUID REFERENCES public.pipelines(id) ON DELETE SET NULL,
  stage_id UUID REFERENCES public.pipeline_stages(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processed', 'skipped', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_conversion_business_events_pending
  ON public.conversion_business_events (status, created_at)
  WHERE status = 'pending';

ALTER TABLE public.conversion_business_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_business_events FROM PUBLIC, authenticated, anon;

-- 6. Failure-isolated AFTER UPDATE trigger on public.deals
--    Enqueues ONLY a neutral business event when opt-in integration/rules
--    are active; never evaluates provider logic or Purchase in SQL and
--    never aborts normal CRM stage movement on error.
CREATE OR REPLACE FUNCTION public.enqueue_deal_conversion_on_stage_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_source_type TEXT;
  v_idem TEXT;
BEGIN
  IF NEW.contact_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NOT (
    (NEW.stage_id IS DISTINCT FROM OLD.stage_id)
    OR (NEW.status = 'won' AND OLD.status IS DISTINCT FROM 'won')
  ) THEN
    RETURN NEW;
  END IF;

  -- Fast opt-in guard: exit immediately unless org enabled sharing or rules
  IF NOT EXISTS (
    SELECT 1
    FROM public.organization_integrations
    WHERE account_id = NEW.account_id
      AND status = 'connected'
      AND event_sharing_enabled = true
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.conversion_rules
    WHERE account_id = NEW.account_id
      AND is_enabled = true
      AND delivery_mode <> 'disabled'
  ) THEN
    RETURN NEW;
  END IF;

  v_source_type := CASE
    WHEN NEW.status = 'won' AND OLD.status IS DISTINCT FROM 'won' THEN 'deal_won'
    ELSE 'pipeline_stage'
  END;

  v_idem := v_source_type
    || ':' || NEW.id::text
    || ':' || COALESCE(NEW.stage_id::text, '')
    || ':' || COALESCE(NEW.status, '');

  INSERT INTO public.conversion_business_events (
    account_id,
    source_type,
    contact_id,
    conversation_id,
    deal_id,
    pipeline_id,
    stage_id,
    idempotency_key,
    status
  ) VALUES (
    NEW.account_id,
    v_source_type,
    NEW.contact_id,
    NEW.conversation_id,
    NEW.id,
    NEW.pipeline_id,
    NEW.stage_id,
    v_idem,
    'pending'
  )
  ON CONFLICT (account_id, idempotency_key) DO NOTHING;

  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    RAISE WARNING '[conversion-engine] enqueue failed for deal %: %', NEW.id, SQLERRM;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_deals_conversion_engine ON public.deals;
CREATE TRIGGER trg_deals_conversion_engine
  AFTER UPDATE OF stage_id, status ON public.deals
  FOR EACH ROW
  EXECUTE FUNCTION public.enqueue_deal_conversion_on_stage_change();

COMMIT;

