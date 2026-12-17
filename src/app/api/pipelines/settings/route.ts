import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { isValidIanaTimeZone } from '@/lib/calendar/validation'
import { DATE_BASIS_OPTIONS, DATE_RANGE_PRESETS } from '@/lib/pipelines/date-range'
import { checkAiClassificationQuota } from '@/lib/pipelines/ai-classifier'

const DEFAULT_SETTINGS = {
  is_enabled: false,
  classification_mode: 'rule_based' as const,
  default_date_range: 'today' as const,
  default_date_basis: 'created_at' as const,
  default_view: 'board' as const,
  timezone: null as string | null,
  default_pipeline_id: null as string | null,
  auto_create_deals: false,
  auto_create_pipeline_id: null as string | null,
  auto_create_stage_id: null as string | null,
  auto_create_default_temperature: 'unclassified' as const,
  auto_move_stages: false,
  auto_scoring_enabled: true,
  respect_manual_override: true,
  auto_followups_enabled: false,
  default_followup_due_minutes: 1440,
  decay_enabled: false,
  hot_to_warm_days: 3,
  warm_to_cold_days: 7,
  decay_skip_if_upcoming_appointment: true,
  decay_skip_if_pending_followup: true,
  reengagement_alerts_enabled: true,
  auto_whatsapp_followups_enabled: false,
  whatsapp_followup_max_attempts: 2,
  whatsapp_followup_min_interval_hours: 24,
  whatsapp_followup_business_hours_only: true,
  whatsapp_followup_business_start_hour: 9,
  whatsapp_followup_business_end_hour: 19,
  whatsapp_followup_stop_on_reply: true,
  whatsapp_followup_stop_on_conversion: true,
  internal_notifications_enabled: true,
  notify_on_hot_lead: true,
  notify_on_followup_due: true,
  notify_on_followup_overdue: true,
  notify_on_reengagement: true,
  notify_on_no_show: true,
  ai_classification_enabled: false,
  ai_analysis_window_minutes: 15,
  ai_suggestion_only: false,
  ai_min_confidence: 0.65,
  ai_daily_limit: 100,
  ai_monthly_limit: 2000,
  ai_max_context_messages: 15,
  ai_max_output_tokens: 600,
}

const patchSettingsSchema = z.object({
  is_enabled: z.boolean().optional(),
  classification_mode: z.enum(['rule_based', 'hybrid', 'full_ai']).optional(),
  default_date_range: z
    .enum(DATE_RANGE_PRESETS.filter((p) => p !== 'custom') as [string, ...string[]])
    .optional(),
  default_date_basis: z.enum(DATE_BASIS_OPTIONS).optional(),
  default_view: z.enum(['board', 'list', 'analytics']).optional(),
  timezone: z.string().max(100).nullable().optional(),
  default_pipeline_id: z.string().uuid().nullable().optional(),
  auto_create_deals: z.boolean().optional(),
  auto_create_pipeline_id: z.string().uuid().nullable().optional(),
  auto_create_stage_id: z.string().uuid().nullable().optional(),
  auto_create_default_temperature: z.enum(['hot', 'warm', 'cold', 'unclassified']).optional(),
  auto_move_stages: z.boolean().optional(),
  auto_scoring_enabled: z.boolean().optional(),
  respect_manual_override: z.boolean().optional(),
  auto_followups_enabled: z.boolean().optional(),
  default_followup_due_minutes: z.number().int().min(5).max(43200).optional(),
  decay_enabled: z.boolean().optional(),
  hot_to_warm_days: z.number().int().min(1).max(365).optional(),
  warm_to_cold_days: z.number().int().min(1).max(365).optional(),
  decay_skip_if_upcoming_appointment: z.boolean().optional(),
  decay_skip_if_pending_followup: z.boolean().optional(),
  reengagement_alerts_enabled: z.boolean().optional(),
  auto_whatsapp_followups_enabled: z.boolean().optional(),
  whatsapp_followup_max_attempts: z.number().int().min(1).max(10).optional(),
  whatsapp_followup_min_interval_hours: z.number().int().min(1).max(720).optional(),
  whatsapp_followup_business_hours_only: z.boolean().optional(),
  whatsapp_followup_business_start_hour: z.number().int().min(0).max(23).optional(),
  whatsapp_followup_business_end_hour: z.number().int().min(1).max(24).optional(),
  whatsapp_followup_stop_on_reply: z.boolean().optional(),
  whatsapp_followup_stop_on_conversion: z.boolean().optional(),
  internal_notifications_enabled: z.boolean().optional(),
  notify_on_hot_lead: z.boolean().optional(),
  notify_on_followup_due: z.boolean().optional(),
  notify_on_followup_overdue: z.boolean().optional(),
  notify_on_reengagement: z.boolean().optional(),
  notify_on_no_show: z.boolean().optional(),
  ai_classification_enabled: z.boolean().optional(),
  ai_analysis_window_minutes: z.number().int().min(1).max(1440).optional(),
  ai_suggestion_only: z.boolean().optional(),
  ai_min_confidence: z.number().min(0).max(1).optional(),
  ai_daily_limit: z.number().int().min(1).max(100000).optional(),
  ai_monthly_limit: z.number().int().min(1).max(1000000).optional(),
  ai_max_context_messages: z.number().int().min(1).max(50).optional(),
  ai_max_output_tokens: z.number().int().min(100).max(4000).optional(),
})

