import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { PipelineStage } from '@/types'

const mockLoadAiConfig = vi.fn()
const mockGenerateReply = vi.fn()

vi.mock('@/lib/ai/config', () => ({
  loadAiConfig: (...args: unknown[]) => mockLoadAiConfig(...args),
}))

vi.mock('@/lib/ai/generate', () => ({
  generateReply: (...args: unknown[]) => mockGenerateReply(...args),
}))

import {
  checkAiClassificationQuota,
  enqueueAiClassificationWindow,
  isSimpleGreetingOrAck,
  parseAndValidateAiClassificationOutput,
  runAiLeadClassificationForDeal,
} from './ai-classifier'

const STAGES: PipelineStage[] = [
  { id: '11111111-1111-1111-1111-111111111111', pipeline_id: 'p-1', name: 'New', position: 0, color: '#6366f1', created_at: '2026-01-01T00:00:00Z' },
  { id: '22222222-2222-2222-2222-222222222222', pipeline_id: 'p-1', name: 'Qualified', position: 1, color: '#f59e0b', created_at: '2026-01-01T00:00:00Z' },
  { id: '33333333-3333-3333-3333-333333333333', pipeline_id: 'p-1', name: 'Won', position: 2, color: '#22c55e', is_won: true, created_at: '2026-01-01T00:00:00Z' },
]

