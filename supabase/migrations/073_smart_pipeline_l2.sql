-- ============================================================
-- 073_smart_pipeline_l2.sql — Smart Pipeline L2 (Rule-Based Engine)
-- Additive & backward-compatible. Reuses 072_smart_pipeline_l1.sql.
-- ============================================================

-- 1. Extend lead_intelligence_settings with L2 controls (all auto-mutations
--    default to disabled until explicitly configured by an admin).
ALTER TABLE lead_intelligence_settings
  ADD COLUMN IF NOT EXISTS auto_create_deals BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_create_pipeline_id UUID NULL REFERENCES pipelines(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS auto_create_stage_id UUID NULL REFERENCES pipeline_stages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS auto_create_default_temperature TEXT NOT NULL DEFAULT 'unclassified',
  ADD COLUMN IF NOT EXISTS auto_move_stages BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_scoring_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS respect_manual_override BOOLEAN NOT NULL DEFAULT true;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.lead_intelligence_settings'::regclass
      AND conname = 'lead_intel_settings_default_temp_check'
  ) THEN
    ALTER TABLE lead_intelligence_settings
      ADD CONSTRAINT lead_intel_settings_default_temp_check
      CHECK (auto_create_default_temperature IN ('hot', 'warm', 'cold', 'unclassified'));
  END IF;
END $$;

-- 2. Prevent concurrent duplicate automatic WhatsApp deals while preserving
--    all manually created deals and legitimate multiple manual WhatsApp deals.
ALTER TABLE deals
  ADD COLUMN IF NOT EXISTS auto_created BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS idx_deals_auto_open_unique
  ON deals(account_id, contact_id, pipeline_id)
  WHERE status = 'open' AND contact_id IS NOT NULL AND auto_created = true;

-- 3. Deterministic classification rules table
CREATE TABLE IF NOT EXISTS lead_intelligence_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NULL,
  trigger_event TEXT NOT NULL DEFAULT 'customer_message'
    CHECK (trigger_event IN ('customer_message', 'new_enquiry')),
  condition_logic TEXT NOT NULL DEFAULT 'AND'
    CHECK (condition_logic IN ('AND', 'OR')),
  conditions JSONB NOT NULL DEFAULT '{}'::jsonb,
  actions JSONB NOT NULL DEFAULT '{}'::jsonb,
  priority INTEGER NOT NULL DEFAULT 100,
  stop_on_match BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_greeting_rule BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lead_intel_rules_account_priority
  ON lead_intelligence_rules(account_id, is_active, priority ASC, created_at ASC);

ALTER TABLE lead_intelligence_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_intel_rules_select ON lead_intelligence_rules;
CREATE POLICY lead_intel_rules_select ON lead_intelligence_rules
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS lead_intel_rules_insert ON lead_intelligence_rules;
CREATE POLICY lead_intel_rules_insert ON lead_intelligence_rules
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS lead_intel_rules_update ON lead_intelligence_rules;
CREATE POLICY lead_intel_rules_update ON lead_intelligence_rules
  FOR UPDATE USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS lead_intel_rules_delete ON lead_intelligence_rules;
CREATE POLICY lead_intel_rules_delete ON lead_intelligence_rules
  FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON lead_intelligence_rules;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON lead_intelligence_rules
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 4. Durable event deduplication & recovery log
CREATE TABLE IF NOT EXISTS lead_intelligence_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  contact_id UUID NULL REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id UUID NULL REFERENCES conversations(id) ON DELETE SET NULL,
  deal_id UUID NULL REFERENCES deals(id) ON DELETE SET NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processed', 'failed', 'skipped')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  processed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_lead_intel_events_status
  ON lead_intelligence_events(account_id, status, created_at DESC);

ALTER TABLE lead_intelligence_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_intel_events_select ON lead_intelligence_events;
CREATE POLICY lead_intel_events_select ON lead_intelligence_events
  FOR SELECT USING (is_account_member(account_id));

-- 5. Extend classification history with rule & event provenance
ALTER TABLE lead_classification_history
  ADD COLUMN IF NOT EXISTS matched_rule_id UUID NULL REFERENCES lead_intelligence_rules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS matched_rule_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS event_id UUID NULL REFERENCES lead_intelligence_events(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS classification_source TEXT NOT NULL DEFAULT 'manual';