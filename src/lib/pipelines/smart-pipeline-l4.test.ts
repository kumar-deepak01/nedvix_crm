import { describe, expect, it } from 'vitest'
import type {
  Deal,
  LeadClassificationHistoryItem,
  LeadFollowup,
  PipelineStage,
  Profile,
} from '@/types'
import {
  buildSalesIntelligenceReport,
  computeDelta,
  computePreviousPeriodBounds,
} from './analytics-engine'
import { buildPipelineCsvExport, escapeCsvCell } from './csv-export'

const STAGES: PipelineStage[] = [
  { id: 'st-1', pipeline_id: 'p-1', name: 'New', position: 0, color: '#6366f1', sla_hours: 24, created_at: '2026-01-01T00:00:00Z' },
  { id: 'st-2', pipeline_id: 'p-1', name: 'Qualified', position: 1, color: '#f59e0b', sla_hours: 48, created_at: '2026-01-01T00:00:00Z' },
  { id: 'st-3', pipeline_id: 'p-1', name: 'Won', position: 2, color: '#22c55e', is_won: true, created_at: '2026-01-01T00:00:00Z' },
  { id: 'st-4', pipeline_id: 'p-1', name: 'Lost', position: 3, color: '#ef4444', is_lost: true, created_at: '2026-01-01T00:00:00Z' },
]

const PROFILES: Profile[] = [
  { id: 'prof-1', user_id: 'u-1', full_name: 'Aarav', email: 'aarav@example.com', account_role: 'agent', created_at: '2026-01-01T00:00:00Z' } as unknown as Profile,
]

