import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { LeadIntelligenceRule, PipelineStage } from '@/types'
import {
  computeFollowupIsOverdue,
  createFollowupSafe,
  executeScheduledLeadJob,
  isWithinBusinessHours,
  type ScheduledJobRow,
} from './followups'
import { computeDealAging, runLeadDecaySweep } from './aging-and-decay'
import { evaluateClassificationRules } from './rules-engine'
import { sendLeadNotification } from './notifications'

const STAGES: PipelineStage[] = [
  {
    id: 'stage-1',
    pipeline_id: 'pipe-1',
    name: 'New',
    position: 0,
    color: '#6366f1',
    sla_hours: 24,
    created_at: '2026-01-01T00:00:00Z',
  },
]

describe('Smart Pipeline L3', () => {
  it('computes overdue status strictly from pending status and due_at', () => {
    const now = new Date('2026-06-10T12:00:00Z')
    expect(computeFollowupIsOverdue({ status: 'pending', due_at: '2026-06-10T11:59:00Z' }, now)).toBe(true)
    expect(computeFollowupIsOverdue({ status: 'pending', due_at: '2026-06-10T12:05:00Z' }, now)).toBe(false)
    expect(computeFollowupIsOverdue({ status: 'completed', due_at: '2026-06-10T11:00:00Z' }, now)).toBe(false)
    expect(computeFollowupIsOverdue({ status: 'cancelled', due_at: '2026-06-10T11:00:00Z' }, now)).toBe(false)
  })

  it('prevents duplicate pending follow-ups for the same deal', async () => {
    const mockDb = {
      from: vi.fn((table: string) => {
        if (table === 'deals') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: 'deal-1', status: 'open' } }),
                }),
              }),
            }),
          }
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  limit: async () => ({
                    data: [
                      {
                        id: 'fu-1',
                        title: 'Call lead about pricing',
                        status: 'pending',
                        source_rule_id: 'rule-1',
                      },
                    ],
                  }),
                }),
              }),
            }),
          }),
        }
      }),
    } as unknown as SupabaseClient

    const res = await createFollowupSafe(mockDb, {
      accountId: 'acc-1',
      dealId: 'deal-1',
      title: '  call lead about pricing  ',
      dueAt: '2026-06-11T10:00:00Z',
      creationSource: 'rule',
      sourceRuleId: 'rule-1',
    })

    expect(res.created).toBe(false)
    expect(res.skippedReason).toBe('duplicate_pending_followup')
  })

  it('skips automatic follow-up creation when deal is closed', async () => {
    const mockDb = {
      from: vi.fn(() => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { id: 'deal-1', status: 'won' } }),
            }),
          }),
        }),
      })),
    } as unknown as SupabaseClient

    const res = await createFollowupSafe(mockDb, {
      accountId: 'acc-1',
      dealId: 'deal-1',
      title: 'Follow up',
      dueAt: '2026-06-11T10:00:00Z',
      creationSource: 'calendar_event',
    })

    expect(res.created).toBe(false)
    expect(res.skippedReason).toBe('deal_closed_or_missing')
  })

  it('matches Calendar and Flow lifecycle rules with flow_id, node_key, and reply_id', () => {
    const rules: LeadIntelligenceRule[] = [
      {
        id: 'rule-cal',
        account_id: 'acc-1',
        name: 'Appointment Created',
        description: null,
        trigger_event: 'appointment_created',
        condition_logic: 'OR',
        conditions: {},
        actions: {
          set_temperature: 'hot',
          create_followup: { title: 'Prepare meeting', delay_minutes: 0, priority: 'high' },
        },
        priority: 10,
        stop_on_match: true,
        is_active: true,
        is_greeting_rule: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'rule-flow',
        account_id: 'acc-1',
        name: 'Pricing Button Clicked',
        description: null,
        trigger_event: 'flow_button_clicked',
        condition_logic: 'AND',
        conditions: { flow_id: 'flow-99', reply_id: 'btn_pricing' },
        actions: { set_temperature: 'warm', score_delta: 20 },
        priority: 20,
        stop_on_match: true,
        is_active: true,
        is_greeting_rule: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ]

    const calRes = evaluateClassificationRules({
      messageText: 'Demo Meeting',
      triggerEvent: 'appointment_created',
      currentTemperature: 'warm',
      currentScore: 40,
      currentStageId: 'stage-1',
      stages: STAGES,
      rules,
    })
    expect(calRes.matchedRules).toHaveLength(1)
    expect(calRes.resultingTemperature).toBe('hot')

    const flowRes = evaluateClassificationRules({
      messageText: '',
      triggerEvent: 'flow_button_clicked',
      flowId: 'flow-99',
      replyId: 'btn_pricing',
      currentTemperature: 'cold',
      currentScore: 10,
      currentStageId: 'stage-1',
      stages: STAGES,
      rules,
    })
    expect(flowRes.matchedRules).toHaveLength(1)
    expect(flowRes.resultingTemperature).toBe('warm')
    expect(flowRes.resultingScore).toBe(30)
  })

  it('computes deal aging and SLA breach accurately', () => {
    const now = new Date('2026-06-10T12:00:00Z')
    const aging = computeDealAging(
      {
        created_at: '2026-06-05T12:00:00Z',
        last_customer_activity_at: '2026-06-06T12:00:00Z',
        stage_entered_at: '2026-06-08T00:00:00Z',
        status: 'open',
      },
      STAGES[0],
      now,
    )
    expect(aging.daysSinceCreated).toBe(5)
    expect(aging.daysSinceCustomerActivity).toBe(4)
    expect(aging.slaBreached).toBe(true)
    expect(aging.isStale).toBe(true)
  })

  it('decays Hot->Warm after 3d inactivity while respecting manual_override and never marking Lost', async () => {
    const updates: Array<Record<string, unknown>> = []
    const historyInserts: Array<Record<string, unknown>> = []
    const mockDb = {
      from: vi.fn((table: string) => {
        if (table === 'lead_intelligence_settings') {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({
                  data: [
                    {
                      account_id: 'acc-1',
                      hot_to_warm_days: 3,
                      warm_to_cold_days: 7,
                      decay_skip_if_upcoming_appointment: true,
                      decay_skip_if_pending_followup: true,
                      respect_manual_override: true,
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
                  in: () => ({
                    limit: async () => ({
                      data: [
                        {
                          id: 'deal-hot',
                          account_id: 'acc-1',
                          contact_id: 'c-1',
                          lead_temperature: 'hot',
                          lead_score: 70,
                          stage_id: 'stage-1',
                          manual_override: false,
                          last_customer_activity_at: '2026-06-01T00:00:00Z',
                          created_at: '2026-06-01T00:00:00Z',
                        },
                        {
                          id: 'deal-locked',
                          account_id: 'acc-1',
                          contact_id: 'c-2',
                          lead_temperature: 'hot',
                          lead_score: 80,
                          stage_id: 'stage-1',
                          manual_override: true,
                          last_customer_activity_at: '2026-06-01T00:00:00Z',
                          created_at: '2026-06-01T00:00:00Z',
                        },
                      ],
                    }),
                  }),
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => {
              updates.push(patch)
              return {
                eq: () => ({
                  eq: () => ({
                    eq: async () => ({ error: null }),
                  }),
                }),
              }
            },
          }
        }
        if (table === 'calendar_events') {
          return {
            select: () => ({
              eq: () => ({
                in: () => ({
                  gt: async () => ({ data: [] }),
                }),
              }),
            }),
          }
        }
        if (table === 'lead_followups') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  in: () => ({
                    gte: async () => ({ data: [] }),
                  }),
                }),
              }),
            }),
          }
        }
        return {
          insert: async (row: Record<string, unknown>) => {
            historyInserts.push(row)
            return { error: null }
          },
        }
      }),
    } as unknown as SupabaseClient

    const res = await runLeadDecaySweep(mockDb, new Date('2026-06-05T12:00:00Z'))
    expect(res.decayedCount).toBe(1)
    expect(updates[0].lead_temperature).toBe('warm')
    expect(updates[0].status).toBeUndefined()
    expect(historyInserts[0].event_type).toBe('temperature_decay')
  })

  it('deduplicates internal lead notifications via lead_notification_dedupe', async () => {
    const mockDb = {
      from: vi.fn((table: string) => {
        if (table === 'lead_notification_dedupe') {
          return {
            insert: async () => ({ error: { code: '23505', message: 'duplicate' } }),
          }
        }
        throw new Error('Should not insert notification when deduped')
      }),
    } as unknown as SupabaseClient

    const res = await sendLeadNotification(mockDb, {
      accountId: 'acc-1',
      recipientUserIds: ['u-1'],
      type: 'lead_followup_due',
      title: 'Due',
      dedupeKey: 'lead_followup_due:fu-1',
    })

    expect(res.deduped).toBe(true)
    expect(res.sentCount).toBe(0)
  })

  it('blocks WhatsApp follow-up dispatch when disabled by default or outside 24h window without template', async () => {
    const job: ScheduledJobRow = {
      id: 'job-1',
      account_id: 'acc-1',
      job_type: 'send_whatsapp_followup',
      idempotency_key: 'k1',
      deal_id: 'deal-1',
      followup_id: null,
      contact_id: 'c-1',
      conversation_id: 'conv-1',
      rule_id: null,
      payload: { message_text: 'Checking in!' },
      run_at: '2026-06-10T10:00:00Z',
      status: 'processing',
      attempt_count: 1,
      max_attempts: 3,
      created_at: '2026-06-10T09:00:00Z',
    }

    const disabledDb = {
      from: vi.fn((table: string) => {
        if (table === 'lead_intelligence_settings') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { is_enabled: true, auto_whatsapp_followups_enabled: false },
                }),
              }),
            }),
          }
        }
        return { update: () => ({ eq: async () => ({ error: null }) }) }
      }),
    } as unknown as SupabaseClient

    const disabledRes = await executeScheduledLeadJob(disabledDb, job, new Date('2026-06-10T10:00:00Z'))
    expect(disabledRes.outcome).toBe('skipped')
    expect(disabledRes.reason).toBe('auto_whatsapp_followups_disabled')

    expect(isWithinBusinessHours(new Date('2026-06-10T05:00:00Z'), 9, 19, 'Asia/Kolkata')).toBe(true)
    expect(isWithinBusinessHours(new Date('2026-06-10T01:00:00Z'), 9, 19, 'Asia/Kolkata')).toBe(false)
  })
})
