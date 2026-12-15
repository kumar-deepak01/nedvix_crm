import type { AccountContext } from '@/lib/auth/account'
import type {
  Deal,
  LeadClassificationHistoryItem,
  LeadFollowup,
  PipelineStage,
  Profile,
} from '@/types'
import { DATE_RANGE_PRESETS, type DateRangePreset } from './date-range'
import { computeFollowupIsOverdue, LEAD_FOLLOWUP_COLUMNS } from './followups'
import {
  buildSalesIntelligenceReport,
  computePreviousPeriodBounds,
  type SalesIntelligenceResult,
} from './analytics-engine'
import { resolveDateRangeBounds } from './date-range'
import { isValidIanaTimeZone } from '@/lib/calendar/validation'

export interface LoadAnalyticsParams {
  pipelineId: string
  dateRange?: string | null
  fromDate?: string | null
  toDate?: string | null
  timeZone?: string | null
  compare?: boolean
  assignedTo?: string | null
  source?: string | null
  stageId?: string | null
}

export interface LoadedPipelineAnalytics {
  stages: PipelineStage[]
  deals: Deal[]
  followups: LeadFollowup[]
  intelligence: SalesIntelligenceResult
}

export async function loadPipelineSalesIntelligence(
  ctx: AccountContext,
  params: LoadAnalyticsParams,
): Promise<LoadedPipelineAnalytics | null> {
  const { data: pipeline } = await ctx.supabase
    .from('pipelines')
    .select('id')
    .eq('id', params.pipelineId)
    .eq('account_id', ctx.accountId)
    .maybeSingle()

  if (!pipeline) return null

  const preset: DateRangePreset = (DATE_RANGE_PRESETS as readonly string[]).includes(
    params.dateRange ?? 'today',
  )
    ? ((params.dateRange ?? 'today') as DateRangePreset)
    : 'today'
  const tz =
    params.timeZone && isValidIanaTimeZone(params.timeZone) ? params.timeZone : 'UTC'

  const bounds = resolveDateRangeBounds({
    preset,
    timeZone: tz,
    fromDate: params.fromDate,
    toDate: params.toDate,
  })
  const prevBounds = params.compare
    ? computePreviousPeriodBounds(bounds.startIso, bounds.endIso)
    : { prevStartIso: null, prevEndIso: null }

  const earliestIso = prevBounds.prevStartIso ?? bounds.startIso
  const now = new Date()
  const nowIso = now.toISOString()

  let dealsQuery = ctx.supabase
    .from('deals')
    .select(
      'id, user_id, account_id, pipeline_id, stage_id, contact_id, conversation_id, assigned_to, title, value, currency, notes, expected_close_date, status, closed_at, lead_temperature, lead_score, classification_reason, classification_source, matched_rule_name, manual_override, source, last_customer_activity_at, stage_entered_at, last_decay_at, created_at, updated_at, contact:contacts(id, name, phone, email), assignee:profiles!deals_assigned_to_fkey(user_id, full_name, email, account_role)',
    )
    .eq('account_id', ctx.accountId)
    .eq('pipeline_id', params.pipelineId)
    .order('created_at', { ascending: false })
    .limit(5000)

  if (params.assignedTo === 'unassigned') {
    dealsQuery = dealsQuery.is('assigned_to', null)
  } else if (params.assignedTo && params.assignedTo !== 'all') {
    dealsQuery = dealsQuery.eq('assigned_to', params.assignedTo)
  }
  if (params.source && params.source !== 'all') {
    dealsQuery = dealsQuery.eq('source', params.source)
  }
  if (params.stageId && params.stageId !== 'all') {
    dealsQuery = dealsQuery.eq('stage_id', params.stageId)
  }

  let historyQuery = ctx.supabase
    .from('lead_classification_history')
    .select(
      'id, account_id, deal_id, actor_id, event_type, previous_temperature, new_temperature, previous_score, new_score, previous_stage_id, new_stage_id, matched_rule_id, matched_rule_name, event_id, classification_source, reason, created_at',
    )
    .eq('account_id', ctx.accountId)
    .order('created_at', { ascending: true })
    .limit(5000)

  if (earliestIso) {
    historyQuery = historyQuery.gte('created_at', earliestIso)
  }

  const [stagesRes, dealsRes, followupsRes, historyRes, profilesRes, eventsRes, settingsRes] =
    await Promise.all([
      ctx.supabase
        .from('pipeline_stages')
        .select('id, pipeline_id, name, position, color, is_won, is_lost, sla_hours, created_at')
        .eq('pipeline_id', params.pipelineId)
        .order('position', { ascending: true }),
      dealsQuery,
      ctx.supabase
        .from('lead_followups')
        .select(
          `${LEAD_FOLLOWUP_COLUMNS}, deal:deals(id, title, lead_temperature, lead_score, status, stage_id, pipeline_id), contact:contacts(id, name, phone)`,
        )
        .eq('account_id', ctx.accountId)
        .order('due_at', { ascending: true })
        .limit(2000),
      historyQuery,
      ctx.supabase
        .from('profiles')
        .select('user_id, full_name, email, account_role')
        .eq('account_id', ctx.accountId)
        .limit(200),
      ctx.supabase
        .from('calendar_events')
        .select('id, deal_id, title, start_at, status')
        .eq('account_id', ctx.accountId)
        .in('status', ['scheduled', 'confirmed'])
        .gte('start_at', nowIso)
        .lte('start_at', new Date(now.getTime() + 48 * 3600_000).toISOString())
        .limit(200),
      ctx.supabase
        .from('lead_intelligence_settings')
        .select('hot_to_warm_days')
        .eq('account_id', ctx.accountId)
        .maybeSingle(),
    ])

  const stages = (stagesRes.data ?? []) as PipelineStage[]
  const deals = (dealsRes.data ?? []) as unknown as Deal[]
  const dealIds = new Set(deals.map((d) => d.id))

  const followups = ((followupsRes.data ?? []) as unknown as LeadFollowup[])
    .filter((f) => dealIds.has(f.deal_id))
    .map((f) => ({
      ...f,
      is_overdue: computeFollowupIsOverdue(f, now),
    }))

  const history = ((historyRes.data ?? []) as LeadClassificationHistoryItem[]).filter((h) =>
    dealIds.has(h.deal_id),
  )

  // Compute verified first-response time (minutes) for up to 200 conversations
  const firstResponseMinutesByDeal = new Map<string, number>()
  const convToDealIds = new Map<string, string[]>()
  for (const d of deals) {
    if (!d.conversation_id) continue
    const list = convToDealIds.get(d.conversation_id) ?? []
    list.push(d.id)
    convToDealIds.set(d.conversation_id, list)
  }
  const convIds = Array.from(convToDealIds.keys()).slice(0, 200)
  if (convIds.length > 0) {
    const { data: msgRows } = await ctx.supabase
      .from('messages')
      .select('conversation_id, direction, created_at')
      .eq('account_id', ctx.accountId)
      .in('conversation_id', convIds)
      .order('created_at', { ascending: true })
      .limit(4000)

    const firstInbound = new Map<string, number>()
    const firstReply = new Map<string, number>()
    for (const m of msgRows ?? []) {
      const row = m as { conversation_id: string; direction: string; created_at: string }
      const ms = Date.parse(row.created_at)
      if (!Number.isFinite(ms)) continue
      if (row.direction === 'inbound') {
        if (!firstInbound.has(row.conversation_id)) {
          firstInbound.set(row.conversation_id, ms)
        }
      } else if (row.direction === 'outbound') {
        const inb = firstInbound.get(row.conversation_id)
        if (inb !== undefined && ms >= inb && !firstReply.has(row.conversation_id)) {
          firstReply.set(row.conversation_id, (ms - inb) / 60_000)
        }
      }
    }

    for (const [cid, mins] of firstReply.entries()) {
      for (const did of convToDealIds.get(cid) ?? []) {
        firstResponseMinutesByDeal.set(did, mins)
      }
    }
  }

  const intelligence = buildSalesIntelligenceReport({
    deals,
    stages,
    followups,
    history,
    profiles: (profilesRes.data ?? []) as Profile[],
    upcomingAppointments: (eventsRes.data ?? []) as Array<{
      id: string
      deal_id: string | null
      title: string
      start_at: string
      status: string
    }>,
    firstResponseMinutesByDeal,
    preset,
    fromDate: params.fromDate,
    toDate: params.toDate,
    timeZone: tz,
    compare: Boolean(params.compare),
    inactiveThresholdDays:
      (settingsRes.data as { hot_to_warm_days?: number } | null)?.hot_to_warm_days ?? 3,
    now,
  })

  return { stages, deals, followups, intelligence }
}
