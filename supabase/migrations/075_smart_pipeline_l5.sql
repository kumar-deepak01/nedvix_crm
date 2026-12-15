-- ============================================================
-- 075_smart_pipeline_l5.sql — Smart Pipeline L5
-- Optional Hybrid / Full AI Lead Classification, 15m Coalescing Window & Quotas
-- Additive & backward-compatible. Preserves 072–074.
-- ============================================================

-- 1. Refine automatic WhatsApp deal deduplication so legitimate multiple open
--    manual deals with source='whatsapp' are never blocked.
ALTER TABLE deals
  ADD COLUMN IF NOT EXISTS auto_created BOOLEAN NOT NULL DEFAULT false;

DROP INDEX IF EXISTS idx_deals_auto_open_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_deals_auto_open_unique
  ON deals(account_id, contact_id, pipeline_id)
  WHERE status = 'open' AND contact_id IS NOT NULL AND auto_created = true;

-- 2. AI Lead Insights & Suggestion columns on deals (zero fabricated defaults)
ALTER TABLE deals
  ADD COLUMN IF NOT EXISTS ai_analysis_status TEXT NULL,
  ADD COLUMN IF NOT EXISTS ai_last_analyzed_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS ai_intent_summary TEXT NULL,
  ADD COLUMN IF NOT EXISTS ai_suggested_action TEXT NULL,
  ADD COLUMN IF NOT EXISTS ai_evidence JSONB NULL,
  ADD COLUMN IF NOT EXISTS ai_objections JSONB NULL,
  ADD COLUMN IF NOT EXISTS ai_confidence NUMERIC(4,3) NULL,
  ADD COLUMN IF NOT EXISTS ai_human_attention_required BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ai_pending_suggestion JSONB NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.deals'::regclass
      AND conname = 'deals_ai_analysis_status_check'
  ) THEN
    ALTER TABLE deals
      ADD CONSTRAINT deals_ai_analysis_status_check
      CHECK (
        ai_analysis_status IS NULL OR ai_analysis_status IN (
          'not_analyzed', 'pending_window', 'queued', 'processing',
          'completed', 'suggested', 'skipped_quota', 'failed'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.deals'::regclass
      AND conname = 'deals_ai_confidence_check'
  ) THEN
    ALTER TABLE deals
      ADD CONSTRAINT deals_ai_confidence_check
      CHECK (ai_confidence IS NULL OR (ai_confidence >= 0 AND ai_confidence <= 1));
  END IF;
END $$;

-- 3. Extend lead_intelligence_settings with L5 AI controls (disabled by default)
ALTER TABLE lead_intelligence_settings
  ADD COLUMN IF NOT EXISTS ai_classification_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ai_analysis_window_minutes INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS ai_suggestion_only BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ai_min_confidence NUMERIC(4,3) NOT NULL DEFAULT 0.650,
  ADD COLUMN IF NOT EXISTS ai_daily_limit INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS ai_monthly_limit INTEGER NOT NULL DEFAULT 2000,
  ADD COLUMN IF NOT EXISTS ai_max_context_messages INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS ai_max_output_tokens INTEGER NOT NULL DEFAULT 600;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.lead_intelligence_settings'::regclass
      AND conname = 'lead_intel_settings_ai_limits_check'
  ) THEN
    ALTER TABLE lead_intelligence_settings
      ADD CONSTRAINT lead_intel_settings_ai_limits_check
      CHECK (
        ai_analysis_window_minutes BETWEEN 1 AND 1440
        AND ai_min_confidence >= 0 AND ai_min_confidence <= 1
        AND ai_daily_limit BETWEEN 1 AND 100000
        AND ai_monthly_limit BETWEEN 1 AND 1000000
        AND ai_max_context_messages BETWEEN 1 AND 50
        AND ai_max_output_tokens BETWEEN 100 AND 4000
      );
  END IF;
END $$;

-- 4. Extend lead_scheduled_jobs.job_type for AI classification jobs
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  SELECT conname INTO v_conname
  FROM pg_constraint
  WHERE conrelid = 'public.lead_scheduled_jobs'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) ILIKE '%job_type%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.lead_scheduled_jobs DROP CONSTRAINT %I', v_conname);
  END IF;
