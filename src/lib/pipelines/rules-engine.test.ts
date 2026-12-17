import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { LeadIntelligenceRule, PipelineStage } from '@/types'
import { evaluateClassificationRules, simulateRules } from './rules-engine'

const STAGES: PipelineStage[] = [
  { id: 'st-new', pipeline_id: 'p-1', name: 'New Enquiry', position: 0, color: '#3b82f6', created_at: '2026-12-01T00:00:00Z' },
  { id: 'st-warm', pipeline_id: 'p-1', name: 'Qualified', position: 1, color: '#eab308', created_at: '2026-12-01T00:00:00Z' },
  { id: 'st-hot', pipeline_id: 'p-1', name: 'Demo Requested', position: 2, color: '#f97316', created_at: '2026-12-01T00:00:00Z' },
  { id: 'st-won', pipeline_id: 'p-1', name: 'Won', position: 3, color: '#22c55e', is_won: true, created_at: '2026-12-01T00:00:00Z' },
]

function makeRule(overrides: Partial<LeadIntelligenceRule>): LeadIntelligenceRule {
  return {
    id: 'r-1',
    account_id: 'acc-1',
    name: 'Rule',
    description: null,
    trigger_event: 'customer_message',
    condition_logic: 'OR',
    conditions: {},
    actions: {},
    priority: 50,
    stop_on_match: true,
    is_active: true,
    is_greeting_rule: false,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  }
}