describe('Smart Pipeline L5 — Optional Hybrid & Full AI Classification', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('filters simple greetings and acknowledgements from unnecessary AI analysis', () => {
    expect(isSimpleGreetingOrAck('Hi')).toBe(true)
    expect(isSimpleGreetingOrAck('ok thanks!')).toBe(true)
    expect(isSimpleGreetingOrAck('Namaste')).toBe(true)
    expect(isSimpleGreetingOrAck('What is the price for the annual plan?')).toBe(false)
  })

  it('validates structured AI output, clamps score/confidence, and blocks cross-account or Won stages', () => {
    const valid = parseAndValidateAiClassificationOutput(
      '```json\n{"temperature":"hot","score":140,"stage_id":"22222222-2222-2222-2222-222222222222","intent":"Wants to buy","reason":"Asked for payment link","evidence":["Send payment link"],"objections":[],"next_action":"Send link","human_attention_required":false,"confidence":1.5,"ambiguous":false}\n```',
      STAGES,
    )
    expect(valid).not.toBeNull()
    expect(valid?.score).toBe(100)
    expect(valid?.confidence).toBe(1)
    expect(valid?.stage_id).toBe('22222222-2222-2222-2222-222222222222')

    // Rejects Won stage and cross-account stage
    const wonRejected = parseAndValidateAiClassificationOutput(
      JSON.stringify({
        temperature: 'hot',
        score: 90,
        stage_id: '33333333-3333-3333-3333-333333333333',
        intent: 'Buying',
        reason: 'Said yes',
        next_action: 'Close',
        confidence: 0.9,
      }),
      STAGES,
    )
    expect(wonRejected?.stage_id).toBeNull()

    // Rejects malformed JSON
    expect(parseAndValidateAiClassificationOutput('not json at all', STAGES)).toBeNull()
  })

  it('anchors 15-minute coalescing window to first message and never restarts on subsequent messages', async () => {
    const upserts: Array<Record<string, unknown>> = []
    const windowUpdates: Array<Record<string, unknown>> = []
    let existingWindow: {
      id: string
      status: string
      first_pending_message_at: string
      window_expires_at: string
      pending_message_ids: string[]
    } | null = null

    const mockDb = {
      from: vi.fn((table: string) => {
        if (table === 'lead_ai_analysis_windows') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: existingWindow }),
                }),
              }),
            }),
            upsert: async (row: Record<string, unknown>) => {
              upserts.push(row)
              existingWindow = {
                id: 'win-1',
                status: 'collecting',
                first_pending_message_at: String(row.first_pending_message_at),
                window_expires_at: String(row.window_expires_at),
                pending_message_ids: row.pending_message_ids as string[],
              }
              return { error: null }
            },
            update: (patch: Record<string, unknown>) => {
              windowUpdates.push(patch)
              return { eq: async () => ({ error: null }) }
            },
          }
        }
        if (table === 'deals') {
          return {
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          }
        }
        return {
          insert: async () => ({ error: null }),
        }
      }),
    } as unknown as SupabaseClient

    const t0 = new Date('2026-06-15T10:00:00.000Z')
    const first = await enqueueAiClassificationWindow(mockDb, {
      accountId: 'acc-1',
      dealId: 'deal-1',
      conversationId: 'conv-1',
      whatsappMessageId: 'wamid.1',
      messageText: 'Tell me about your course fees',
      windowMinutes: 15,
      now: t0,
    })
    expect(first.queued).toBe(true)
    expect(first.windowExpiresAt).toBe('2026-06-15T10:15:00.000Z')

    // Second message 5 minutes later coalesces without shifting window_expires_at
    const second = await enqueueAiClassificationWindow(mockDb, {
      accountId: 'acc-1',
      dealId: 'deal-1',
      conversationId: 'conv-1',
      whatsappMessageId: 'wamid.2',
      messageText: 'Also do you have weekend batches?',
      windowMinutes: 15,
      now: new Date('2026-06-15T10:05:00.000Z'),
    })
    expect(second.queued).toBe(false)
    expect(second.reason).toBe('coalesced_into_open_window')
    expect(second.windowExpiresAt).toBe('2026-06-15T10:15:00.000Z')
    expect(upserts).toHaveLength(1)
    expect(windowUpdates[0].pending_message_ids).toEqual(['wamid.1', 'wamid.2'])
  })

  it('enforces daily and monthly AI classification quotas cleanly', async () => {
    const mockDb = {
      from: vi.fn(() => ({
        select: () => ({
          eq: () => ({
            gte: () => ({
              lte: async () => ({
                data: [
                  { usage_date: '2026-06-14', request_count: 50 },
                  { usage_date: '2026-06-15', request_count: 10 },
                ],
              }),
            }),
          }),
        }),
      })),
    } as unknown as SupabaseClient

    const ok = await checkAiClassificationQuota(mockDb, 'acc-1', 20, 100, new Date('2026-06-15T12:00:00Z'))
    expect(ok.allowed).toBe(true)

    const dailyExhausted = await checkAiClassificationQuota(mockDb, 'acc-1', 10, 100, new Date('2026-06-15T12:00:00Z'))
    expect(dailyExhausted.allowed).toBe(false)
    expect(dailyExhausted.reason).toBe('daily_quota_exhausted')

    const monthlyExhausted = await checkAiClassificationQuota(mockDb, 'acc-1', 100, 60, new Date('2026-06-15T12:00:00Z'))
    expect(monthlyExhausted.allowed).toBe(false)
    expect(monthlyExhausted.reason).toBe('monthly_quota_exhausted')
  })

  it('respects disabled AI, suggestion-only mode, and stale-result protection', async () => {
    const dealUpdates: Array<Record<string, unknown>> = []
    let dealUpdatedAt = '2026-06-15T10:00:00Z'

    const baseDb = (aiEnabled: boolean, suggestionOnly: boolean) =>
      ({
        from: vi.fn((table: string) => {
          if (table === 'lead_intelligence_settings') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      account_id: 'acc-1',
                      is_enabled: true,
                      classification_mode: 'hybrid',
                      auto_move_stages: true,
                      auto_scoring_enabled: true,
                      respect_manual_override: true,
                      ai_classification_enabled: aiEnabled,
                      ai_suggestion_only: suggestionOnly,
                      ai_min_confidence: 0.65,
                      ai_daily_limit: 100,
                      ai_monthly_limit: 2000,
                      ai_max_context_messages: 15,
                    },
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
                    maybeSingle: async () => ({
                      data: {
                        id: 'deal-1',
                        account_id: 'acc-1',
                        pipeline_id: 'p-1',
                        stage_id: STAGES[0].id,
                        contact_id: 'c-1',
                        conversation_id: 'conv-1',
                        status: 'open',
                        lead_temperature: 'warm',
                        lead_score: 40,
                        manual_override: false,
                        updated_at: dealUpdatedAt,
                      },
                    }),
                  }),
                }),
              }),
              update: (patch: Record<string, unknown>) => {
                dealUpdates.push(patch)
                return { eq: () => ({ eq: async () => ({ error: null }) }) }
              },
            }
          }
          if (table === 'lead_ai_usage_daily') {
            return {
              select: () => ({
                eq: () => ({
                  gte: () => ({ lte: async () => ({ data: [] }) }),
                  eq: () => ({ maybeSingle: async () => ({ data: null }) }),
                }),
              }),
              upsert: async () => ({ error: null }),
            }
          }
          if (table === 'pipeline_stages') {
            return {
              select: () => ({
                eq: () => ({ order: async () => ({ data: STAGES }) }),
              }),
            }
          }
          if (table === 'messages') {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    order: () => ({
                      limit: async () => ({
                        data: [
                          { sender_type: 'customer', content: 'Send me pricing details', created_at: '2026-06-15T09:55:00Z' },
                        ],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }
          }
          return {
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
            insert: async () => ({ error: null }),
          }
        }),
      }) as unknown as SupabaseClient

    // 1. Disabled AI makes zero AI calls
    const disabledRes = await runAiLeadClassificationForDeal(baseDb(false, false), {
      accountId: 'acc-1',
      dealId: 'deal-1',
      mode: 'auto',
    })
    expect(disabledRes.status).toBe('skipped')
    expect(mockGenerateReply).not.toHaveBeenCalled()

    // 2. Suggestion-only mode stores suggestion without overwriting lead_temperature
    mockLoadAiConfig.mockResolvedValue({
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      apiKey: 'secret',
      baseUrl: null,
    })
    mockGenerateReply.mockResolvedValue({
      text: JSON.stringify({
        temperature: 'hot',
        score: 85,
        stage_id: STAGES[1].id,
        intent: 'Pricing enquiry',
        reason: 'Asked for pricing',
        evidence: ['Send me pricing details'],
        objections: [],
        next_action: 'Share brochure',
        human_attention_required: false,
        confidence: 0.9,
        ambiguous: false,
      }),
      handoff: false,
      usage: { inputTokens: 100, outputTokens: 50 },
    })

    const sugRes = await runAiLeadClassificationForDeal(baseDb(true, true), {
      accountId: 'acc-1',
      dealId: 'deal-1',
      mode: 'auto',
    })
    expect(sugRes.status).toBe('suggested')
    const lastPatch = dealUpdates.at(-1)
    expect(lastPatch?.ai_analysis_status).toBe('suggested')
    expect(lastPatch?.lead_temperature).toBeUndefined()

    // 3. Stale AI result discarded when deal.updated_at changes mid-flight
    dealUpdates.length = 0
    mockGenerateReply.mockImplementationOnce(async () => {
      dealUpdatedAt = '2026-06-15T10:01:00Z'
      return {
        text: JSON.stringify({
          temperature: 'hot',
          score: 88,
          stage_id: STAGES[1].id,
          intent: 'Buying',
          reason: 'Ready',
          next_action: 'Call',
          confidence: 0.9,
        }),
        handoff: false,
        usage: { inputTokens: 50, outputTokens: 30 },
      }
    })
    const staleRes = await runAiLeadClassificationForDeal(baseDb(true, false), {
      accountId: 'acc-1',
      dealId: 'deal-1',
      mode: 'auto',
    })
    expect(staleRes.status).toBe('skipped')
    expect(staleRes.reason).toBe('stale_ai_result_discarded')
    expect(dealUpdates).toHaveLength(0)

    // 4. Schema compatibility & failed message query never sends empty transcript
    const aiSrc = readFileSync(
      path.join(process.cwd(), 'src/lib/pipelines/ai-classifier.ts'),
      'utf8',
    )
    expect(aiSrc).toContain('conversations!inner(account_id)')
    expect(aiSrc).toContain("sender_type === 'customer'")
    expect(aiSrc).not.toContain(".select('direction,")

    const errDb = baseDb(true, false)
    const origFrom = errDb.from
    errDb.from = vi.fn((table: string) => {
      if (table === 'messages') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: async () => ({
                    data: null,
                    error: { message: 'column does not exist' },
                  }),
                }),
              }),
            }),
          }),
        }
      }
      return origFrom(table)
    }) as unknown as SupabaseClient['from']

    mockGenerateReply.mockClear()
    const failRes = await runAiLeadClassificationForDeal(errDb, {
      accountId: 'acc-1',
      dealId: 'deal-1',
      mode: 'manual',
    })
    expect(failRes.status).toBe('failed')
    expect(failRes.reason).toBe('message_context_query_failed')
    expect(mockGenerateReply).not.toHaveBeenCalled()
  })
})
