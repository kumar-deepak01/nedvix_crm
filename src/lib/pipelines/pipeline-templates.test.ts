import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  PIPELINE_TEMPLATES,
  TRIGGER_EVENT_OPTIONS,
  buildRuleSummary,
  durationPartsToMinutes,
  formatDurationLabel,
  minutesToDurationParts,
} from './pipeline-templates'
import type { LeadRuleTriggerEvent } from '@/types'

describe('Pipeline Templates & Simple Rule Builder Helpers', () => {
  it('provides all 7 required industry & custom pipeline templates with valid stages', () => {
    const names = PIPELINE_TEMPLATES.map((t) => t.name)
    expect(names).toEqual([
      'Education & Admission',
      'Sales & Business',
      'Healthcare & Clinics',
      'Real Estate',
      'Digital Marketing & Services',
      'E-commerce & Retail',
      'Custom Pipeline',
    ])

    for (const tpl of PIPELINE_TEMPLATES) {
      expect(tpl.stages.length).toBeGreaterThanOrEqual(4)
      expect(tpl.stages.some((s) => s.is_won === true)).toBe(true)
      expect(tpl.stages.some((s) => s.is_lost === true)).toBe(true)
      for (const s of tpl.stages) {
        expect(s.color).toMatch(/^#[0-9a-f]{6}$/i)
      }
    }
  })

  it('maps all 12 supported LeadRuleTriggerEvent values to human-readable labels', () => {
    const expected: LeadRuleTriggerEvent[] = [
      'customer_message',
      'new_enquiry',
      'appointment_created',
      'appointment_confirmed',
      'appointment_rescheduled',
      'appointment_cancelled',
      'appointment_completed',
      'appointment_no_show',
      'flow_completed',
      'flow_button_clicked',
      'flow_list_selected',
      'lead_reengaged',
    ]
    const actual = TRIGGER_EVENT_OPTIONS.map((o) => o.value)
    for (const ev of expected) {
      expect(actual).toContain(ev)
    }
    expect(TRIGGER_EVENT_OPTIONS.every((o) => o.label.trim().length > 0)).toBe(true)
  })

  it('converts durations cleanly between minutes, hours, and days', () => {
    expect(minutesToDurationParts(0)).toEqual({ value: 0, unit: 'minutes' })
    expect(minutesToDurationParts(45)).toEqual({ value: 45, unit: 'minutes' })
    expect(minutesToDurationParts(120)).toEqual({ value: 2, unit: 'hours' })
    expect(minutesToDurationParts(1440)).toEqual({ value: 1, unit: 'days' })
    expect(durationPartsToMinutes(3, 'days')).toBe(4320)
    expect(durationPartsToMinutes(2, 'hours')).toBe(120)
    expect(formatDurationLabel(0)).toBe('Immediately')
    expect(formatDurationLabel(60)).toBe('After 1 hour')
    expect(formatDurationLabel(2880)).toBe('After 2 days')
  })

  it('builds a clear human-readable rule summary', () => {
    const summary = buildRuleSummary({
      triggerEvent: 'customer_message',
      keywords: ['book demo', 'demo chahiye'],
      exactPhrases: [],
      excludedKeywords: ['cancel'],
      conditionLogic: 'OR',
      temperature: 'hot',
      scoreDelta: '25',
      stageName: 'Demo Booked',
      followupTitle: 'Call student',
      followupDelayMinutes: 60,
      notifyAssignedAgent: true,
      notifyAdmins: false,
      waEnabled: false,
    })
    expect(summary).toContain('Customer sends a message')
    expect(summary).toContain('HOT')
    expect(summary).toContain('+25 score')
    expect(summary).toContain('Demo Booked')
    expect(summary).toContain('Call student')
    expect(summary).toContain('notify assigned agent')
  })

  it('migration 086 adds default_pipeline_id with ON DELETE SET NULL without modifying auto_create_pipeline_id', () => {
    const sql086 = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/086_pipeline_default_selection.sql'),
      'utf8',
    )
    const rollback086 = readFileSync(
      resolve(process.cwd(), 'supabase/rollbacks/086_pipeline_default_selection.rollback.sql'),
      'utf8',
    )
    expect(sql086).toContain('ADD COLUMN IF NOT EXISTS default_pipeline_id UUID')
    expect(sql086).toContain('REFERENCES public.pipelines(id) ON DELETE SET NULL')
    expect(sql086).toContain('WHERE s.default_pipeline_id IS NULL')
    expect(rollback086).toContain('DROP COLUMN IF EXISTS default_pipeline_id')
  })

  it('PATCH /api/pipelines/settings validates default_pipeline_id ownership and decouples it from auto_create_pipeline_id', async () => {
    const upsertPayloads: Array<Record<string, unknown>> = []
    const foreignPipelineId = '99999999-9999-4999-8999-999999999999'
    const ownPipelineId = '11111111-1111-4111-8111-111111111111'

    vi.resetModules()
    vi.doMock('@/lib/auth/account', () => ({
      requireRole: vi.fn().mockResolvedValue({
        accountId: 'acc-1',
        userId: 'user-1',
        supabase: {
          from: (table: string) => {
            if (table === 'pipelines') {
              return {
                select: () => ({
                  eq: (_c: string, val: string) => ({
                    eq: () => ({
                      maybeSingle: async () => ({
                        data: val === ownPipelineId ? { id: ownPipelineId } : null,
                        error: null,
                      }),
                    }),
                  }),
                }),
              }
            }
            if (table === 'lead_intelligence_settings') {
              return {
                upsert: (payload: Record<string, unknown>) => {
                  upsertPayloads.push(payload)
                  return {
                    select: () => ({
                      single: async () => ({
                        data: {
                          account_id: 'acc-1',
                          default_pipeline_id: payload.default_pipeline_id ?? null,
                          auto_create_pipeline_id: 'existing-routing-pipe',
                          auto_create_stage_id: 'existing-routing-stage',
                        },
                        error: null,
                      }),
                    }),
                  }
                },
              }
            }
            return {}
          },
        },
      }),
      toErrorResponse: vi.fn((e: unknown) =>
        new Response(JSON.stringify({ error: String(e) }), { status: 500 }),
      ),
    }))

    const { PATCH } = await import('@/app/api/pipelines/settings/route')

    const crossTenantRes = await PATCH(
      new Request('https://app.test/api/pipelines/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ default_pipeline_id: foreignPipelineId }),
      }),
    )
    expect(crossTenantRes.status).toBe(400)

    const validRes = await PATCH(
      new Request('https://app.test/api/pipelines/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ default_pipeline_id: ownPipelineId }),
      }),
    )
    expect(validRes.status).toBe(200)
    expect(upsertPayloads).toHaveLength(1)
    expect(upsertPayloads[0].default_pipeline_id).toBe(ownPipelineId)
    expect(upsertPayloads[0].auto_create_pipeline_id).toBeUndefined()
    expect(upsertPayloads[0].auto_create_stage_id).toBeUndefined()
  })
})