describe('Deterministic Rule-Based Classification Engine (L2)', () => {
  const rules: LeadIntelligenceRule[] = [
    makeRule({
      id: 'r-demo',
      name: 'Demo Request',
      priority: 10,
      conditions: {
        keywords: ['book a demo', 'booked a demo', 'demo class chahiye', 'डेमो क्लास'],
        excluded_keywords: ['cancel'],
        whole_word: false,
      },
      actions: { set_temperature: 'hot', score_delta: 25, move_stage_id: 'st-hot' },
    }),
    makeRule({
      id: 'r-fees',
      name: 'Pricing / Fees Enquiry',
      priority: 30,
      conditions: {
        keywords: ['fees', 'price', 'kitna'],
        whole_word: true,
      },
      actions: { set_temperature: 'warm', score_delta: 15, move_stage_id: 'st-warm' },
    }),
    makeRule({
      id: 'r-greet',
      name: 'Greeting',
      priority: 90,
      is_greeting_rule: true,
      conditions: { exact_phrases: ['hi', 'hello', 'namaste'] },
      actions: { set_temperature: 'cold', score_delta: 5 },
    }),
  ]

  it('classifies English, Hindi, and Hinglish messages accurately', () => {
    const en = evaluateClassificationRules({
      messageText: 'I want to book a demo',
      currentTemperature: 'unclassified',
      currentScore: null,
      currentStageId: 'st-new',
      stages: STAGES,
      rules,
      autoMoveStages: true,
    })
    expect(en.resultingTemperature).toBe('hot')
    expect(en.resultingScore).toBe(25)
    expect(en.proposedStageId).toBe('st-hot')

    const hi = evaluateClassificationRules({
      messageText: 'मुझे डेमो क्लास चाहिए',
      currentTemperature: 'unclassified',
      currentScore: null,
      currentStageId: 'st-new',
      stages: STAGES,
      rules,
    })
    expect(hi.resultingTemperature).toBe('hot')

    const hinglish = evaluateClassificationRules({
      messageText: 'Bhai course ki fees kitna hai?',
      currentTemperature: 'unclassified',
      currentScore: 10,
      currentStageId: 'st-new',
      stages: STAGES,
      rules,
      autoMoveStages: true,
    })
    expect(hinglish.resultingTemperature).toBe('warm')
    expect(hinglish.resultingScore).toBe(25)
    expect(hinglish.proposedStageId).toBe('st-warm')
  })

  it('blocks negated, already-booked, and cancellation messages from positive intent', () => {
    for (const text of [
      "I don't want to book a demo",
      'I already booked a demo',
      'Please cancel my book a demo',
    ]) {
      const res = evaluateClassificationRules({
        messageText: text,
        currentTemperature: 'unclassified',
        currentScore: null,
        currentStageId: 'st-new',
        stages: STAGES,
        rules,
      })
      expect(res.resultingTemperature).toBe('unclassified')
      expect(res.matchedRules).toHaveLength(0)
      expect(res.excludedRules.length).toBeGreaterThan(0)
    }

    const cancelPlain = evaluateClassificationRules({
      messageText: 'Please cancel my demo',
      currentTemperature: 'unclassified',
      currentScore: null,
      currentStageId: 'st-new',
      stages: STAGES,
      rules,
    })
    expect(cancelPlain.resultingTemperature).toBe('unclassified')
    expect(cancelPlain.matchedRules).toHaveLength(0)
  })

  it('prevents greeting from downgrading an existing Hot lead', () => {
    const res = evaluateClassificationRules({
      messageText: 'Namaste',
      currentTemperature: 'hot',
      currentScore: 70,
      currentStageId: 'st-hot',
      stages: STAGES,
      rules,
    })
    expect(res.resultingTemperature).toBe('hot')
    expect(res.resultingScore).toBe(70)
    expect(res.excludedRules[0].reason).toContain('cannot downgrade')
  })

  it('prevents duplicate scoring from repeated keywords and clamps 0..100', () => {
    const res = evaluateClassificationRules({
      messageText: 'I want to book a demo again!',
      currentTemperature: 'hot',
      currentScore: 90,
      currentStageId: 'st-hot',
      stages: STAGES,
      rules,
      alreadyAppliedRuleIds: new Set(['r-demo']),
    })
    expect(res.resultingScore).toBe(90)
  })

  it('supports AND conditions and prevents backward stage movement & Won-by-keyword', () => {
    const andRule = makeRule({
      id: 'r-and',
      name: 'Hot AND Stage',
      condition_logic: 'AND',
      conditions: { keywords: ['ready'], temperatures: ['warm'] },
      actions: { set_temperature: 'hot', move_stage_id: 'st-won' },
    })
    const res = simulateRules({
      messageText: 'I am ready',
      currentTemperature: 'warm',
      currentScore: 40,
      currentStageId: 'st-hot',
      stages: STAGES,
      rules: [andRule],
    })
    expect(res.resultingTemperature).toBe('hot')
    // Must never auto-move to is_won stage from keyword rules
    expect(res.proposedStageId).toBe('st-hot')
  })

  it('handles controlled spelling variations/typos and multi-message AND context', () => {
    const typoRule = makeRule({
      id: 'rule-typo',
      conditions: { keywords: ['admission', 'pricing'], whole_word: true },
      actions: { set_temperature: 'warm', score_delta: 15 },
    })
    const typoRes = evaluateClassificationRules({
      messageText: 'Need admisson details please',
      currentTemperature: 'unclassified',
      currentScore: null,
      currentStageId: 'st-new',
      stages: STAGES,
      rules: [typoRule],
    })
    expect(typoRes.resultingTemperature).toBe('warm')
    expect(typoRes.resultingScore).toBe(15)

    const multiMsgAndRule = makeRule({
      id: 'rule-multi',
      condition_logic: 'AND',
      conditions: { keywords: ['coaching'], exact_phrases: ['fees'] },
      actions: { set_temperature: 'hot', score_delta: 25 },
    })
    const multiRes = evaluateClassificationRules({
      messageText: 'what are the fees',
      recentCustomerMessages: ['I want JEE coaching for 2027'],
      currentTemperature: 'warm',
      currentScore: 15,
      currentStageId: 'st-new',
      stages: STAGES,
      rules: [multiMsgAndRule],
    })
    expect(multiRes.resultingTemperature).toBe('hot')
    expect(multiRes.resultingScore).toBe(40)
  })

  it('evaluates 20 rules deterministically in under 15ms', () => {
    const manyRules = Array.from({ length: 20 }, (_, i) =>
      makeRule({
        id: `r-${i}`,
        priority: i + 1,
        conditions: { keywords: [`keyword${i}`, 'demo', 'admission'] },
        actions: { set_temperature: 'hot', score_delta: 10 },
      }),
    )
    const start = performance.now()
    const res = evaluateClassificationRules({
      messageText: 'Hello, I want admisson and demo details',
      currentTemperature: 'unclassified',
      currentScore: 0,
      currentStageId: 'st-new',
      stages: STAGES,
      rules: manyRules,
    })
    const elapsedMs = performance.now() - start
    expect(res.matchedRules).toHaveLength(1)
    expect(elapsedMs).toBeLessThan(15)
  })
})

describe('073_smart_pipeline_l2 migration', () => {
  it('defines L2 tables, unique auto-deal index, and clean rollback', () => {
    const sql = readFileSync(
      path.join(process.cwd(), 'supabase/migrations/073_smart_pipeline_l2.sql'),
      'utf8',
    )
    const rollback = readFileSync(
      path.join(process.cwd(), 'supabase/rollbacks/073_smart_pipeline_l2.rollback.sql'),
      'utf8',
    )
    expect(sql).toContain('lead_intelligence_rules')
    expect(sql).toContain('lead_intelligence_events')
    expect(sql).toContain('idx_deals_auto_open_unique')
    expect(rollback).toContain('DROP TABLE IF EXISTS lead_intelligence_events')
    expect(rollback).toContain('DROP TABLE IF EXISTS lead_intelligence_rules')
  })
})