END $$;

ALTER TABLE lead_scheduled_jobs
  ADD CONSTRAINT lead_scheduled_jobs_job_type_check
  CHECK (job_type IN ('create_followup', 'send_whatsapp_followup', 'followup_due_reminder', 'analyze_lead_ai'));

-- 5. Independent 15-minute message coalescing window per (account_id, deal_id)
CREATE TABLE IF NOT EXISTS lead_ai_analysis_windows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  conversation_id UUID NULL REFERENCES conversations(id) ON DELETE SET NULL,
  first_pending_message_at TIMESTAMPTZ NOT NULL,
  window_expires_at TIMESTAMPTZ NOT NULL,
  pending_message_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'collecting'
    CHECK (status IN ('collecting', 'queued', 'processing', 'completed', 'failed')),
  last_error TEXT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, deal_id)
);

CREATE INDEX IF NOT EXISTS idx_lead_ai_windows_due
  ON lead_ai_analysis_windows(status, window_expires_at ASC)
  WHERE status IN ('collecting', 'queued');

ALTER TABLE lead_ai_analysis_windows ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_ai_windows_select ON lead_ai_analysis_windows;
CREATE POLICY lead_ai_windows_select ON lead_ai_analysis_windows
  FOR SELECT USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON lead_ai_analysis_windows;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON lead_ai_analysis_windows
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 6. Separate AI Lead Classification usage tracking (does NOT touch AI auto-reply quota)
CREATE TABLE IF NOT EXISTS lead_ai_usage_daily (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  usage_date DATE NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, usage_date)
);

ALTER TABLE lead_ai_usage_daily ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_ai_usage_select ON lead_ai_usage_daily;
CREATE POLICY lead_ai_usage_select ON lead_ai_usage_daily
  FOR SELECT USING (is_account_member(account_id));

-- 7. Extend classification history for AI auditability
ALTER TABLE lead_classification_history
  ADD COLUMN IF NOT EXISTS provider TEXT NULL,
  ADD COLUMN IF NOT EXISTS model TEXT NULL,
  ADD COLUMN IF NOT EXISTS ai_confidence NUMERIC(4,3) NULL,
  ADD COLUMN IF NOT EXISTS application_mode TEXT NULL;

-- 8. Atomic AI classification quota claim RPC (service_role only)
CREATE OR REPLACE FUNCTION public.claim_lead_ai_quota(
  p_account_id UUID,
  p_usage_date DATE,
  p_daily_limit INTEGER,
  p_monthly_limit INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_daily_count INTEGER;
  v_monthly_count INTEGER;
  v_month_start DATE;
BEGIN
  INSERT INTO public.lead_ai_usage_daily (account_id, usage_date, request_count, total_tokens)
  VALUES (p_account_id, p_usage_date, 0, 0)
  ON CONFLICT (account_id, usage_date) DO NOTHING;

  SELECT request_count INTO v_daily_count
  FROM public.lead_ai_usage_daily
  WHERE account_id = p_account_id AND usage_date = p_usage_date
  FOR UPDATE;

  IF v_daily_count >= GREATEST(1, COALESCE(p_daily_limit, 100)) THEN
    RETURN false;
  END IF;

  v_month_start := date_trunc('month', p_usage_date)::date;
  SELECT COALESCE(SUM(request_count), 0)::integer INTO v_monthly_count
  FROM public.lead_ai_usage_daily
  WHERE account_id = p_account_id
    AND usage_date >= v_month_start
    AND usage_date <= p_usage_date;

  IF v_monthly_count >= GREATEST(1, COALESCE(p_monthly_limit, 2000)) THEN
    RETURN false;
  END IF;

  UPDATE public.lead_ai_usage_daily
  SET request_count = request_count + 1,
      updated_at = now()
  WHERE account_id = p_account_id AND usage_date = p_usage_date;

  RETURN true;
END;
$$;

ALTER FUNCTION public.claim_lead_ai_quota(UUID, DATE, INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_lead_ai_quota(UUID, DATE, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_lead_ai_quota(UUID, DATE, INTEGER, INTEGER) TO service_role;
