import { describe, expect, it } from 'vitest'
import { processInboundLeadIntelligence } from './lead-processor'
import type { SupabaseClient } from '@supabase/supabase-js'

function makeFakeAdmin(opts: {
  enabled?: boolean
  autoCreate?: boolean
  autoCreateStageId?: string | null
  manualOverride?: boolean
  duplicateEvent?: boolean
  raceDealCreate?: boolean
}) {
  const tables: Record<string, Array<Record<string, unknown>>> = {
    lead_intelligence_settings: opts.enabled === false
      ? []
      : [
          {
            account_id: 'acc-1',
            is_enabled: true,
            classification_mode: 'rule_based',
            auto_create_deals: opts.autoCreate ?? true,
            auto_create_pipeline_id: 'pipe-1',
            auto_create_stage_id: opts.autoCreateStageId === undefined ? 'st-1' : opts.autoCreateStageId,
            auto_create_default_temperature: 'unclassified',
            auto_move_stages: true,
            auto_scoring_enabled: true,
            respect_manual_override: true,
          },
        ],
    lead_intelligence_events: opts.duplicateEvent
      ? [{ id: 'ev-1', account_id: 'acc-1', idempotency_key: 'wamid-1', status: 'processed', attempt_count: 1 }]
      : [],
    pipelines: [{ id: 'pipe-1', account_id: 'acc-1' }],
    pipeline_stages: [
      { id: 'st-1', pipeline_id: 'pipe-1', name: 'New', position: 0, color: '#3b82f6', is_won: false },
      { id: 'st-2', pipeline_id: 'pipe-1', name: 'Hot', position: 1, color: '#f97316', is_won: false },
    ],
    accounts: [{ id: 'acc-1', default_currency: 'INR' }],
    deals: opts.manualOverride
      ? [
          {
            id: 'deal-existing',
            account_id: 'acc-1',
            pipeline_id: 'pipe-1',
            stage_id: 'st-1',
            contact_id: 'c-1',
            status: 'open',
            lead_temperature: 'cold',
            lead_score: 10,
            manual_override: true,
            last_customer_activity_at: null,
          },
        ]
      : opts.raceDealCreate
        ? [
            {
              id: 'deal-raced',
              account_id: 'acc-1',
              pipeline_id: 'pipe-1',
              stage_id: 'st-1',
              contact_id: 'c-1',
              status: 'open',
              lead_temperature: 'unclassified',
              lead_score: null,
              manual_override: false,
            },
          ]
        : [],
    lead_intelligence_rules: [
      {
        id: 'rule-hot',
        account_id: 'acc-1',
        name: 'Demo Request',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: { keywords: ['book demo'], whole_word: false },
        actions: { set_temperature: 'hot', score_delta: 25, move_stage_id: 'st-2' },
        priority: 10,
        stop_on_match: true,
        is_active: true,
        is_greeting_rule: false,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    lead_classification_history: [],
  }

  let insertCount = 0
  const makeBuilder = (table: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = []
    let pendingInsert: Record<string, unknown> | null = null
    let pendingUpdate: Record<string, unknown> | null = null
    const runRows = () => (tables[table] ?? []).filter((r) => filters.every((fn) => fn(r)))

    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => {
        filters.push((r) => r[c] === v)
        return b
      },
      not: () => b,
      order: () => b,
      limit: () => b,
      insert: (row: Record<string, unknown>) => {
        if (table === 'lead_intelligence_events' && opts.duplicateEvent) {
          return {
            select: () => ({
              single: async () => ({ data: null, error: { code: '23505', message: 'duplicate' } }),
            }),
          }
        }
        pendingInsert = { id: `${table}-${++insertCount}`, ...row }
        tables[table].push(pendingInsert)
        return b
      },
      update: (patch: Record<string, unknown>) => {
        pendingUpdate = patch
        return b
      },
      single: async () => ({ data: pendingInsert ?? runRows()[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: pendingInsert ?? runRows()[0] ?? null, error: null }),
      then: (res: (v: { data: unknown; error: null }) => void) => {
        if (pendingUpdate) {
          for (const r of runRows()) Object.assign(r, pendingUpdate)
        }
        return res({ data: runRows(), error: null })
      },
    }
    return b
  }

  return {
    tables,
    admin: { from: (t: string) => makeBuilder(t) } as unknown as SupabaseClient,
  }
}

describe('processInboundLeadIntelligence', () => {
  it('returns disabled immediately when Smart Lead Intelligence is off', async () => {
    const { admin, tables } = makeFakeAdmin({ enabled: false })
    const res = await processInboundLeadIntelligence({
      admin,
      accountId: 'acc-1',
      userId: 'u-1',
      contactId: 'c-1',
      contactLabel: 'Anil',
      conversationId: 'conv-1',
      whatsappMessageId: 'wamid-1',
      messageText: 'I want to book demo',
      receivedAt: '2026-12-15T10:00:00Z',
    })
    expect(res.status).toBe('disabled')
    expect(tables.deals).toHaveLength(0)
  })

  it('skips duplicate webhook deliveries idempotently', async () => {
    const { admin } = makeFakeAdmin({ duplicateEvent: true })
    const res = await processInboundLeadIntelligence({
      admin,
      accountId: 'acc-1',
      userId: 'u-1',
      contactId: 'c-1',
      contactLabel: 'Anil',
      conversationId: 'conv-1',
      whatsappMessageId: 'wamid-1',
      messageText: 'I want to book demo',
      receivedAt: '2026-12-15T10:00:00Z',
    })
    expect(res.status).toBe('duplicate')
  })

  it('auto-creates deal, classifies Hot, moves stage, and records history', async () => {
    const { admin, tables } = makeFakeAdmin({ enabled: true, autoCreate: true })
    const res = await processInboundLeadIntelligence({
      admin,
      accountId: 'acc-1',
      userId: 'u-1',
      contactId: 'c-1',
      contactLabel: 'Anil',
      conversationId: 'conv-1',
      whatsappMessageId: 'wamid-2',
      messageText: 'Hi I want to book demo',
      receivedAt: '2026-12-15T10:00:00Z',
    })
    expect(res.status).toBe('processed')
    expect(tables.deals).toHaveLength(1)
    expect(tables.deals[0].lead_temperature).toBe('hot')
    expect(tables.deals[0].lead_score).toBe(25)
    expect(tables.deals[0].stage_id).toBe('st-2')
    expect(tables.lead_classification_history).toHaveLength(1)
  })

  it('respects manual_override and does not overwrite temperature/score/stage', async () => {
    const { admin, tables } = makeFakeAdmin({ manualOverride: true })
    const res = await processInboundLeadIntelligence({
      admin,
      accountId: 'acc-1',
      userId: 'u-1',
      contactId: 'c-1',
      contactLabel: 'Anil',
      conversationId: 'conv-1',
      whatsappMessageId: 'wamid-3',
      messageText: 'I want to book demo',
      receivedAt: '2026-12-15T10:00:00Z',
    })
    expect(res.status).toBe('processed')
    expect(tables.deals[0].lead_temperature).toBe('cold')
    expect(tables.deals[0].lead_score).toBe(10)
    expect(tables.deals[0].stage_id).toBe('st-1')
    expect(tables.lead_classification_history).toHaveLength(0)
  })

  it('auto-creates deal using first pipeline stage when auto_create_stage_id is null', async () => {
    const { admin, tables } = makeFakeAdmin({
      enabled: true,
      autoCreate: true,
      autoCreateStageId: null,
    })
    const res = await processInboundLeadIntelligence({
      admin,
      accountId: 'acc-1',
      userId: 'u-1',
      contactId: 'c-1',
      contactLabel: 'Deepak',
      conversationId: 'conv-1',
      whatsappMessageId: 'wamid-null-stage',
      messageText: 'Hello, need info',
      receivedAt: '2026-12-17T07:00:00Z',
    })
    expect(res.status).toBe('processed')
    expect(tables.deals).toHaveLength(1)
    expect(tables.deals[0].pipeline_id).toBe('pipe-1')
    expect(tables.deals[0].stage_id).toBe('st-1')
  })
})
