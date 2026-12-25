import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { requireModuleEnabled } from '@/lib/platform/entitlements'
import {
  DATE_BASIS_OPTIONS,
  DATE_RANGE_PRESETS,
  QUICK_VIEWS,
  resolveDateRangeBounds,
  type DateBasis,
  type DateRangePreset,
  type QuickView,
} from '@/lib/pipelines/date-range'
import { getDayBoundsInTimeZone } from '@/lib/calendar/validation'
import { appendServerTiming, isServerPerfEnabled } from '@/lib/performance/server-metrics'
import type { Deal, PipelineStage } from '@/types'

function computeStageProbability(
  stage: PipelineStage,
  sortedStages: PipelineStage[],
): number {
  if (stage.is_won) return 1
  if (stage.is_lost) return 0
  const n = sortedStages.length
  if (n <= 1) return 1
  const index = sortedStages.findIndex((s) => s.id === stage.id)
  if (index < 0) return 0
  if (index === n - 1) return 1
  const slots = n - 1
  if (slots <= 1) return 0.1
  return 0.1 + (index / (slots - 1)) * 0.8
}

export async function GET(request: Request) {
  const perfEnabled = isServerPerfEnabled()
  const reqStartMs = perfEnabled ? performance.now() : 0
  try {
    const authStartMs = perfEnabled ? performance.now() : 0
    const ctx = await requireRole('viewer')
    await requireModuleEnabled(ctx.accountId, 'pipelines')
    const authMs = perfEnabled ? performance.now() - authStartMs : 0
    const handlerStartMs = perfEnabled ? performance.now() : 0
    const url = new URL(request.url)

    const pipelineId = url.searchParams.get('pipelineId')
    if (!pipelineId) {
      return NextResponse.json({ error: 'pipelineId is required' }, { status: 400 })
    }

    const rawPreset = url.searchParams.get('dateRange') ?? 'today'
    const dateRange: DateRangePreset = (DATE_RANGE_PRESETS as readonly string[]).includes(rawPreset)
      ? (rawPreset as DateRangePreset)
      : 'today'

    const rawBasis = url.searchParams.get('dateBasis') ?? 'created_at'
    const dateBasis: DateBasis = (DATE_BASIS_OPTIONS as readonly string[]).includes(rawBasis)
      ? (rawBasis as DateBasis)
      : 'created_at'

    const rawQuick = url.searchParams.get('quickView') ?? 'none'
    const quickView: QuickView = (QUICK_VIEWS as readonly string[]).includes(rawQuick)
      ? (rawQuick as QuickView)
      : 'none'

    const fromDate = url.searchParams.get('from')
    const toDate = url.searchParams.get('to')
    const timeZone = url.searchParams.get('tz') || 'UTC'
    const temperature = url.searchParams.get('temperature') || 'all'
    const stageId = url.searchParams.get('stageId') || 'all'
    const assignedTo = url.searchParams.get('assignedTo') || 'all'
    const source = url.searchParams.get('source') || 'all'
    const search = (url.searchParams.get('search') || '').trim().toLowerCase()
    const sortBy = url.searchParams.get('sortBy') || 'created_at'
    const sortDir = url.searchParams.get('sortDir') === 'asc' ? 'asc' : 'desc'
    const page = Math.max(1, Number(url.searchParams.get('page') || '1') || 1)
    const pageSize = Math.min(200, Math.max(10, Number(url.searchParams.get('pageSize') || '50') || 50))

    // Verify pipeline belongs to caller's account
    const { data: pipeline, error: pipeErr } = await ctx.supabase
      .from('pipelines')
      .select('id')
      .eq('id', pipelineId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (pipeErr || !pipeline) {
      return NextResponse.json({ error: 'Pipeline not found' }, { status: 404 })
    }

    const [stagesRes, dealsRes] = await Promise.all([
      ctx.supabase
        .from('pipeline_stages')
        .select('id, pipeline_id, name, position, color, is_won, is_lost, sla_hours, created_at')
        .eq('pipeline_id', pipelineId)
        .order('position', { ascending: true }),
      ctx.supabase
        .from('deals')
        .select(
          'id, user_id, account_id, pipeline_id, stage_id, contact_id, conversation_id, assigned_to, title, value, currency, notes, expected_close_date, status, closed_at, lead_temperature, lead_score, classification_reason, classification_source, matched_rule_name, manual_override, source, last_customer_activity_at, stage_entered_at, last_decay_at, auto_created, ai_analysis_status, ai_last_analyzed_at, ai_intent_summary, ai_suggested_action, ai_evidence, ai_objections, ai_confidence, ai_human_attention_required, ai_pending_suggestion, created_at, updated_at, contact:contacts(id, name, phone, email), assignee:profiles!deals_assigned_to_fkey(user_id, full_name, email, account_role)',
        )
        .eq('account_id', ctx.accountId)
        .eq('pipeline_id', pipelineId)
        .order('created_at', { ascending: false })
        .limit(2000),
    ])

    if (dealsRes.error) {
      return NextResponse.json({ error: dealsRes.error.message }, { status: 500 })
    }

    const stages = (stagesRes.data ?? []) as PipelineStage[]
    const allDeals = (dealsRes.data ?? []) as unknown as Deal[]

    // Resolve effective date window (All Active Leads and Follow-up quick views bypass Today creation filter)
    let effectiveStartIso: string | null = null
    let effectiveEndIso: string | null = null
    let effectiveBasis: DateBasis = dateBasis

    const isFollowupQuickView =
      quickView === 'followup_due_today' || quickView === 'overdue_followup'

    if (quickView === 'todays_new_leads') {
      const bounds = resolveDateRangeBounds({ preset: 'today', timeZone })
      effectiveStartIso = bounds.startIso
      effectiveEndIso = bounds.endIso
      effectiveBasis = 'created_at'
    } else if (quickView !== 'all_active_leads' && !isFollowupQuickView) {
      const bounds = resolveDateRangeBounds({
        preset: dateRange,
        timeZone,
        fromDate,
        toDate,
      })
      effectiveStartIso = bounds.startIso
      effectiveEndIso = bounds.endIso
    }

    let followupDealIds: Set<string> | null = null
    if (isFollowupQuickView) {
      const now = new Date()
      let fq = ctx.supabase
        .from('lead_followups')
        .select('deal_id')
        .eq('account_id', ctx.accountId)
        .eq('status', 'pending')

      if (quickView === 'followup_due_today') {
        const dayBounds = getDayBoundsInTimeZone(now, timeZone)
        fq = fq.gte('due_at', dayBounds.startOfDayIso).lte('due_at', dayBounds.endOfDayIso)
      } else {
        fq = fq.lt('due_at', now.toISOString())
      }

      const { data: fuRows } = await fq.limit(1000)
      followupDealIds = new Set<string>(
        (fuRows ?? []).map((r) => (r as { deal_id: string }).deal_id),
      )
    }

    // Filter base set (date + stage + agent + source + search + non-temperature quickView)
    const baseFiltered = allDeals.filter((d) => {
      if (effectiveStartIso || effectiveEndIso) {
        const rawTs =
          effectiveBasis === 'last_customer_activity_at'
            ? d.last_customer_activity_at
            : effectiveBasis === 'stage_entered_at'
              ? d.stage_entered_at ?? d.created_at
              : effectiveBasis === 'closed_at'
                ? d.closed_at
                : d.created_at
        if (!rawTs) return false
        const ms = Date.parse(rawTs)
        if (!Number.isFinite(ms)) return false
        if (effectiveStartIso && ms < Date.parse(effectiveStartIso)) return false
        if (effectiveEndIso && ms > Date.parse(effectiveEndIso)) return false
      }

      if (quickView === 'all_active_leads' && d.status !== 'open') return false
      if (followupDealIds && !followupDealIds.has(d.id)) return false
      if (quickView === 'unassigned' && d.assigned_to) return false
      if (quickView === 'won' && d.status !== 'won') return false
      if (quickView === 'lost' && d.status !== 'lost') return false

      if (stageId !== 'all' && d.stage_id !== stageId) return false
      if (assignedTo === 'unassigned' && d.assigned_to) return false
      if (assignedTo !== 'all' && assignedTo !== 'unassigned' && d.assigned_to !== assignedTo) return false
      if (source !== 'all' && (d.source || 'manual') !== source) return false

      if (search) {
        const hay = [
          d.title,
          d.contact?.name,
          d.contact?.phone,
          d.classification_reason,
          d.matched_rule_name,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(search)) return false
      }
      return true
    })

    // Summary counts from baseFiltered so clicking a temperature card doesn't zero out sibling cards
    const summary = {
      total: baseFiltered.length,
      hot: baseFiltered.filter((d) => (d.lead_temperature ?? 'unclassified') === 'hot').length,
      warm: baseFiltered.filter((d) => (d.lead_temperature ?? 'unclassified') === 'warm').length,
      cold: baseFiltered.filter((d) => (d.lead_temperature ?? 'unclassified') === 'cold').length,
      unclassified: baseFiltered.filter(
        (d) => (d.lead_temperature ?? 'unclassified') === 'unclassified',
      ).length,
    }

    const activeTempFilter =
      quickView === 'hot' ||
      quickView === 'warm' ||
      quickView === 'cold' ||
      quickView === 'unclassified'
        ? quickView
        : temperature !== 'all'
          ? temperature
          : null

    const filtered = activeTempFilter
      ? baseFiltered.filter(
          (d) => (d.lead_temperature ?? 'unclassified') === activeTempFilter,
        )
      : baseFiltered

    // Sort
    const sorted = [...filtered].sort((a, b) => {
      let av: number | string = 0
      let bv: number | string = 0
      switch (sortBy) {
        case 'lead_score':
          av = a.lead_score ?? -1
          bv = b.lead_score ?? -1
          break
        case 'value':
          av = Number(a.value || 0)
          bv = Number(b.value || 0)
          break
        case 'last_customer_activity_at':
          av = a.last_customer_activity_at ? Date.parse(a.last_customer_activity_at) : 0
          bv = b.last_customer_activity_at ? Date.parse(b.last_customer_activity_at) : 0
          break
        case 'title':
          av = (a.title || '').toLowerCase()
          bv = (b.title || '').toLowerCase()
          break
        default:
          av = Date.parse(a.created_at) || 0
          bv = Date.parse(b.created_at) || 0
      }
      if (av < bv) return sortDir === 'asc' ? -1 : 1
      if (av > bv) return sortDir === 'asc' ? 1 : -1
      return 0
    })

    // Database-backed analytics on filtered set
    const activeDeals = filtered.filter((d) => d.status !== 'lost')
    const openDeals = activeDeals.filter((d) => d.status !== 'won')
    const totalValue = activeDeals.reduce((s, d) => s + Number(d.value || 0), 0)
    const avgValue = activeDeals.length > 0 ? totalValue / activeDeals.length : 0
    const stageById = new Map(stages.map((s) => [s.id, s]))
    const weightedValue = openDeals.reduce((s, d) => {
      const st = stageById.get(d.stage_id)
      if (!st) return s
      return s + Number(d.value || 0) * computeStageProbability(st, stages)
    }, 0)

    const wonDeals = filtered.filter((d) => d.status === 'won')
    const lostDeals = filtered.filter((d) => d.status === 'lost')
    const wonValue = wonDeals.reduce((s, d) => s + Number(d.value || 0), 0)
    const lostValue = lostDeals.reduce((s, d) => s + Number(d.value || 0), 0)
    const closedTotal = wonDeals.length + lostDeals.length
    const conversionRate = closedTotal > 0 ? (wonDeals.length / closedTotal) * 100 : 0

    // Date-wise lead generation
    const byDayMap = new Map<string, number>()
    for (const d of filtered) {
      const day = d.created_at.slice(0, 10)
      byDayMap.set(day, (byDayMap.get(day) ?? 0) + 1)
    }
    const leadsByDay = Array.from(byDayMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, count]) => ({ date, count }))

    // Lead aging buckets for open deals
    const nowMs = Date.now()
    const aging = { under1d: 0, days1to3: 0, days3to7: 0, over7d: 0 }
    for (const d of openDeals) {
      const refTs = d.last_customer_activity_at || d.created_at
      const ageDays = (nowMs - Date.parse(refTs)) / 86_400_000
      if (ageDays < 1) aging.under1d++
      else if (ageDays < 3) aging.days1to3++
      else if (ageDays < 7) aging.days3to7++
      else aging.over7d++
    }

    // Source breakdown
    const sourceMap = new Map<string, { source: string; count: number; won: number; value: number }>()
    for (const d of filtered) {
      const key = d.source || 'manual'
      const cur = sourceMap.get(key) ?? { source: key, count: 0, won: 0, value: 0 }
      cur.count++
      if (d.status === 'won') cur.won++
      cur.value += Number(d.value || 0)
      sourceMap.set(key, cur)
    }

    const startIdx = (page - 1) * pageSize
    const pagedDeals = sorted.slice(startIdx, startIdx + pageSize)

    const res = NextResponse.json({
      deals: pagedDeals,
      totalCount: sorted.length,
      page,
      pageSize,
      summary,
      analytics: {
        totalValue,
        avgValue,
        weightedValue,
        wonCount: wonDeals.length,
        wonValue,
        lostCount: lostDeals.length,
        lostValue,
        conversionRate,
        leadsByDay,
        aging,
        sources: Array.from(sourceMap.values()),
        temperatureDistribution: {
          hot: filtered.filter((d) => (d.lead_temperature ?? 'unclassified') === 'hot').length,
          warm: filtered.filter((d) => (d.lead_temperature ?? 'unclassified') === 'warm').length,
          cold: filtered.filter((d) => (d.lead_temperature ?? 'unclassified') === 'cold').length,
          unclassified: filtered.filter(
            (d) => (d.lead_temperature ?? 'unclassified') === 'unclassified',
          ).length,
        },
        stageDistribution: stages.map((st) => {
          const stDeals = filtered.filter((d) => d.stage_id === st.id)
          return {
            stageId: st.id,
            name: st.name,
            color: st.color,
            count: stDeals.length,
            value: stDeals.reduce((s, d) => s + Number(d.value || 0), 0),
          }
        }),
      },
    })
    if (perfEnabled) {
      appendServerTiming(res.headers, [
        { name: 'auth', durMs: authMs },
        { name: 'handler', durMs: performance.now() - handlerStartMs },
        { name: 'total', durMs: performance.now() - reqStartMs },
      ])
    }
    return res
  } catch (error) {
    return toErrorResponse(error)
  }
}
