-- ============================================================
-- 080_sa5_resource_monitoring.sql
--
-- Phase SA5: Organization Resource Usage, Supabase Storage
-- Attribution, Infrastructure Monitoring & Capacity Management.
-- Additive only; preserves all existing CRM & platform data.
-- ============================================================

-- 1. Singleton Monitoring Configuration Table
CREATE TABLE IF NOT EXISTS public.platform_monitoring_config (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  measurement_frequency TEXT NOT NULL DEFAULT 'daily'
    CHECK (measurement_frequency IN ('manual', 'daily', 'hourly_6', 'hourly_12')),
  retention_days INTEGER NOT NULL DEFAULT 90
    CHECK (retention_days BETWEEN 7 AND 365),
  warning_threshold_pct INTEGER NOT NULL DEFAULT 70
    CHECK (warning_threshold_pct BETWEEN 1 AND 99),
  elevated_threshold_pct INTEGER NOT NULL DEFAULT 85
    CHECK (elevated_threshold_pct BETWEEN 1 AND 99),
  critical_threshold_pct INTEGER NOT NULL DEFAULT 95
    CHECK (critical_threshold_pct BETWEEN 1 AND 100),
  batch_size INTEGER NOT NULL DEFAULT 10
    CHECK (batch_size BETWEEN 1 AND 100),
  last_run_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_failure_at TIMESTAMPTZ,
  last_error TEXT,
  lock_owner TEXT,
  locked_until TIMESTAMPTZ,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.platform_monitoring_config (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.platform_monitoring_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS platform_monitoring_config_select ON public.platform_monitoring_config;
CREATE POLICY platform_monitoring_config_select ON public.platform_monitoring_config
  FOR SELECT USING (public.is_platform_admin('admin'));

DROP TRIGGER IF EXISTS set_updated_at ON public.platform_monitoring_config;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.platform_monitoring_config
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 2. Organization Usage Snapshots (one idempotent snapshot per org per UTC day)
CREATE TABLE IF NOT EXISTS public.organization_usage_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  snapshot_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'UTC')::DATE,
  measured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  measurement_status TEXT NOT NULL DEFAULT 'complete'
    CHECK (measurement_status IN ('complete', 'partial', 'failed')),
  methodology_version TEXT NOT NULL DEFAULT 'sa5-v1',
  estimated_db_bytes BIGINT NOT NULL DEFAULT 0 CHECK (estimated_db_bytes >= 0),
  attributed_media_bytes BIGINT NOT NULL DEFAULT 0 CHECK (attributed_media_bytes >= 0),
  total_tracked_bytes BIGINT GENERATED ALWAYS AS (estimated_db_bytes + attributed_media_bytes) STORED,
  media_object_count INTEGER NOT NULL DEFAULT 0 CHECK (media_object_count >= 0),
  storage_breakdown JSONB NOT NULL DEFAULT '{}'::JSONB,
  entity_counts JSONB NOT NULL DEFAULT '{}'::JSONB,
  ai_metrics JSONB NOT NULL DEFAULT '{}'::JSONB,
  workload_metrics JSONB NOT NULL DEFAULT '{}'::JSONB,
  completeness JSONB NOT NULL DEFAULT '{}'::JSONB,
  error_message TEXT,
  duration_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, snapshot_date)
);

CREATE INDEX IF NOT EXISTS idx_org_usage_snapshots_account_measured
  ON public.organization_usage_snapshots (account_id, measured_at DESC);

CREATE INDEX IF NOT EXISTS idx_org_usage_snapshots_date_bytes
  ON public.organization_usage_snapshots (snapshot_date DESC, total_tracked_bytes DESC);

ALTER TABLE public.organization_usage_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_usage_snapshots_select ON public.organization_usage_snapshots;
CREATE POLICY org_usage_snapshots_select ON public.organization_usage_snapshots
  FOR SELECT USING (public.is_platform_admin('admin'));

