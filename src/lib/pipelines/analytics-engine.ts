import type {
  Deal,
  LeadClassificationHistoryItem,
  LeadFollowup,
  LeadTemperature,
  PipelineStage,
  Profile,
} from '@/types'
import {
  resolveDateRangeBounds,
  type DateRangePreset,
} from './date-range'
import { computeDealAging } from './aging-and-decay'
import { computeFollowupIsOverdue } from './followups'
import { isValidIanaTimeZone } from '@/lib/calendar/validation'

export interface PeriodDelta {
  current: number
  previous: number
  absolute: number
  percent: number | null
  direction: 'up' | 'down' | 'flat'
}

export interface FunnelStageMetric {
  stageId: string
  name: string
  color: string
  position: number
  isWon: boolean
  enteredCount: number
  progressedCount: number
  currentCount: number
  conversionRate: number
  dropOffCount: number
  dropOffRate: number
  avgDurationHours: number | null
}

export interface AgentPerformanceRow {
  userId: string | null
  name: string
  assignedLeads: number
  openLeads: number
  hotLeads: number
  warmLeads: number
  coldLeads: number
  wonDeals: number
  lostDeals: number
  conversionRate: number
  followupsCompleted: number
  overdueFollowups: number
  avgConversionDurationHours: number | null
  avgFirstResponseMinutes: number | null
}

export interface SourcePerformanceRow {
  source: string
  leadsCount: number
  qualifiedCount: number
  hotCount: number
  wonCount: number
  conversionRate: number
  revenue: number
}

export interface AttentionOpportunityItem {
  category:
    | 'hot_no_action'
    | 'unassigned_hot'
    | 'overdue_followup'
    | 'stuck_in_stage'
    | 'recently_reengaged'
    | 'upcoming_appointment'
    | 'inactive_valuable'
    | 'needs_classification'
  dealId: string
  title: string
  contactLabel: string
  meta: string
  value: number
}

export interface SalesIntelligenceResult {
  period: {
    preset: string
    startIso: string | null
    endIso: string | null
    compareEnabled: boolean
    prevStartIso: string | null
    prevEndIso: string | null
    timeZone: string
  }
  kpis: {
    totalLeads: number
    uniqueContacts: number
    newLeads: number
    hotLeads: number
    warmLeads: number
    coldLeads: number
    unclassifiedLeads: number
    openDeals: number
    wonDeals: number
    lostDeals: number
    conversionRate: number
    conversionDenominator: 'closed_deals'
    overallWinRate: number
    avgDealValue: number
    pipelineValue: number
    weightedPipelineValue: number
    avgConversionDurationHours: number | null
    avgFirstResponseMinutes: number | null
    followupsDue: number
    overdueFollowups: number
    completedFollowups: number
    reengagedLeads: number
    inactiveLeads: number
  }
  comparisons: {
    newLeads: PeriodDelta
    wonDeals: PeriodDelta
    pipelineValue: PeriodDelta
    conversionRate: PeriodDelta
    completedFollowups: PeriodDelta
  } | null
  trends: {
    daily: Array<{
      bucket: string
      created: number
      won: number
      lost: number
      hot: number
      warm: number
      cold: number
      unclassified: number
    }>
    weekly: Array<{ bucket: string; created: number; won: number; lost: number }>
    monthly: Array<{ bucket: string; created: number; won: number; lost: number }>
    historicalTemperature: Array<{
      bucket: string
      hot: number
      warm: number
      cold: number
      unclassified: number
    }>
    followupCompletion: Array<{ bucket: string; completed: number; pending: number }>
  }
  distributions: {
    temperature: Record<LeadTemperature, number>
    wonVsLost: { won: number; lost: number; open: number }
    aging: { under1d: number; days1to3: number; days3to7: number; over7d: number }
    stageDistribution: Array<{
      stageId: string
      name: string
      color: string
      count: number
      value: number
      avgDurationHours: number | null
    }>
  }
  funnel: {
    stages: FunnelStageMetric[]
    finalWonCount: number
    hasIncompleteHistory: boolean
  }
  agentPerformance: AgentPerformanceRow[]
  sourcePerformance: SourcePerformanceRow[]
  opportunities: AttentionOpportunityItem[]
}

