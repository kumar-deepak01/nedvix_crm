-- ============================================================
-- 072_smart_pipeline_l1.sql — Smart Pipeline L1 Foundation
-- Additive & backward-compatible: preserves all existing pipelines,
-- stages, deals, and RLS policies. Existing deals remain
-- `unclassified` with `lead_score = NULL` (Unscored).
-- ============================================================

-- 1. Configurable stage metadata on pipeline_stages
ALTER TABLE pipeline_stages
  ADD COLUMN IF NOT EXISTS is_won BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_lost BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sla_hours INTEGER NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pipeline_stages'::regclass
      AND conname = 'pipeline_stages_sla_hours_positive'
  ) THEN
    ALTER TABLE pipeline_stages
      ADD CONSTRAINT pipeline_stages_sla_hours_positive
      CHECK (sla_hours IS NULL OR sla_hours > 0);
  END IF;
END $$;

-- 2. Lead intelligence columns on deals
ALTER TABLE deals
  ADD COLUMN IF NOT EXISTS lead_temperature TEXT NOT NULL DEFAULT 'unclassified',
  ADD COLUMN IF NOT EXISTS lead_score INTEGER NULL,
  ADD COLUMN IF NOT EXISTS classification_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS classification_source TEXT NOT NULL DEFAULT 'unclassified',
  ADD COLUMN IF NOT EXISTS matched_rule_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS manual_override BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS last_customer_activity_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS stage_entered_at TIMESTAMPTZ NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.deals'::regclass
      AND conname = 'deals_lead_temperature_check'
  ) THEN
    ALTER TABLE deals
      ADD CONSTRAINT deals_lead_temperature_check
      CHECK (lead_temperature IN ('hot', 'warm', 'cold', 'unclassified'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.deals'::regclass
      AND conname = 'deals_lead_score_check'
  ) THEN
    ALTER TABLE deals
      ADD CONSTRAINT deals_lead_score_check
      CHECK (lead_score IS NULL OR (lead_score >= 0 AND lead_score <= 100));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.deals'::regclass
      AND conname = 'deals_classification_source_check'
  ) THEN
    ALTER TABLE deals
      ADD CONSTRAINT deals_classification_source_check
      CHECK (classification_source IN ('unclassified', 'manual', 'rule', 'ai', 'event'));
  END IF;
END $$;

-- Stamp stage_entered_at whenever stage_id changes on deals
CREATE OR REPLACE FUNCTION public.deals_stamp_stage_entered_at()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
    NEW.stage_entered_at = now();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS deals_stamp_stage_entered_at ON deals;
CREATE TRIGGER deals_stamp_stage_entered_at
  BEFORE UPDATE OF stage_id ON deals
  FOR EACH ROW
  EXECUTE FUNCTION public.deals_stamp_stage_entered_at();

CREATE INDEX IF NOT EXISTS idx_deals_account_pipeline_created
  ON deals(account_id, pipeline_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_deals_account_temperature
  ON deals(account_id, lead_temperature);

CREATE INDEX IF NOT EXISTS idx_deals_account_activity
  ON deals(account_id, last_customer_activity_at DESC);

-- 3. Organization-level Smart Lead Intelligence settings
CREATE TABLE IF NOT EXISTS lead_intelligence_settings (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  is_enabled BOOLEAN NOT NULL DEFAULT false,
  classification_mode TEXT NOT NULL DEFAULT 'rule_based'
    CHECK (classification_mode IN ('rule_based', 'hybrid', 'full_ai')),
  default_date_range TEXT NOT NULL DEFAULT 'today'
    CHECK (default_date_range IN (
      'today', 'yesterday', 'last_7_days', 'last_14_days', 'last_30_days',
      'this_week', 'last_week', 'this_month', 'last_month',
      'this_quarter', 'this_year', 'all_time'
    )),
  default_date_basis TEXT NOT NULL DEFAULT 'created_at'
    CHECK (default_date_basis IN (
      'created_at', 'last_customer_activity_at', 'stage_entered_at', 'closed_at'
    )),
  default_view TEXT NOT NULL DEFAULT 'board'
    CHECK (default_view IN ('board', 'list', 'analytics')),
  timezone TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE lead_intelligence_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_intelligence_settings_select ON lead_intelligence_settings;
CREATE POLICY lead_intelligence_settings_select ON lead_intelligence_settings
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS lead_intelligence_settings_insert ON lead_intelligence_settings;
CREATE POLICY lead_intelligence_settings_insert ON lead_intelligence_settings
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS lead_intelligence_settings_update ON lead_intelligence_settings;
CREATE POLICY lead_intelligence_settings_update ON lead_intelligence_settings
  FOR UPDATE USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS lead_intelligence_settings_delete ON lead_intelligence_settings;
CREATE POLICY lead_intelligence_settings_delete ON lead_intelligence_settings
  FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON lead_intelligence_settings;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON lead_intelligence_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 4. Lead classification & stage audit history
CREATE TABLE IF NOT EXISTS lead_classification_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  actor_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  previous_temperature TEXT NULL,
  new_temperature TEXT NULL,
  previous_score INTEGER NULL,
  new_score INTEGER NULL,
  previous_stage_id UUID NULL,
  new_stage_id UUID NULL,
  reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lead_class_history_deal
  ON lead_classification_history(account_id, deal_id, created_at DESC);

ALTER TABLE lead_classification_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_classification_history_select ON lead_classification_history;
CREATE POLICY lead_classification_history_select ON lead_classification_history
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS lead_classification_history_insert ON lead_classification_history;
CREATE POLICY lead_classification_history_insert ON lead_classification_history
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));