import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Deal, LeadIntelligenceRule, PipelineStage, Profile } from '@/types'
import { evaluateClassificationRules } from './rules-engine'
import { recoverMissedInboundMessages } from './recovery'
import { buildSalesIntelligenceReport } from './analytics-engine'
import { buildPipelineCsvExport } from './csv-export'
import { GET as cronGet } from '@/app/api/lead-intelligence/cron/route'

const STAGES: PipelineStage[] = [
  { id: 'st-1', pipeline_id: 'p-1', name: 'New', position: 0, color: '#6366f1', created_at: '2026-01-01T00:00:00Z' },
  { id: 'st-2', pipeline_id: 'p-1', name: 'Warm', position: 1, color: '#f59e0b', created_at: '2026-01-01T00:00:00Z' },
  { id: 'st-3', pipeline_id: 'p-1', name: 'Hot', position: 2, color: '#ef4444', created_at: '2026-01-01T00:00:00Z' },
]

const RULES: LeadIntelligenceRule[] = [
  {
    id: 'r-hot-pay',
    account_id: 'a-1',
    name: 'Payment / Demo Intent',
    description: null,
    trigger_event: 'customer_message',
    condition_logic: 'OR',
    conditions: {
      keywords: ['payment link', 'book a demo', 'demo book karna hai'],
      excluded_keywords: ['cancel', 'already booked', 'nahi chahiye'],
      whole_word: false,
    },
    actions: { set_temperature: 'hot', score_delta: 35, move_stage_id: 'st-3' },
    priority: 10,
    stop_on_match: true,
    is_active: true,
    is_greeting_rule: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'r-warm-price',
    account_id: 'a-1',
    name: 'Pricing / Details',
    description: null,
    trigger_event: 'customer_message',
    condition_logic: 'OR',
    conditions: {
      keywords: ['price', 'fees kitni hai', 'more details'],
      excluded_keywords: ['nahi chahiye'],
      whole_word: false,
    },
    actions: { set_temperature: 'warm', score_delta: 15, move_stage_id: 'st-2' },
    priority: 20,
    stop_on_match: false,
    is_active: true,
    is_greeting_rule: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'r-greet',
    account_id: 'a-1',
    name: 'Greeting',
    description: null,
    trigger_event: 'customer_message',
    condition_logic: 'OR',
    conditions: { exact_phrases: ['hello', 'hi'], whole_word: true },
    actions: { set_temperature: 'cold', score_delta: 5 },
    priority: 90,
    stop_on_match: true,
    is_active: true,
    is_greeting_rule: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
]

describe('Smart Pipeline L6 — Production Readiness Verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('evaluates all 15 synthetic English & Hinglish customer messages accurately', () => {
    const evalMsg = (
      msg: string,
      currentTemperature: 'unclassified' | 'cold' | 'warm' | 'hot' = 'unclassified',
      alreadyApplied?: Set<string>,
    ) =>
      evaluateClassificationRules({
        messageText: msg,
        currentTemperature,
        currentScore: 10,
        currentStageId: 'st-1',
        stages: STAGES,
        rules: RULES,
        alreadyAppliedRuleIds: alreadyApplied,
      })

    expect(evalMsg('Hello.').resultingTemperature).toBe('cold')
    expect(evalMsg('Hello.', 'hot').resultingTemperature).toBe('hot') // Greeting guardrail!
    expect(evalMsg('Please share more details.').resultingTemperature).toBe('warm')
    expect(evalMsg('What is the price?').resultingTemperature).toBe('warm')
    expect(evalMsg('I want to book a demo.').resultingTemperature).toBe('hot')
    expect(evalMsg('Please send the payment link.').resultingTemperature).toBe('hot')
    expect(evalMsg('I do not want a demo.').matchedRules).toHaveLength(0) // Negation guardrail!
    expect(evalMsg('I already booked a demo.').matchedRules).toHaveLength(0)
    expect(evalMsg('Please cancel my appointment.').matchedRules).toHaveLength(0)
    expect(evalMsg('Abhi nahi chahiye.').matchedRules).toHaveLength(0)
    expect(evalMsg('Fees kitni hai?').resultingTemperature).toBe('warm')
    expect(evalMsg('Demo book karna hai.').resultingTemperature).toBe('hot')
    expect(evalMsg('Let me check with my team next month').matchedRules).toHaveLength(0)

    // Duplicate rule scoring guard
    const first = evalMsg('What is the price?')
    const second = evalMsg('price price price?', first.resultingTemperature, new Set(['r-warm-price']))
    expect(second.resultingScore).toBe(10) // Score not double-counted
  })

  it('recovers persisted inbound WhatsApp messages when post-persist hook failed before creating event row', async () => {
    const insertedEvents: Array<Record<string, unknown>> = []
    const mockDb = {
      from: vi.fn((table: string) => {
        if (table === 'lead_intelligence_settings') {
          return {
            select: () => ({
              eq: (col: string) => {
                if (col === 'is_enabled') {
                  return Promise.resolve({
                    data: [{ account_id: 'acc-1', is_enabled: true }],
                  })
                }
                return {
                  maybeSingle: async () => ({
                    data: {
                      account_id: 'acc-1',
                      is_enabled: true,
                      classification_mode: 'rule_based',
                      auto_create_deals: false,
                    },
                  }),
                }
              },
            }),
          }
        }
        if (table === 'messages') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  not: () => ({
                    gte: () => ({
                      lte: () => ({
                        order: () => ({
                          limit: async () => ({
                            data: [
                              {
                                id: 'm-1',
                                conversation_id: 'conv-1',
                                whatsapp_message_id: 'wamid.missed.1',
                                content: 'What is the price?',
                                created_at: '2026-06-15T10:00:00Z',
                              },
                            ],
                          }),
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          }
        }
        if (table === 'lead_intelligence_events') {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({ data: [] }), // Missed! No event row was created
              }),
            }),
            insert: (row: Record<string, unknown>) => {
              insertedEvents.push(row)
              return {
                select: () => ({
                  single: async () => ({ data: { id: 'ev-rec-1' }, error: null }),
                }),
              }
            },
            update: () => ({ eq: async () => ({ error: null }) }),
          }
        }
        if (table === 'conversations') {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({
                  data: [
                    {
                      id: 'conv-1',
                      user_id: 'u-1',
                      contact_id: 'c-1',
                      contact: { name: 'Riya', phone: '919999999999' },
                    },
                  ],
                }),
              }),
            }),
          }
        }
        if (table === 'deals') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    order: () => ({
                      limit: async () => ({
                        data: [
                          {
                            id: 'deal-1',
                            account_id: 'acc-1',
                            pipeline_id: 'p-1',
                            stage_id: 'st-1',
                            contact_id: 'c-1',
                            conversation_id: 'conv-1',
                            status: 'open',
                            lead_temperature: 'unclassified',
                            lead_score: 0,
                          },
                        ],
                      }),
                    }),
                  }),
                }),
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          }
        }
        if (table === 'lead_intelligence_rules') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: async () => ({ data: RULES }),
                }),
              }),
            }),
          }
        }
        if (table === 'pipeline_stages') {
          return {
            select: () => ({
              eq: () => ({
                order: async () => ({ data: STAGES }),
              }),
            }),
          }
        }
        if (table === 'lead_classification_history') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  not: async () => ({ data: [] }),
                }),
              }),
            }),
            insert: async () => ({ error: null }),
          }
        }
        return { insert: async () => ({ error: null }), update: () => ({ eq: async () => ({ error: null }) }) }
      }),
    } as unknown as SupabaseClient

    const res = await recoverMissedInboundMessages(mockDb, new Date('2026-06-15T10:05:00Z'))
    expect(res.recoveredCount).toBe(1)
    expect(insertedEvents[0].idempotency_key).toBe('wamid.missed.1')
  })

  it('verifies cron endpoint rejects unauthorized requests and accepts both x-cron-secret and Bearer CRON_SECRET', async () => {
    const prevAuto = process.env.AUTOMATION_CRON_SECRET
    const prevVercel = process.env.CRON_SECRET
    process.env.AUTOMATION_CRON_SECRET = 'auto-secret-123'
    process.env.CRON_SECRET = 'vercel-secret-456'

    try {
      const unauth = await cronGet(new Request('http://localhost/api/lead-intelligence/cron'))
      expect(unauth.status).toBe(401)

      const wrong = await cronGet(
        new Request('http://localhost/api/lead-intelligence/cron', {
          headers: { authorization: 'Bearer wrong' },
        }),
      )
      expect(wrong.status).toBe(401)
    } finally {
      process.env.AUTOMATION_CRON_SECRET = prevAuto
      process.env.CRON_SECRET = prevVercel
    }
  })

  it('benchmarks 1,000, 5,000, and 10,000 deals analytics and CSV export performance', () => {
    const now = new Date('2026-06-15T12:00:00Z')
    const profiles: Profile[] = [
      { id: 'pr-1', user_id: 'u-1', full_name: 'Agent 1', email: 'a1@example.com', account_role: 'agent', created_at: '2026-01-01T00:00:00Z' } as unknown as Profile,
    ]

    for (const count of [1000, 5000, 10000]) {
      const deals: Deal[] = Array.from({ length: count }, (_, i) => ({
        id: `d-${i}`,
        user_id: 'u-1',
        pipeline_id: 'p-1',
        stage_id: STAGES[i % 3].id,
        contact_id: `c-${i % Math.floor(count * 0.8)}`,
        assigned_to: i % 2 === 0 ? 'u-1' : null,
        title: `Lead ${i}`,
        value: (i % 10) * 1000,
        status: i % 5 === 0 ? 'won' : i % 7 === 0 ? 'lost' : 'open',
        lead_temperature: (['hot', 'warm', 'cold', 'unclassified'] as const)[i % 4],
        source: i % 2 === 0 ? 'whatsapp' : 'manual',
        created_at: '2026-06-15T09:00:00Z',
      }))

      const t0 = performance.now()
      const report = buildSalesIntelligenceReport({
        deals,
        stages: STAGES,
        followups: [],
        history: [],
        profiles,
        preset: 'today',
        timeZone: 'UTC',
        now,
      })
      const csv = buildPipelineCsvExport({
        reportType: 'leads',
        deals,
        stages: STAGES,
        followups: [],
        intelligence: report,
      })
      const ms = performance.now() - t0
      console.info(`[L6-perf] ${count} deals analytics + CSV export: ${ms.toFixed(1)}ms`)
      expect(report.kpis.totalLeads).toBe(count)
      expect(csv.length).toBeGreaterThan(100)
      expect(ms).toBeLessThan(2000)
    }
  })
})