export function computePreviousPeriodBounds(
  startIso: string | null,
  endIso: string | null,
): { prevStartIso: string | null; prevEndIso: string | null } {
  if (!startIso || !endIso) return { prevStartIso: null, prevEndIso: null }
  const startMs = Date.parse(startIso)
  const endMs = Date.parse(endIso)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { prevStartIso: null, prevEndIso: null }
  }
  const durationMs = endMs - startMs
  const prevEndMs = startMs - 1
  const prevStartMs = prevEndMs - durationMs
  return {
    prevStartIso: new Date(prevStartMs).toISOString(),
    prevEndIso: new Date(prevEndMs).toISOString(),
  }
}

export function computeDelta(current: number, previous: number): PeriodDelta {
  const absolute = current - previous
  const percent = previous === 0 ? null : Number(((absolute / previous) * 100).toFixed(1))
  const direction = absolute > 0 ? 'up' : absolute < 0 ? 'down' : 'flat'
  return { current, previous, absolute, percent, direction }
}

function createBucketFormatter(timeZone: string): (iso: string) => string {
  const tz = isValidIanaTimeZone(timeZone) ? timeZone : 'UTC'
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return (iso: string) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
    const parts = dtf.formatToParts(d)
    const y = parts.find((p) => p.type === 'year')?.value ?? '1970'
    const m = parts.find((p) => p.type === 'month')?.value ?? '01'
    const day = parts.find((p) => p.type === 'day')?.value ?? '01'
    return `${y}-${m}-${day}`
  }
}