DROP TRIGGER IF EXISTS set_updated_at ON public.organization_usage_snapshots;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.organization_usage_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 3. Platform Infrastructure Snapshots (project-level DB/storage + optional API metrics)
CREATE TABLE IF NOT EXISTS public.platform_infrastructure_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'UTC')::DATE,
  measured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  total_estimated_tenant_db_bytes BIGINT NOT NULL DEFAULT 0,
  total_attributed_media_bytes BIGINT NOT NULL DEFAULT 0,
  unattributed_media_objects INTEGER NOT NULL DEFAULT 0,
  unattributed_media_bytes BIGINT NOT NULL DEFAULT 0,
  postgres_database_bytes BIGINT,
  unattributed_db_overhead_bytes BIGINT,
  supabase_metrics JSONB NOT NULL DEFAULT '{}'::JSONB,
  vercel_metrics JSONB NOT NULL DEFAULT '{}'::JSONB,
  measurement_status TEXT NOT NULL DEFAULT 'complete'
    CHECK (measurement_status IN ('complete', 'partial', 'failed')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (snapshot_date)
);

CREATE INDEX IF NOT EXISTS idx_platform_infra_snapshots_measured
  ON public.platform_infrastructure_snapshots (measured_at DESC);

ALTER TABLE public.platform_infrastructure_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS platform_infra_snapshots_select ON public.platform_infrastructure_snapshots;
CREATE POLICY platform_infra_snapshots_select ON public.platform_infrastructure_snapshots
  FOR SELECT USING (public.is_platform_admin('admin'));