export async function GET() {
  try {
    const ctx = await requireRole('viewer')
    const [settingsRes, aiCfgRes] = await Promise.all([
      ctx.supabase
        .from('lead_intelligence_settings')
        .select(
          'account_id, is_enabled, classification_mode, default_date_range, default_date_basis, default_view, timezone, default_pipeline_id, auto_create_deals, auto_create_pipeline_id, auto_create_stage_id, auto_create_default_temperature, auto_move_stages, auto_scoring_enabled, respect_manual_override, auto_followups_enabled, default_followup_due_minutes, decay_enabled, hot_to_warm_days, warm_to_cold_days, decay_skip_if_upcoming_appointment, decay_skip_if_pending_followup, reengagement_alerts_enabled, auto_whatsapp_followups_enabled, whatsapp_followup_max_attempts, whatsapp_followup_min_interval_hours, whatsapp_followup_business_hours_only, whatsapp_followup_business_start_hour, whatsapp_followup_business_end_hour, whatsapp_followup_stop_on_reply, whatsapp_followup_stop_on_conversion, internal_notifications_enabled, notify_on_hot_lead, notify_on_followup_due, notify_on_followup_overdue, notify_on_reengagement, notify_on_no_show, ai_classification_enabled, ai_analysis_window_minutes, ai_suggestion_only, ai_min_confidence, ai_daily_limit, ai_monthly_limit, ai_max_context_messages, ai_max_output_tokens',
        )
        .eq('account_id', ctx.accountId)
        .maybeSingle(),
      ctx.supabase
        .from('ai_configs')
        .select('provider, model, is_active')
        .eq('account_id', ctx.accountId)
        .maybeSingle(),
    ])

    const resolvedSettings =
      settingsRes.error || !settingsRes.data
        ? { account_id: ctx.accountId, ...DEFAULT_SETTINGS }
        : settingsRes.data

    const quota = await checkAiClassificationQuota(
      ctx.supabase,
      ctx.accountId,
      Number((resolvedSettings as { ai_daily_limit?: number }).ai_daily_limit ?? 100),
      Number((resolvedSettings as { ai_monthly_limit?: number }).ai_monthly_limit ?? 2000),
    )

    const aiCfg = aiCfgRes.data as { provider?: string; model?: string; is_active?: boolean } | null
    return NextResponse.json({
      settings: resolvedSettings,
      aiProviderStatus: {
        configured: Boolean(aiCfg?.provider && aiCfg?.model),
        provider: aiCfg?.provider ?? null,
        model: aiCfg?.model ?? null,
        isActive: Boolean(aiCfg?.is_active),
        dailyUsed: quota.dailyUsed,
        monthlyUsed: quota.monthlyUsed,
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const raw = await request.json().catch(() => null)
    const parsed = patchSettingsSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid settings payload' },
        { status: 400 },
      )
    }

    const input = parsed.data
    if (input.timezone && !isValidIanaTimeZone(input.timezone)) {
      return NextResponse.json({ error: 'Invalid IANA timezone' }, { status: 400 })
    }

    if (input.default_pipeline_id) {
      const { data: defPipe } = await ctx.supabase
        .from('pipelines')
        .select('id')
        .eq('id', input.default_pipeline_id)
        .eq('account_id', ctx.accountId)
        .maybeSingle()
      if (!defPipe) {
        return NextResponse.json({ error: 'Default pipeline does not belong to this organization' }, { status: 400 })
      }
    }

    if (input.auto_create_pipeline_id) {
      const { data: pipe } = await ctx.supabase
        .from('pipelines')
        .select('id')
        .eq('id', input.auto_create_pipeline_id)
        .eq('account_id', ctx.accountId)
        .maybeSingle()
      if (!pipe) {
        return NextResponse.json({ error: 'Target pipeline does not belong to this organization' }, { status: 400 })
      }
    }

    if (input.auto_create_stage_id) {
      const { data: stage } = await ctx.supabase
        .from('pipeline_stages')
        .select('id, pipeline_id, pipelines!inner(account_id)')
        .eq('id', input.auto_create_stage_id)
        .eq('pipelines.account_id', ctx.accountId)
        .maybeSingle()
      if (!stage) {
        return NextResponse.json({ error: 'Initial stage does not belong to this organization' }, { status: 400 })
      }
      if (input.auto_create_pipeline_id && stage.pipeline_id !== input.auto_create_pipeline_id) {
        return NextResponse.json({ error: 'Initial stage does not belong to selected pipeline' }, { status: 400 })
      }
    }

    const { data, error } = await ctx.supabase
      .from('lead_intelligence_settings')
      .upsert(
        {
          account_id: ctx.accountId,
          ...input,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'account_id' },
      )
      .select(
        'account_id, is_enabled, classification_mode, default_date_range, default_date_basis, default_view, timezone, default_pipeline_id, auto_create_deals, auto_create_pipeline_id, auto_create_stage_id, auto_create_default_temperature, auto_move_stages, auto_scoring_enabled, respect_manual_override, auto_followups_enabled, default_followup_due_minutes, decay_enabled, hot_to_warm_days, warm_to_cold_days, decay_skip_if_upcoming_appointment, decay_skip_if_pending_followup, reengagement_alerts_enabled, auto_whatsapp_followups_enabled, whatsapp_followup_max_attempts, whatsapp_followup_min_interval_hours, whatsapp_followup_business_hours_only, whatsapp_followup_business_start_hour, whatsapp_followup_business_end_hour, whatsapp_followup_stop_on_reply, whatsapp_followup_stop_on_conversion, internal_notifications_enabled, notify_on_hot_lead, notify_on_followup_due, notify_on_followup_overdue, notify_on_reengagement, notify_on_no_show',
      )
      .single()

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ settings: data })
  } catch (error) {
    return toErrorResponse(error)
  }
}