describe('Smart Pipeline L4 — Sales Intelligence & CSV Export', () => {
  it('handles zero-data scenarios safely without NaN or crashes', () => {
    const report = buildSalesIntelligenceReport({
      deals: [],
      stages: STAGES,
      followups: [],
      history: [],
      profiles: PROFILES,
      preset: 'today',
      timeZone: 'Asia/Kolkata',
      compare: true,
      now: new Date('2026-06-15T10:00:00Z'),
    })

    expect(report.kpis.totalLeads).toBe(0)
    expect(report.kpis.uniqueContacts).toBe(0)
    expect(report.kpis.conversionRate).toBe(0)
    expect(report.kpis.avgConversionDurationHours).toBeNull()
    expect(report.kpis.avgFirstResponseMinutes).toBeNull()
    expect(report.comparisons?.newLeads.percent).toBeNull()
    expect(report.funnel.hasIncompleteHistory).toBe(false)
  })

  it('computes accurate conversion rates, stage funnel, historical temperature, agent & source stats, and period comparisons', () => {
    const now = new Date('2026-06-15T12:00:00Z')
    const deals: Deal[] = [
      {
        id: 'd-1',
        user_id: 'u-1',
        pipeline_id: 'p-1',
        stage_id: 'st-3',
        contact_id: 'c-1',
        assigned_to: 'u-1',
        title: 'Enterprise Deal',
        value: 5000,
        status: 'won',
        closed_at: '2026-06-15T10:00:00Z',
        lead_temperature: 'hot',
        lead_score: 90,
        source: 'whatsapp',
        created_at: '2026-06-15T04:00:00Z',
      },
      {
        id: 'd-2',
        user_id: 'u-1',
        pipeline_id: 'p-1',
        stage_id: 'st-4',
        contact_id: 'c-1', // Same contact, 2 deals!
        assigned_to: 'u-1',
        title: 'Lost Deal',
        value: 1000,
        status: 'lost',
        closed_at: '2026-06-15T09:00:00Z',
        lead_temperature: 'cold',
        lead_score: 20,
        source: 'manual',
        created_at: '2026-06-15T05:00:00Z',
      },
      {
        id: 'd-3',
        user_id: 'u-1',
        pipeline_id: 'p-1',
        stage_id: 'st-1',
        contact_id: 'c-2',
        assigned_to: null,
        title: 'Hot Unassigned',
        value: 2000,
        status: 'open',
        lead_temperature: 'hot',
        lead_score: 80,
        source: undefined, // Must remain 'unknown'
        last_customer_activity_at: '2026-06-15T06:00:00Z',
        created_at: '2026-06-15T06:00:00Z',
      },
      // Previous day deal (Yesterday) for comparison
      {
        id: 'd-prev',
        user_id: 'u-1',
        pipeline_id: 'p-1',
        stage_id: 'st-3',
        contact_id: 'c-3',
        assigned_to: 'u-1',
        title: 'Yesterday Won',
        value: 3000,
        status: 'won',
        closed_at: '2026-06-14T10:00:00Z',
        lead_temperature: 'hot',
        source: 'whatsapp',
        created_at: '2026-06-14T08:00:00Z',
      },
    ]

    const history: LeadClassificationHistoryItem[] = [
      {
        id: 'h-1',
        account_id: 'a-1',
        deal_id: 'd-1',
        actor_id: 'u-1',
        event_type: 'rule_stage_moved',
        previous_temperature: 'warm',
        new_temperature: 'hot',
        previous_score: 50,
        new_score: 90,
        previous_stage_id: 'st-1',
        new_stage_id: 'st-2',
        reason: 'Qualified',
        created_at: '2026-06-15T06:00:00Z',
      },
      {
        id: 'h-2',
        account_id: 'a-1',
        deal_id: 'd-1',
        actor_id: 'u-1',
        event_type: 'rule_stage_moved',
        previous_temperature: 'hot',
        new_temperature: 'hot',
        previous_score: 90,
        new_score: 90,
        previous_stage_id: 'st-2',
        new_stage_id: 'st-3',
        reason: 'Won',
        created_at: '2026-06-15T10:00:00Z',
      },
    ]

    const followups: LeadFollowup[] = [
      {
        id: 'fu-1',
        account_id: 'a-1',
        deal_id: 'd-3',
        contact_id: 'c-2',
        conversation_id: null,
        assigned_to: 'u-1',
        created_by: 'u-1',
        title: 'Call ASAP',
        reason: null,
        due_at: '2026-06-15T08:00:00Z',
        priority: 'urgent',
        status: 'pending',
        creation_source: 'manual',
        source_rule_id: null,
        reminder_status: 'none',
        completed_at: null,
        completed_by: null,
        cancelled_at: null,
        whatsapp_attempt_count: 0,
        last_whatsapp_sent_at: null,
        created_at: '2026-06-15T06:00:00Z',
        updated_at: '2026-06-15T06:00:00Z',
      },
    ]

    const report = buildSalesIntelligenceReport({
      deals,
      stages: STAGES,
      followups,
      history,
      profiles: PROFILES,
      firstResponseMinutesByDeal: new Map([['d-1', 12]]),
      preset: 'today',
      timeZone: 'UTC',
      compare: true,
      now,
    })

    // 3 deals today, 2 unique contacts (c-1 and c-2)
    expect(report.kpis.totalLeads).toBe(3)
    expect(report.kpis.uniqueContacts).toBe(2)
    expect(report.kpis.wonDeals).toBe(1)
    expect(report.kpis.lostDeals).toBe(1)
    expect(report.kpis.conversionRate).toBe(50) // 1 / (1 + 1)
    expect(report.kpis.overallWinRate).toBe(33.3) // 1 / 3
    expect(report.kpis.avgConversionDurationHours).toBe(6)
    expect(report.kpis.avgFirstResponseMinutes).toBe(12)
    expect(report.kpis.overdueFollowups).toBe(1)

    // Period comparison: Today (3) vs Yesterday (1) => +2 (+200%)
    expect(report.comparisons?.newLeads.previous).toBe(1)
    expect(report.comparisons?.newLeads.absolute).toBe(2)
    expect(report.comparisons?.newLeads.percent).toBe(200)

    // Funnel: st-1 entered by d-1 (via history) and d-3 (current) = 2; progressed = 1 (d-1)
    const st1Funnel = report.funnel.stages.find((s) => s.stageId === 'st-1')
    expect(st1Funnel?.enteredCount).toBe(2)
    expect(st1Funnel?.progressedCount).toBe(1)
    expect(st1Funnel?.conversionRate).toBe(50)
    expect(report.funnel.hasIncompleteHistory).toBe(true)

    // Unknown source stays 'unknown'
    const unknownSource = report.sourcePerformance.find((s) => s.source === 'unknown')
    expect(unknownSource?.leadsCount).toBe(1)

    // Opportunities include unassigned hot lead & overdue follow-up
    expect(report.opportunities.some((o) => o.category === 'unassigned_hot')).toBe(true)
    expect(report.opportunities.some((o) => o.category === 'overdue_followup')).toBe(true)
  })

  it('protects against CSV formula injection across all export report types', () => {
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"')
    expect(escapeCsvCell('+1234')).toBe("'+1234")
    expect(escapeCsvCell('-1234')).toBe("'-1234")
    expect(escapeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)")

    const report = buildSalesIntelligenceReport({
      deals: [
        {
          id: 'd-1',
          user_id: 'u-1',
          pipeline_id: 'p-1',
          stage_id: 'st-1',
          contact_id: 'c-1',
          title: '=HYPERLINK("http://evil")',
          value: 100,
          status: 'open',
          lead_temperature: 'hot',
          created_at: '2026-06-15T10:00:00Z',
        },
      ],
      stages: STAGES,
      followups: [],
      history: [],
      profiles: PROFILES,
      preset: 'today',
      timeZone: 'UTC',
      now: new Date('2026-06-15T12:00:00Z'),
    })

    const csv = buildPipelineCsvExport({
      reportType: 'leads',
      deals: [
        {
          id: 'd-1',
          user_id: 'u-1',
          pipeline_id: 'p-1',
          stage_id: 'st-1',
          contact_id: 'c-1',
          title: '=HYPERLINK("http://evil")',
          value: 100,
          status: 'open',
          lead_temperature: 'hot',
          created_at: '2026-06-15T10:00:00Z',
        },
      ],
      stages: STAGES,
      followups: [],
      intelligence: report,
    })

    expect(csv).toContain("'=HYPERLINK")
    expect(
      buildPipelineCsvExport({ reportType: 'conversion', deals: [], stages: STAGES, followups: [], intelligence: report }),
    ).toContain('Entered Leads')
    expect(
      buildPipelineCsvExport({ reportType: 'sources', deals: [], stages: STAGES, followups: [], intelligence: report }),
    ).toContain('Verified Won Revenue')
  })

  it('computes equivalent previous period bounds and safe zero-denominator deltas', () => {
    const prev = computePreviousPeriodBounds('2026-06-08T00:00:00.000Z', '2026-06-14T23:59:59.999Z')
    expect(prev.prevStartIso).toBe('2026-06-01T00:00:00.000Z')
    expect(prev.prevEndIso).toBe('2026-06-07T23:59:59.999Z')

    const d = computeDelta(10, 0)
    expect(d.absolute).toBe(10)
    expect(d.percent).toBeNull()
    expect(d.direction).toBe('up')
  })

  it('aggregates a realistic 2,000-deal dataset quickly', () => {
    const now = new Date('2026-06-15T12:00:00Z')
    const largeDeals: Deal[] = Array.from({ length: 2000 }, (_, i) => ({
      id: `d-${i}`,
      user_id: 'u-1',
      pipeline_id: 'p-1',
      stage_id: STAGES[i % 4].id,
      contact_id: `c-${i % 1500}`,
      assigned_to: i % 3 === 0 ? 'u-1' : null,
      title: `Deal ${i}`,
      value: (i % 10) * 500,
      status: i % 4 === 2 ? 'won' : i % 4 === 3 ? 'lost' : 'open',
      lead_temperature: (['hot', 'warm', 'cold', 'unclassified'] as const)[i % 4],
      source: i % 2 === 0 ? 'whatsapp' : 'manual',
      created_at: '2026-06-15T08:00:00Z',
    }))

    const t0 = performance.now()
    const report = buildSalesIntelligenceReport({
      deals: largeDeals,
      stages: STAGES,
      followups: [],
      history: [],
      profiles: PROFILES,
      preset: 'today',
      timeZone: 'UTC',
      now,
    })
    const elapsedMs = performance.now() - t0

    expect(report.kpis.totalLeads).toBe(2000)
    expect(report.kpis.uniqueContacts).toBe(1500)
    expect(elapsedMs).toBeLessThan(1000)
  })
})