DROP TRIGGER IF EXISTS set_updated_at ON public.platform_infrastructure_snapshots;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.platform_infrastructure_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 4. Concurrency Lock RPCs for Centralized Measurement
CREATE OR REPLACE FUNCTION public.acquire_monitoring_lock(
  p_owner TEXT,
  p_ttl_seconds INTEGER DEFAULT 300
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_acquired BOOLEAN := FALSE;
BEGIN
  UPDATE public.platform_monitoring_config
  SET lock_owner = p_owner,
      locked_until = NOW() + make_interval(secs => GREATEST(30, LEAST(p_ttl_seconds, 1800))),
      last_run_at = NOW()
  WHERE id = 1
    AND (locked_until IS NULL OR locked_until < NOW());

  IF FOUND THEN
    v_acquired := TRUE;
  END IF;

  RETURN v_acquired;
END;
$$;

ALTER FUNCTION public.acquire_monitoring_lock(TEXT, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.acquire_monitoring_lock(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_monitoring_lock(TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.release_monitoring_lock(
  p_owner TEXT,
  p_success BOOLEAN,
  p_error TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.platform_monitoring_config
  SET lock_owner = NULL,
      locked_until = NULL,
      last_success_at = CASE WHEN p_success THEN NOW() ELSE last_success_at END,
      last_failure_at = CASE WHEN p_success THEN last_failure_at ELSE NOW() END,
      last_error = CASE WHEN p_success THEN NULL ELSE LEFT(COALESCE(p_error, 'Measurement failed'), 500) END
  WHERE id = 1
    AND (lock_owner = p_owner OR lock_owner IS NULL);
END;
$$;

ALTER FUNCTION public.release_monitoring_lock(TEXT, BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_monitoring_lock(TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_monitoring_lock(TEXT, BOOLEAN, TEXT) TO service_role;

-- 5. Retention Pruning RPC
CREATE OR REPLACE FUNCTION public.prune_old_usage_snapshots()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_retention INTEGER;
  v_deleted_org INTEGER := 0;
  v_deleted_infra INTEGER := 0;
  v_cutoff DATE;
BEGIN
  SELECT retention_days INTO v_retention
  FROM public.platform_monitoring_config
  WHERE id = 1;

  v_retention := COALESCE(v_retention, 90);
  v_cutoff := (NOW() AT TIME ZONE 'UTC')::DATE - v_retention;

  DELETE FROM public.organization_usage_snapshots
  WHERE snapshot_date < v_cutoff;
  GET DIAGNOSTICS v_deleted_org = ROW_COUNT;

  DELETE FROM public.platform_infrastructure_snapshots
  WHERE snapshot_date < v_cutoff;
  GET DIAGNOSTICS v_deleted_infra = ROW_COUNT;

  RETURN v_deleted_org + v_deleted_infra;
END;
$$;

ALTER FUNCTION public.prune_old_usage_snapshots() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prune_old_usage_snapshots() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_old_usage_snapshots() TO service_role;

-- 6. Project-Level DB Size & Unattributed Storage Summary RPC
CREATE OR REPLACE FUNCTION public.measure_unattributed_storage_and_db_size()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
  v_pg_db_bytes BIGINT := 0;
  v_unattr_objects INTEGER := 0;
  v_unattr_bytes BIGINT := 0;
BEGIN
  SET LOCAL statement_timeout = '15s';

  v_pg_db_bytes := pg_database_size(current_database());

  SELECT
    COUNT(*)::INTEGER,
    COALESCE(SUM(COALESCE(NULLIF(o.metadata->>'size', '')::BIGINT, 0)), 0)::BIGINT
  INTO v_unattr_objects, v_unattr_bytes
  FROM storage.objects o
  WHERE (
    o.bucket_id = 'chat-media'
    AND NOT EXISTS (
      SELECT 1 FROM public.accounts a
      WHERE o.name LIKE ('account-' || a.id::TEXT || '/%')
    )
  )
  OR (
    o.bucket_id = 'flow-media'
    AND NOT EXISTS (
      SELECT 1 FROM public.accounts a
      WHERE o.name LIKE ('account-' || a.id::TEXT || '/%')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.account_id IS NOT NULL
        AND split_part(o.name, '/', 1) = p.user_id::TEXT
    )
  )
  OR (
    o.bucket_id = 'avatars'
    AND NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.account_id IS NOT NULL
        AND split_part(o.name, '/', 1) = p.user_id::TEXT
    )
  )
  OR (
    o.bucket_id NOT IN ('chat-media', 'flow-media', 'avatars')
    AND NOT EXISTS (
      SELECT 1 FROM public.accounts a
      WHERE o.name LIKE ('account-' || a.id::TEXT || '/%')
    )
  );

  RETURN jsonb_build_object(
    'postgres_database_bytes', v_pg_db_bytes,
    'unattributed_media_objects', v_unattr_objects,
    'unattributed_media_bytes', v_unattr_bytes
  );
END;
$$;

ALTER FUNCTION public.measure_unattributed_storage_and_db_size() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.measure_unattributed_storage_and_db_size() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measure_unattributed_storage_and_db_size() TO service_role;

-- 7. Per-Organization Snapshot Measurement RPC (pg_column_size + Storage + AI + Workload)
CREATE OR REPLACE FUNCTION public.measure_organization_usage_snapshot(
  p_account_id UUID,
  p_snapshot_date DATE DEFAULT (NOW() AT TIME ZONE 'UTC')::DATE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage, auth
AS $$
DECLARE
  v_start_ms BIGINT;
  v_duration_ms INTEGER;
  v_snapshot_id UUID;
  v_db_bytes BIGINT := 0;

  -- Entity counts
  v_members BIGINT := 0;
  v_contacts BIGINT := 0;
  v_conversations BIGINT := 0;
  v_messages BIGINT := 0;
  v_incoming_messages BIGINT := 0;
  v_outgoing_messages BIGINT := 0;
  v_deals BIGINT := 0;
  v_leads BIGINT := 0;
  v_pipelines BIGINT := 0;
  v_followups BIGINT := 0;
  v_calendar_events BIGINT := 0;
  v_broadcasts BIGINT := 0;
  v_automation_executions BIGINT := 0;
  v_flow_executions BIGINT := 0;
  v_notifications BIGINT := 0;
  v_ai_configs BIGINT := 0;
  v_knowledge_documents BIGINT := 0;
  v_knowledge_chunks BIGINT := 0;
  v_audit_logs BIGINT := 0;

  -- Storage breakdown
  v_chat_media_bytes BIGINT := 0;
  v_chat_media_objects INTEGER := 0;
  v_flow_media_bytes BIGINT := 0;
  v_flow_media_objects INTEGER := 0;
  v_avatars_bytes BIGINT := 0;
  v_avatars_objects INTEGER := 0;
  v_other_bytes BIGINT := 0;
  v_other_objects INTEGER := 0;
  v_total_media_bytes BIGINT := 0;
  v_total_media_objects INTEGER := 0;

  -- AI metrics
  v_ai_reply_requests BIGINT := 0;
  v_ai_class_requests BIGINT := 0;
  v_ai_input_tokens BIGINT := 0;
  v_ai_output_tokens BIGINT := 0;
  v_ai_total_tokens BIGINT := 0;
  v_ai_daily_requests BIGINT := 0;
  v_ai_monthly_requests BIGINT := 0;
  v_ai_provider TEXT := NULL;
  v_ai_model TEXT := NULL;

  -- Workload activity (24h / 30d)
  v_incoming_24h BIGINT := 0;
  v_outgoing_24h BIGINT := 0;
  v_auto_exec_24h BIGINT := 0;
  v_flow_exec_24h BIGINT := 0;
  v_broadcasts_30d BIGINT := 0;
  v_lead_events_24h BIGINT := 0;
  v_contacts_24h BIGINT := 0;
  v_deals_24h BIGINT := 0;
BEGIN
  SET LOCAL statement_timeout = '15s';
  v_start_ms := (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT;

  IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = p_account_id) THEN
    RAISE EXCEPTION 'Account % does not exist', p_account_id USING ERRCODE = 'P0002';
  END IF;

  -- A. Entity counts (verified tenant ownership)
  SELECT COUNT(*) INTO v_members FROM public.profiles WHERE account_id = p_account_id;
  SELECT COUNT(*), COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')
    INTO v_contacts, v_contacts_24h
    FROM public.contacts WHERE account_id = p_account_id;
  SELECT COUNT(*) INTO v_conversations FROM public.conversations WHERE account_id = p_account_id;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE m.direction = 'inbound'),
    COUNT(*) FILTER (WHERE m.direction = 'outbound'),
    COUNT(*) FILTER (WHERE m.direction = 'inbound' AND m.created_at >= NOW() - INTERVAL '24 hours'),
    COUNT(*) FILTER (WHERE m.direction = 'outbound' AND m.created_at >= NOW() - INTERVAL '24 hours')
  INTO v_messages, v_incoming_messages, v_outgoing_messages, v_incoming_24h, v_outgoing_24h
  FROM public.messages m
  INNER JOIN public.conversations c ON c.id = m.conversation_id
  WHERE c.account_id = p_account_id;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE lead_temperature <> 'unclassified' OR lead_score IS NOT NULL OR source = 'whatsapp'),
    COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')
  INTO v_deals, v_leads, v_deals_24h
  FROM public.deals WHERE account_id = p_account_id;

  SELECT COUNT(*) INTO v_pipelines FROM public.pipelines WHERE account_id = p_account_id;
  SELECT COUNT(*) INTO v_followups FROM public.lead_followups WHERE account_id = p_account_id;
  SELECT COUNT(*) INTO v_calendar_events FROM public.calendar_events WHERE account_id = p_account_id;
  SELECT COUNT(*), COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')
    INTO v_broadcasts, v_broadcasts_30d
    FROM public.broadcasts WHERE account_id = p_account_id;
  SELECT COUNT(*), COUNT(*) FILTER (WHERE executed_at >= NOW() - INTERVAL '24 hours')
    INTO v_automation_executions, v_auto_exec_24h
    FROM public.automation_logs WHERE account_id = p_account_id;
  SELECT COUNT(*), COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours')
    INTO v_flow_executions, v_flow_exec_24h
    FROM public.flow_runs WHERE account_id = p_account_id;
  SELECT COUNT(*) INTO v_notifications FROM public.notifications WHERE account_id = p_account_id;
  SELECT COUNT(*) INTO v_ai_configs FROM public.ai_configs WHERE account_id = p_account_id;
  SELECT COUNT(*) INTO v_knowledge_documents FROM public.ai_knowledge_documents WHERE account_id = p_account_id;
  SELECT COUNT(*) INTO v_knowledge_chunks FROM public.ai_knowledge_chunks WHERE account_id = p_account_id;
  SELECT COUNT(*) INTO v_audit_logs FROM public.platform_audit_logs WHERE target_account_id = p_account_id;
  SELECT COUNT(*) INTO v_lead_events_24h
    FROM public.lead_intelligence_events
    WHERE account_id = p_account_id AND created_at >= NOW() - INTERVAL '24 hours';

  -- B. Estimated database row payload size (pg_column_size) across all tenant tables
  -- Direct account_id tables + parent-joined child tables (zero double counting)
  SELECT
    COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.accounts t WHERE t.id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.profiles t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.contacts t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.tags t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.contact_tags t INNER JOIN public.contacts c ON c.id = t.contact_id WHERE c.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.custom_fields t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.contact_custom_values t INNER JOIN public.contacts c ON c.id = t.contact_id WHERE c.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.contact_notes t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.conversations t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.messages t INNER JOIN public.conversations c ON c.id = t.conversation_id WHERE c.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.message_reactions t INNER JOIN public.messages m ON m.id = t.message_id INNER JOIN public.conversations c ON c.id = m.conversation_id WHERE c.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.whatsapp_config t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.message_templates t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.pipelines t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.pipeline_stages t INNER JOIN public.pipelines p ON p.id = t.pipeline_id WHERE p.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.deals t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.broadcasts t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.broadcast_recipients t INNER JOIN public.broadcasts b ON b.id = t.broadcast_id WHERE b.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.automations t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.automation_steps t INNER JOIN public.automations a ON a.id = t.automation_id WHERE a.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.automation_logs t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.automation_pending_executions t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.flows t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.flow_nodes t INNER JOIN public.flows f ON f.id = t.flow_id WHERE f.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.flow_runs t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.flow_run_events t INNER JOIN public.flow_runs r ON r.id = t.run_id WHERE r.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.notifications t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.api_keys t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.webhook_endpoints t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.ai_configs t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.ai_knowledge_documents t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.ai_knowledge_chunks t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.ai_usage_log t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.quick_replies t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.calendar_event_types t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.calendar_events t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.calendar_event_history t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.appointment_message_templates t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.appointment_notification_rules t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.appointment_notification_logs t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.lead_intelligence_settings t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.lead_classification_history t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.lead_intelligence_rules t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.lead_intelligence_events t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.lead_followups t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.lead_scheduled_jobs t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.lead_ai_analysis_windows t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.lead_ai_usage_daily t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.organization_entitlements t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.account_invitations t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.account_owner_activations t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.whatsapp_coexistence_connections t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.whatsapp_connection_backups t WHERE t.account_id = p_account_id), 0)
    + COALESCE((SELECT SUM(pg_column_size(t.*)) FROM public.whatsapp_history_sync_chunks t WHERE t.account_id = p_account_id), 0)
  INTO v_db_bytes;

  -- C. Actual Supabase Media Storage Attribution (metadata->>'size')
  SELECT
    COUNT(*)::INTEGER,
    COALESCE(SUM(COALESCE(NULLIF(o.metadata->>'size', '')::BIGINT, 0)), 0)::BIGINT
  INTO v_chat_media_objects, v_chat_media_bytes
  FROM storage.objects o
  WHERE o.bucket_id = 'chat-media'
    AND o.name LIKE ('account-' || p_account_id::TEXT || '/%');

  SELECT
    COUNT(*)::INTEGER,
    COALESCE(SUM(COALESCE(NULLIF(o.metadata->>'size', '')::BIGINT, 0)), 0)::BIGINT
  INTO v_flow_media_objects, v_flow_media_bytes
  FROM storage.objects o
  WHERE o.bucket_id = 'flow-media'
    AND (
      o.name LIKE ('account-' || p_account_id::TEXT || '/%')
      OR split_part(o.name, '/', 1) IN (
        SELECT p.user_id::TEXT FROM public.profiles p WHERE p.account_id = p_account_id
      )
    );

  SELECT
    COUNT(*)::INTEGER,
    COALESCE(SUM(COALESCE(NULLIF(o.metadata->>'size', '')::BIGINT, 0)), 0)::BIGINT
  INTO v_avatars_objects, v_avatars_bytes
  FROM storage.objects o
  WHERE o.bucket_id = 'avatars'
    AND split_part(o.name, '/', 1) IN (
      SELECT p.user_id::TEXT FROM public.profiles p WHERE p.account_id = p_account_id
    );

  SELECT
    COUNT(*)::INTEGER,
    COALESCE(SUM(COALESCE(NULLIF(o.metadata->>'size', '')::BIGINT, 0)), 0)::BIGINT
  INTO v_other_objects, v_other_bytes
  FROM storage.objects o
  WHERE o.bucket_id NOT IN ('chat-media', 'flow-media', 'avatars')
    AND o.name LIKE ('account-' || p_account_id::TEXT || '/%');

  v_total_media_bytes := v_chat_media_bytes + v_flow_media_bytes + v_avatars_bytes + v_other_bytes;
  v_total_media_objects := v_chat_media_objects + v_flow_media_objects + v_avatars_objects + v_other_objects;

  -- D. AI Resource Monitoring
  SELECT provider, model INTO v_ai_provider, v_ai_model
  FROM public.ai_configs
  WHERE account_id = p_account_id
  LIMIT 1;

  SELECT
    COUNT(*),
    COALESCE(SUM(prompt_tokens), 0),
    COALESCE(SUM(completion_tokens), 0),
    COALESCE(SUM(total_tokens), 0),
    COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours'),
    COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')
  INTO v_ai_reply_requests, v_ai_input_tokens, v_ai_output_tokens, v_ai_total_tokens, v_ai_daily_requests, v_ai_monthly_requests
  FROM public.ai_usage_log
  WHERE account_id = p_account_id;

  SELECT
    COALESCE(SUM(request_count), 0),
    COALESCE(SUM(total_tokens), 0)
  INTO v_ai_class_requests, v_lead_events_24h
  FROM public.lead_ai_usage_daily
  WHERE account_id = p_account_id;

  v_ai_total_tokens := v_ai_total_tokens + v_lead_events_24h;

  -- Re-fetch lead_events_24h cleanly
  SELECT COUNT(*) INTO v_lead_events_24h
  FROM public.lead_intelligence_events
  WHERE account_id = p_account_id AND created_at >= NOW() - INTERVAL '24 hours';

  v_duration_ms := GREATEST(0, ((EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT - v_start_ms)::INTEGER);

  INSERT INTO public.organization_usage_snapshots (
    account_id,
    snapshot_date,
    measured_at,
    measurement_status,
    methodology_version,
    estimated_db_bytes,
    attributed_media_bytes,
    media_object_count,
    storage_breakdown,
    entity_counts,
    ai_metrics,
    workload_metrics,
    completeness,
    error_message,
    duration_ms
  )
  VALUES (
    p_account_id,
    p_snapshot_date,
    NOW(),
    'complete',
    'sa5-v1',
    v_db_bytes,
    v_total_media_bytes,
    v_total_media_objects,
    jsonb_build_object(
      'chat_media_bytes', v_chat_media_bytes,
      'chat_media_objects', v_chat_media_objects,
      'flow_media_bytes', v_flow_media_bytes,
      'flow_media_objects', v_flow_media_objects,
      'avatars_bytes', v_avatars_bytes,
      'avatars_objects', v_avatars_objects,
      'other_bytes', v_other_bytes,
      'other_objects', v_other_objects
    ),
    jsonb_build_object(
      'members', v_members,
      'contacts', v_contacts,
      'conversations', v_conversations,
      'messages', v_messages,
      'incoming_messages', v_incoming_messages,
      'outgoing_messages', v_outgoing_messages,
      'leads', v_leads,
      'deals', v_deals,
      'pipelines', v_pipelines,
      'followups', v_followups,
      'calendar_events', v_calendar_events,
      'broadcasts', v_broadcasts,
      'automation_executions', v_automation_executions,
      'flow_executions', v_flow_executions,
      'notifications', v_notifications,
      'ai_configs', v_ai_configs,
      'knowledge_documents', v_knowledge_documents,
      'knowledge_chunks', v_knowledge_chunks,
      'audit_logs', v_audit_logs
    ),
    jsonb_build_object(
      'total_requests', v_ai_reply_requests + v_ai_class_requests,
      'reply_requests', v_ai_reply_requests,
      'classification_requests', v_ai_class_requests,
      'input_tokens', v_ai_input_tokens,
      'output_tokens', v_ai_output_tokens,
      'total_tokens', v_ai_total_tokens,
      'daily_requests', v_ai_daily_requests,
      'monthly_requests', v_ai_monthly_requests,
      'provider', v_ai_provider,
      'model', v_ai_model
    ),
    jsonb_build_object(
      'incoming_messages_24h', v_incoming_24h,
      'outgoing_messages_24h', v_outgoing_24h,
      'ai_requests_24h', v_ai_daily_requests,
      'automation_executions_24h', v_auto_exec_24h,
      'flow_executions_24h', v_flow_exec_24h,
      'broadcasts_30d', v_broadcasts_30d,
      'lead_events_24h', v_lead_events_24h,
      'daily_record_growth', v_contacts_24h + v_incoming_24h + v_outgoing_24h + v_deals_24h
    ),
    jsonb_build_object(
      'db_measured', TRUE,
      'storage_measured', TRUE,
      'ai_measured', TRUE,
      'workload_measured', TRUE,
      'notes', 'Estimated DB bytes sum pg_column_size across verified tenant tables; shared indexes, TOAST, WAL, and catalogs are excluded.'
    ),
    NULL,
    v_duration_ms
  )
  ON CONFLICT (account_id, snapshot_date) DO UPDATE SET
    measured_at = EXCLUDED.measured_at,
    measurement_status = EXCLUDED.measurement_status,
    methodology_version = EXCLUDED.methodology_version,
    estimated_db_bytes = EXCLUDED.estimated_db_bytes,
    attributed_media_bytes = EXCLUDED.attributed_media_bytes,
    media_object_count = EXCLUDED.media_object_count,
    storage_breakdown = EXCLUDED.storage_breakdown,
    entity_counts = EXCLUDED.entity_counts,
    ai_metrics = EXCLUDED.ai_metrics,
    workload_metrics = EXCLUDED.workload_metrics,
    completeness = EXCLUDED.completeness,
    error_message = NULL,
    duration_ms = EXCLUDED.duration_ms,
    updated_at = NOW()
  RETURNING id INTO v_snapshot_id;

  RETURN v_snapshot_id;
END;
$$;

ALTER FUNCTION public.measure_organization_usage_snapshot(UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.measure_organization_usage_snapshot(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measure_organization_usage_snapshot(UUID, DATE) TO service_role;