function formatWeekBucket(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`)
  if (Number.isNaN(d.getTime())) return ymd
  const day = d.getUTCDay()
  const diff = (day + 6) % 7
  d.setUTCDate(d.getUTCDate() - diff)
  return d.toISOString().slice(0, 10)
}

function computeStageProbability(stage: PipelineStage, sortedStages: PipelineStage[]): number {
  if (stage.is_won) return 1
  if (stage.is_lost) return 0
  const n = sortedStages.length
  if (n <= 1) return 1
  const idx = sortedStages.findIndex((s) => s.id === stage.id)
  if (idx < 0) return 0
  if (idx === n - 1) return 1
  const slots = n - 1
  if (slots <= 1) return 0.1
  return 0.1 + (idx / (slots - 1)) * 0.8
}

export interface AnalyticsEngineInput {
  deals: Deal[]
  stages: PipelineStage[]
  followups: LeadFollowup[]
  history: LeadClassificationHistoryItem[]
  profiles: Profile[]
  upcomingAppointments?: Array<{
    id: string
    deal_id: string | null
    title: string
    start_at: string
    status: string
  }>
  firstResponseMinutesByDeal?: Map<string, number>
  preset: DateRangePreset
  fromDate?: string | null
  toDate?: string | null
  timeZone?: string
  compare?: boolean
  inactiveThresholdDays?: number
  now?: Date
}

function inRange(iso: string | null | undefined, startMs: number | null, endMs: number | null): boolean {
  if (startMs === null && endMs === null) return true
  if (!iso) return false
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return false
  if (startMs !== null && ms < startMs) return false
  if (endMs !== null && ms > endMs) return false
  return true
}

export function buildSalesIntelligenceReport(input: AnalyticsEngineInput): SalesIntelligenceResult {
  const now = input.now ?? new Date()
  const nowMs = now.getTime()
  const tz = input.timeZone && isValidIanaTimeZone(input.timeZone) ? input.timeZone : 'UTC'
  const sortedStages = [...input.stages].sort((a, b) => a.position - b.position)
  const stageById = new Map(sortedStages.map((s) => [s.id, s]))
  const inactiveDaysThreshold = Math.max(1, input.inactiveThresholdDays ?? 3)

  const bounds = resolveDateRangeBounds({
    preset: input.preset,
    timeZone: tz,
    fromDate: input.fromDate,
    toDate: input.toDate,
    now,
  })
  const startMs = bounds.startIso ? Date.parse(bounds.startIso) : null
  const endMs = bounds.endIso ? Date.parse(bounds.endIso) : null

  const { prevStartIso, prevEndIso } = input.compare
    ? computePreviousPeriodBounds(bounds.startIso, bounds.endIso)
    : { prevStartIso: null, prevEndIso: null }
  const prevStartMs = prevStartIso ? Date.parse(prevStartIso) : null
  const prevEndMs = prevEndIso ? Date.parse(prevEndIso) : null

  // Deals created in selected period
  const periodDeals = input.deals.filter((d) => inRange(d.created_at, startMs, endMs))
  const periodHistory = input.history.filter((h) => inRange(h.created_at, startMs, endMs))
  const periodFollowups = input.followups.filter((f) => inRange(f.due_at, startMs, endMs))

  const uniqueContactIds = new Set(
    periodDeals.map((d) => d.contact_id).filter((id): id is string => Boolean(id)),
  )

  const hotDeals = periodDeals.filter((d) => (d.lead_temperature ?? 'unclassified') === 'hot')
  const warmDeals = periodDeals.filter((d) => (d.lead_temperature ?? 'unclassified') === 'warm')
  const coldDeals = periodDeals.filter((d) => (d.lead_temperature ?? 'unclassified') === 'cold')
  const unclassifiedDeals = periodDeals.filter(
    (d) => (d.lead_temperature ?? 'unclassified') === 'unclassified',
  )

  const openDeals = periodDeals.filter((d) => (d.status ?? 'open') === 'open')
  const wonDeals = periodDeals.filter((d) => d.status === 'won')
  const lostDeals = periodDeals.filter((d) => d.status === 'lost')
  const activeDeals = periodDeals.filter((d) => d.status !== 'lost')

  const closedCount = wonDeals.length + lostDeals.length
  const conversionRate = closedCount > 0 ? Number(((wonDeals.length / closedCount) * 100).toFixed(1)) : 0
  const overallWinRate =
    periodDeals.length > 0 ? Number(((wonDeals.length / periodDeals.length) * 100).toFixed(1)) : 0

  const pipelineValue = activeDeals.reduce((sum, d) => sum + Number(d.value || 0), 0)
  const avgDealValue = activeDeals.length > 0 ? pipelineValue / activeDeals.length : 0
  const weightedPipelineValue = openDeals.reduce((sum, d) => {
    const st = stageById.get(d.stage_id)
    if (!st) return sum
    return sum + Number(d.value || 0) * computeStageProbability(st, sortedStages)
  }, 0)

  const convDurations = wonDeals
    .map((d) => {
      const end = d.closed_at ?? d.updated_at
      if (!end) return null
      const diff = (Date.parse(end) - Date.parse(d.created_at)) / 3_600_000
      return Number.isFinite(diff) && diff >= 0 ? diff : null
    })
    .filter((v): v is number => v !== null)
  const avgConversionDurationHours =
    convDurations.length > 0
      ? Number((convDurations.reduce((a, b) => a + b, 0) / convDurations.length).toFixed(1))
      : null

  const firstRespVals = periodDeals
    .map((d) => input.firstResponseMinutesByDeal?.get(d.id) ?? null)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0)
  const avgFirstResponseMinutes =
    firstRespVals.length > 0
      ? Number((firstRespVals.reduce((a, b) => a + b, 0) / firstRespVals.length).toFixed(1))
      : null

  const followupsDue = periodFollowups.filter((f) => f.status === 'pending').length
  const overdueFollowups = input.followups.filter((f) => computeFollowupIsOverdue(f, now)).length
  const completedFollowups = input.followups.filter(
    (f) => f.status === 'completed' && inRange(f.completed_at ?? f.updated_at, startMs, endMs),
  ).length

  const reengagedDealIds = new Set(
    periodHistory.filter((h) => h.event_type === 'reengaged').map((h) => h.deal_id),
  )

  const inactiveLeads = openDeals.filter((d) => {
    const refIso = d.last_customer_activity_at ?? d.created_at
    const diffDays = (nowMs - Date.parse(refIso)) / 86_400_000
    return Number.isFinite(diffDays) && diffDays >= inactiveDaysThreshold
  }).length

  // Period comparison
  let comparisons: SalesIntelligenceResult['comparisons'] = null
  if (input.compare && prevStartMs !== null && prevEndMs !== null) {
    const prevDeals = input.deals.filter((d) => inRange(d.created_at, prevStartMs, prevEndMs))
    const prevWon = prevDeals.filter((d) => d.status === 'won')
    const prevLost = prevDeals.filter((d) => d.status === 'lost')
    const prevClosed = prevWon.length + prevLost.length
    const prevConv = prevClosed > 0 ? Number(((prevWon.length / prevClosed) * 100).toFixed(1)) : 0
    const prevVal = prevDeals
      .filter((d) => d.status !== 'lost')
      .reduce((s, d) => s + Number(d.value || 0), 0)
    const prevCompletedFu = input.followups.filter(
      (f) => f.status === 'completed' && inRange(f.completed_at ?? f.updated_at, prevStartMs, prevEndMs),
    ).length

    comparisons = {
      newLeads: computeDelta(periodDeals.length, prevDeals.length),
      wonDeals: computeDelta(wonDeals.length, prevWon.length),
      pipelineValue: computeDelta(pipelineValue, prevVal),
      conversionRate: computeDelta(conversionRate, prevConv),
      completedFollowups: computeDelta(completedFollowups, prevCompletedFu),
    }
  }

  const formatBucketYmd = createBucketFormatter(tz)
  // Daily / Weekly / Monthly trends
  const dailyMap = new Map<
    string,
    { bucket: string; created: number; won: number; lost: number; hot: number; warm: number; cold: number; unclassified: number }
  >()
  for (const d of periodDeals) {
    const b = formatBucketYmd(d.created_at)
    const row = dailyMap.get(b) ?? {
      bucket: b,
      created: 0,
      won: 0,
      lost: 0,
      hot: 0,
      warm: 0,
      cold: 0,
      unclassified: 0,
    }
    row.created += 1
    if (d.status === 'won') row.won += 1
    if (d.status === 'lost') row.lost += 1
    const temp = d.lead_temperature ?? 'unclassified'
    row[temp] += 1
    dailyMap.set(b, row)
  }
  const daily = Array.from(dailyMap.values()).sort((a, b) => a.bucket.localeCompare(b.bucket))

  const weeklyMap = new Map<string, { bucket: string; created: number; won: number; lost: number }>()
  const monthlyMap = new Map<string, { bucket: string; created: number; won: number; lost: number }>()
  for (const d of daily) {
    const wk = formatWeekBucket(d.bucket)
    const wRow = weeklyMap.get(wk) ?? { bucket: wk, created: 0, won: 0, lost: 0 }
    wRow.created += d.created
    wRow.won += d.won
    wRow.lost += d.lost
    weeklyMap.set(wk, wRow)

    const mo = d.bucket.slice(0, 7)
    const mRow = monthlyMap.get(mo) ?? { bucket: mo, created: 0, won: 0, lost: 0 }
    mRow.created += d.created
    mRow.won += d.won
    mRow.lost += d.lost
    monthlyMap.set(mo, mRow)
  }

  // Historical temperature trends strictly from lead_classification_history
  const histTempMap = new Map<
    string,
    { bucket: string; hot: number; warm: number; cold: number; unclassified: number }
  >()
  for (const h of periodHistory) {
    if (!h.new_temperature) continue
    const t = h.new_temperature as LeadTemperature
    if (!['hot', 'warm', 'cold', 'unclassified'].includes(t)) continue
    const b = formatBucketYmd(h.created_at)
    const row = histTempMap.get(b) ?? { bucket: b, hot: 0, warm: 0, cold: 0, unclassified: 0 }
    row[t] += 1
    histTempMap.set(b, row)
  }

  // Follow-up completion trend
  const fuTrendMap = new Map<string, { bucket: string; completed: number; pending: number }>()
  for (const f of periodFollowups) {
    const b = formatBucketYmd(f.due_at)
    const row = fuTrendMap.get(b) ?? { bucket: b, completed: 0, pending: 0 }
    if (f.status === 'completed') row.completed += 1
    else if (f.status === 'pending') row.pending += 1
    fuTrendMap.set(b, row)
  }

  // Aging distribution
  const aging = { under1d: 0, days1to3: 0, days3to7: 0, over7d: 0 }
  for (const d of openDeals) {
    const refTs = d.last_customer_activity_at || d.created_at
    const ageDays = (nowMs - Date.parse(refTs)) / 86_400_000
    if (ageDays < 1) aging.under1d++
    else if (ageDays < 3) aging.days1to3++
    else if (ageDays < 7) aging.days3to7++
    else aging.over7d++
  }

  // Stage transition analysis for verified Conversion Funnel & Average Stage Duration
  const stageEnterDeals = new Map<string, Set<string>>()
  const stageDurations = new Map<string, number[]>()
  for (const st of sortedStages) {
    stageEnterDeals.set(st.id, new Set())
    stageDurations.set(st.id, [])
  }

  // Track verified historical stage transitions per deal
  const historyByDeal = new Map<string, LeadClassificationHistoryItem[]>()
  for (const h of input.history) {
    if (!h.new_stage_id && !h.previous_stage_id) continue
    const list = historyByDeal.get(h.deal_id) ?? []
    list.push(h)
    historyByDeal.set(h.deal_id, list)
  }

  let dealsWithHistory = 0
  for (const d of periodDeals) {
    const dHist = (historyByDeal.get(d.id) ?? []).sort((a, b) =>
      a.created_at.localeCompare(b.created_at),
    )
    if (dHist.length > 0) dealsWithHistory += 1

    // Current stage is always known
    stageEnterDeals.get(d.stage_id)?.add(d.id)
    if (d.status === 'open') {
      const hrs = Math.max(0, (nowMs - Date.parse(d.stage_entered_at ?? d.created_at)) / 3_600_000)
      if (Number.isFinite(hrs)) stageDurations.get(d.stage_id)?.push(hrs)
    }

    let lastStageId: string | null = null
    let lastTs = Date.parse(d.created_at)
    for (const h of dHist) {
      if (h.previous_stage_id) stageEnterDeals.get(h.previous_stage_id)?.add(d.id)
      if (h.new_stage_id) stageEnterDeals.get(h.new_stage_id)?.add(d.id)
      const hTs = Date.parse(h.created_at)
      if (h.previous_stage_id && Number.isFinite(hTs) && Number.isFinite(lastTs) && hTs >= lastTs) {
        stageDurations.get(h.previous_stage_id)?.push((hTs - lastTs) / 3_600_000)
      }
      if (h.new_stage_id && h.new_stage_id !== lastStageId) {
        lastStageId = h.new_stage_id
        lastTs = hTs
      }
    }
  }

  const periodDealById = new Map(periodDeals.map((d) => [d.id, d]))
  const funnelStagesSource = sortedStages.filter((s) => !s.is_lost)
  const funnelStages: FunnelStageMetric[] = funnelStagesSource.map((st, idx) => {
    const enteredSet = stageEnterDeals.get(st.id) ?? new Set<string>()
    const currentCount = periodDeals.filter((d) => d.stage_id === st.id).length
    const subsequentStageIds = new Set(funnelStagesSource.slice(idx + 1).map((s) => s.id))

    let progressedCount = 0
    for (const dealId of enteredSet) {
      const deal = periodDealById.get(dealId)
      if (!deal) continue
      if (st.is_won) {
        if (deal.status === 'won') progressedCount += 1
        continue
      }
      const reachedLater =
        deal.status === 'won' ||
        subsequentStageIds.has(deal.stage_id) ||
        Array.from(subsequentStageIds).some((sid) => stageEnterDeals.get(sid)?.has(dealId))
      if (reachedLater) progressedCount += 1
    }

    const enteredCount = enteredSet.size
    const conversionRate =
      enteredCount > 0 ? Number(((progressedCount / enteredCount) * 100).toFixed(1)) : 0
    const dropOffCount = Math.max(0, enteredCount - progressedCount)
    const dropOffRate =
      enteredCount > 0 ? Number(((dropOffCount / enteredCount) * 100).toFixed(1)) : 0
    const durs = stageDurations.get(st.id) ?? []
    const avgDurationHours =
      durs.length > 0 ? Number((durs.reduce((a, b) => a + b, 0) / durs.length).toFixed(1)) : null

    return {
      stageId: st.id,
      name: st.name,
      color: st.color,
      position: st.position,
      isWon: Boolean(st.is_won),
      enteredCount,
      progressedCount,
      currentCount,
      conversionRate,
      dropOffCount,
      dropOffRate,
      avgDurationHours,
    }
  })

  const stageDistribution = sortedStages.map((st) => {
    const stDeals = periodDeals.filter((d) => d.stage_id === st.id)
    const durs = stageDurations.get(st.id) ?? []
    return {
      stageId: st.id,
      name: st.name,
      color: st.color,
      count: stDeals.length,
      value: stDeals.reduce((s, d) => s + Number(d.value || 0), 0),
      avgDurationHours:
        durs.length > 0 ? Number((durs.reduce((a, b) => a + b, 0) / durs.length).toFixed(1)) : null,
    }
  })

  // Agent Performance (only authorized deals & profiles visible to caller)
  const profileMap = new Map(input.profiles.map((p) => [p.user_id, p]))
  const agentKeys = new Set<string>(['__unassigned__'])
  for (const d of periodDeals) {
    if (d.assigned_to) agentKeys.add(d.assigned_to)
  }
  const agentPerformance: AgentPerformanceRow[] = Array.from(agentKeys)
    .map((key) => {
      const uid = key === '__unassigned__' ? null : key
      const aDeals = periodDeals.filter((d) => (uid ? d.assigned_to === uid : !d.assigned_to))
      if (aDeals.length === 0 && uid === null) return null
      const aWon = aDeals.filter((d) => d.status === 'won')
      const aLost = aDeals.filter((d) => d.status === 'lost')
      const aClosed = aWon.length + aLost.length
      const aFuCompleted = input.followups.filter(
        (f) =>
          (uid ? f.assigned_to === uid : !f.assigned_to) &&
          f.status === 'completed' &&
          inRange(f.completed_at ?? f.updated_at, startMs, endMs),
      ).length
      const aFuOverdue = input.followups.filter(
        (f) => (uid ? f.assigned_to === uid : !f.assigned_to) && computeFollowupIsOverdue(f, now),
      ).length

      const aConvHours = aWon
        .map((d) => {
          const end = d.closed_at ?? d.updated_at
          return end ? (Date.parse(end) - Date.parse(d.created_at)) / 3_600_000 : null
        })
        .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0)

      const aFirstResp = aDeals
        .map((d) => input.firstResponseMinutesByDeal?.get(d.id) ?? null)
        .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0)

      const prof = uid ? profileMap.get(uid) : null
      return {
        userId: uid,
        name: uid ? prof?.full_name || prof?.email || 'Agent' : 'Unassigned',
        assignedLeads: aDeals.length,
        openLeads: aDeals.filter((d) => (d.status ?? 'open') === 'open').length,
        hotLeads: aDeals.filter((d) => d.lead_temperature === 'hot').length,
        warmLeads: aDeals.filter((d) => d.lead_temperature === 'warm').length,
        coldLeads: aDeals.filter((d) => d.lead_temperature === 'cold').length,
        wonDeals: aWon.length,
        lostDeals: aLost.length,
        conversionRate: aClosed > 0 ? Number(((aWon.length / aClosed) * 100).toFixed(1)) : 0,
        followupsCompleted: aFuCompleted,
        overdueFollowups: aFuOverdue,
        avgConversionDurationHours:
          aConvHours.length > 0
            ? Number((aConvHours.reduce((a, b) => a + b, 0) / aConvHours.length).toFixed(1))
            : null,
        avgFirstResponseMinutes:
          aFirstResp.length > 0
            ? Number((aFirstResp.reduce((a, b) => a + b, 0) / aFirstResp.length).toFixed(1))
            : null,
      }
    })
    .filter((r): r is AgentPerformanceRow => r !== null)
    .sort((a, b) => b.assignedLeads - a.assignedLeads)

  // Verified Lead Source Analytics (Unknown stays 'unknown')
  const sourceMap = new Map<string, Deal[]>()
  for (const d of periodDeals) {
    const src = (d.source || 'unknown').trim().toLowerCase() || 'unknown'
    const list = sourceMap.get(src) ?? []
    list.push(d)
    sourceMap.set(src, list)
  }
  const sourcePerformance: SourcePerformanceRow[] = Array.from(sourceMap.entries())
    .map(([source, sDeals]) => {
      const won = sDeals.filter((d) => d.status === 'won')
      const lost = sDeals.filter((d) => d.status === 'lost')
      const closed = won.length + lost.length
      return {
        source,
        leadsCount: sDeals.length,
        qualifiedCount: sDeals.filter(
          (d) =>
            d.lead_temperature === 'hot' ||
            d.lead_temperature === 'warm' ||
            (typeof d.lead_score === 'number' && d.lead_score >= 50),
        ).length,
        hotCount: sDeals.filter((d) => d.lead_temperature === 'hot').length,
        wonCount: won.length,
        conversionRate: closed > 0 ? Number(((won.length / closed) * 100).toFixed(1)) : 0,
        revenue: won.reduce((s, d) => s + Number(d.value || 0), 0),
      }
    })
    .sort((a, b) => b.leadsCount - a.leadsCount)

  // Sales Opportunities & Attention Required (across open authorized deals)
  const opportunities: AttentionOpportunityItem[] = []
  const allOpenDeals = input.deals.filter((d) => (d.status ?? 'open') === 'open')
  const pendingFuByDeal = new Set(
    input.followups.filter((f) => f.status === 'pending').map((f) => f.deal_id),
  )

  for (const d of allOpenDeals) {
    const contactLabel = d.contact?.name || d.contact?.phone || 'Unknown contact'
    const st = stageById.get(d.stage_id)
    const agingInfo = computeDealAging(d, st, now)

    if (d.lead_temperature === 'hot' && !d.assigned_to) {
      opportunities.push({
        category: 'unassigned_hot',
        dealId: d.id,
        title: d.title,
        contactLabel,
        meta: 'Unassigned Hot lead',
        value: Number(d.value || 0),
      })
    } else if (
      d.lead_temperature === 'hot' &&
      !pendingFuByDeal.has(d.id) &&
      (agingInfo.daysSinceCustomerActivity ?? agingInfo.daysSinceCreated) >= 1
    ) {
      opportunities.push({
        category: 'hot_no_action',
        dealId: d.id,
        title: d.title,
        contactLabel,
        meta: 'Hot lead with no pending follow-up',
        value: Number(d.value || 0),
      })
    }

    if (agingInfo.slaBreached || agingInfo.hoursInStage >= 72) {
      opportunities.push({
        category: 'stuck_in_stage',
        dealId: d.id,
        title: d.title,
        contactLabel,
        meta: `${agingInfo.hoursInStage}h in ${st?.name ?? 'stage'}`,
        value: Number(d.value || 0),
      })
    }

    if (Number(d.value || 0) > 0 && agingInfo.isStale) {
      opportunities.push({
        category: 'inactive_valuable',
        dealId: d.id,
        title: d.title,
        contactLabel,
        meta: `Inactive ${agingInfo.daysSinceCustomerActivity ?? agingInfo.daysSinceCreated}d`,
        value: Number(d.value || 0),
      })
    }

    if ((d.lead_temperature ?? 'unclassified') === 'unclassified' && d.last_customer_activity_at) {
      opportunities.push({
        category: 'needs_classification',
        dealId: d.id,
        title: d.title,
        contactLabel,
        meta: 'Requires manual classification',
        value: Number(d.value || 0),
      })
    }
  }

  for (const f of input.followups) {
    if (!computeFollowupIsOverdue(f, now)) continue
    opportunities.push({
      category: 'overdue_followup',
      dealId: f.deal_id,
      title: f.deal?.title || f.title,
      contactLabel: f.contact?.name || f.contact?.phone || 'Lead',
      meta: `Overdue: ${f.title}`,
      value: 0,
    })
  }

  for (const h of input.history) {
    if (h.event_type !== 'reengaged') continue
    if (nowMs - Date.parse(h.created_at) > 7 * 86_400_000) continue
    const d = allOpenDeals.find((deal) => deal.id === h.deal_id)
    if (!d) continue
    opportunities.push({
      category: 'recently_reengaged',
      dealId: d.id,
      title: d.title,
      contactLabel: d.contact?.name || d.contact?.phone || 'Lead',
      meta: 'Re-engaged recently',
      value: Number(d.value || 0),
    })
  }

  for (const ev of input.upcomingAppointments ?? []) {
    if (!ev.deal_id) continue
    const d = allOpenDeals.find((deal) => deal.id === ev.deal_id)
    if (!d) continue
    opportunities.push({
      category: 'upcoming_appointment',
      dealId: d.id,
      title: d.title,
      contactLabel: d.contact?.name || d.contact?.phone || 'Lead',
      meta: `${ev.title} (${new Date(ev.start_at).toLocaleString()})`,
      value: Number(d.value || 0),
    })
  }

  return {
    period: {
      preset: input.preset,
      startIso: bounds.startIso,
      endIso: bounds.endIso,
      compareEnabled: Boolean(input.compare),
      prevStartIso,
      prevEndIso,
      timeZone: tz,
    },
    kpis: {
      totalLeads: periodDeals.length,
      uniqueContacts: uniqueContactIds.size,
      newLeads: periodDeals.length,
      hotLeads: hotDeals.length,
      warmLeads: warmDeals.length,
      coldLeads: coldDeals.length,
      unclassifiedLeads: unclassifiedDeals.length,
      openDeals: openDeals.length,
      wonDeals: wonDeals.length,
      lostDeals: lostDeals.length,
      conversionRate,
      conversionDenominator: 'closed_deals',
      overallWinRate,
      avgDealValue,
      pipelineValue,
      weightedPipelineValue,
      avgConversionDurationHours,
      avgFirstResponseMinutes,
      followupsDue,
      overdueFollowups,
      completedFollowups,
      reengagedLeads: reengagedDealIds.size,
      inactiveLeads,
    },
    comparisons,
    trends: {
      daily,
      weekly: Array.from(weeklyMap.values()).sort((a, b) => a.bucket.localeCompare(b.bucket)),
      monthly: Array.from(monthlyMap.values()).sort((a, b) => a.bucket.localeCompare(b.bucket)),
      historicalTemperature: Array.from(histTempMap.values()).sort((a, b) =>
        a.bucket.localeCompare(b.bucket),
      ),
      followupCompletion: Array.from(fuTrendMap.values()).sort((a, b) =>
        a.bucket.localeCompare(b.bucket),
      ),
    },
    distributions: {
      temperature: {
        hot: hotDeals.length,
        warm: warmDeals.length,
        cold: coldDeals.length,
        unclassified: unclassifiedDeals.length,
      },
      wonVsLost: {
        won: wonDeals.length,
        lost: lostDeals.length,
        open: openDeals.length,
      },
      aging,
      stageDistribution,
    },
    funnel: {
      stages: funnelStages,
      finalWonCount: wonDeals.length,
      hasIncompleteHistory: periodDeals.length > 0 && dealsWithHistory < periodDeals.length,
    },
    agentPerformance,
    sourcePerformance,
    opportunities: opportunities.slice(0, 40),
  }
}
