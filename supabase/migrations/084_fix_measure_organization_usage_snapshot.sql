-- ============================================================
-- 084_fix_measure_organization_usage_snapshot.sql
--
-- Fixes confirmed schema column mismatches in
-- public.measure_organization_usage_snapshot(UUID, DATE):
--   1. public.messages uses sender_type ('customer' vs <> 'customer'),
--      not direction ('inbound' / 'outbound').
--   2. public.automation_logs uses created_at, not executed_at.
--
-- Preserves all security settings, RLS, grants, and project-level
-- measurement behavior from 080_sa5_resource_monitoring.sql.
-- ============================================================

BEGIN;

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
    COUNT(*) FILTER (WHERE m.sender_type = 'customer'),
    COUNT(*) FILTER (WHERE m.sender_type <> 'customer'),
    COUNT(*) FILTER (WHERE m.sender_type = 'customer' AND m.created_at >= NOW() - INTERVAL '24 hours'),
    COUNT(*) FILTER (WHERE m.sender_type <> 'customer' AND m.created_at >= NOW() - INTERVAL '24 hours')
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
  SELECT COUNT(*), COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')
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

COMMIT;
