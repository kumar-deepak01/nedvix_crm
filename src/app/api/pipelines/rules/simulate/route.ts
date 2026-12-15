import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { simulateRules } from '@/lib/pipelines/rules-engine'
import type { LeadIntelligenceRule, PipelineStage } from '@/types'

const simulateSchema = z.object({
  messageText: z.string().max(4000),
  pipelineId: z.string().uuid().optional(),
  stageId: z.string().uuid().nullable().optional(),
  temperature: z.enum(['hot', 'warm', 'cold', 'unclassified']).default('unclassified'),
  score: z.number().int().min(0).max(100).nullable().default(null),
})

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('viewer')
    const raw = await request.json().catch(() => null)
    const parsed = simulateSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid simulation input' },
        { status: 400 },
      )
    }

    const input = parsed.data
    const [rulesRes, stagesRes] = await Promise.all([
      ctx.supabase
        .from('lead_intelligence_rules')
        .select('*')
        .eq('account_id', ctx.accountId)
        .order('priority', { ascending: true }),
      input.pipelineId
        ? ctx.supabase
            .from('pipeline_stages')
            .select('id, pipeline_id, name, position, color, is_won, is_lost, sla_hours, created_at, pipelines!inner(account_id)')
            .eq('pipeline_id', input.pipelineId)
            .eq('pipelines.account_id', ctx.accountId)
            .order('position', { ascending: true })
        : Promise.resolve({ data: [] }),
    ])

    const rules = (rulesRes.data ?? []) as LeadIntelligenceRule[]
    const stages = (stagesRes.data ?? []) as PipelineStage[]

    const result = simulateRules({
      messageText: input.messageText,
      currentTemperature: input.temperature,
      currentScore: input.score,
      currentStageId: input.stageId ?? null,
      stages,
      rules,
    })

    return NextResponse.json({ simulation: result })
  } catch (error) {
    return toErrorResponse(error)
  }
}
