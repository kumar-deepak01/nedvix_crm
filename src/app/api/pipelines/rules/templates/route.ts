import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { INDUSTRY_RULE_TEMPLATES } from '@/lib/pipelines/rule-templates'

const applyTemplateSchema = z.object({
  templateId: z.string().min(1),
  hotStageId: z.string().uuid().nullable().optional(),
  warmStageId: z.string().uuid().nullable().optional(),
  coldStageId: z.string().uuid().nullable().optional(),
})

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const raw = await request.json().catch(() => null)
    const parsed = applyTemplateSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid template payload' },
        { status: 400 },
      )
    }

    const template = INDUSTRY_RULE_TEMPLATES.find((t) => t.id === parsed.data.templateId)
    if (!template) {
      return NextResponse.json({ error: 'Template not found' }, { status: 404 })
    }

    const stageIdsToVerify = [
      parsed.data.hotStageId,
      parsed.data.warmStageId,
      parsed.data.coldStageId,
    ].filter((id): id is string => Boolean(id))

    if (stageIdsToVerify.length > 0) {
      const { data: ownedStages } = await ctx.supabase
        .from('pipeline_stages')
        .select('id, pipelines!inner(account_id)')
        .in('id', stageIdsToVerify)
        .eq('pipelines.account_id', ctx.accountId)

      const ownedSet = new Set((ownedStages ?? []).map((s: { id: string }) => s.id))
      if (stageIdsToVerify.some((id) => !ownedSet.has(id))) {
        return NextResponse.json(
          { error: 'One or more selected stages do not belong to this organization' },
          { status: 400 },
        )
      }
    }

    const rows = template.rules.map((r) => {
      const temp = r.actions.set_temperature
      const mappedStage =
        temp === 'hot'
          ? parsed.data.hotStageId ?? null
          : temp === 'warm'
            ? parsed.data.warmStageId ?? null
            : temp === 'cold'
              ? parsed.data.coldStageId ?? null
              : null

      return {
        account_id: ctx.accountId,
        name: r.name,
        description: r.description,
        trigger_event: r.trigger_event,
        condition_logic: r.condition_logic,
        conditions: r.conditions,
        actions: {
          ...r.actions,
          ...(mappedStage ? { move_stage_id: mappedStage } : {}),
        },
        priority: r.priority,
        stop_on_match: r.stop_on_match,
        is_active: true,
        is_greeting_rule: r.is_greeting_rule,
      }
    })

    const { data, error } = await ctx.supabase
      .from('lead_intelligence_rules')
      .insert(rows)
      .select('*')

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ rules: data ?? [] }, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
