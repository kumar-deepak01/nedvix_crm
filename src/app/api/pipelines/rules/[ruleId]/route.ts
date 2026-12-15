import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

const patchRuleSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(400).nullable().optional(),
  trigger_event: z
    .enum([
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
    ])
    .optional(),
  condition_logic: z.enum(['AND', 'OR']).optional(),
  conditions: z.record(z.string(), z.unknown()).optional(),
  actions: z.record(z.string(), z.unknown()).optional(),
  priority: z.number().int().min(1).max(10000).optional(),
  stop_on_match: z.boolean().optional(),
  is_active: z.boolean().optional(),
  is_greeting_rule: z.boolean().optional(),
})

export async function PATCH(
  request: Request,
  context: { params: Promise<{ ruleId: string }> },
) {
  try {
    const ctx = await requireRole('admin')
    const { ruleId } = await context.params
    const raw = await request.json().catch(() => null)
    const parsed = patchRuleSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid rule update' },
        { status: 400 },
      )
    }

    const moveStageId = parsed.data.actions?.move_stage_id
    if (typeof moveStageId === 'string' && moveStageId) {
      const { data: stage } = await ctx.supabase
        .from('pipeline_stages')
        .select('id, pipelines!inner(account_id)')
        .eq('id', moveStageId)
        .eq('pipelines.account_id', ctx.accountId)
        .maybeSingle()
      if (!stage) {
        return NextResponse.json(
          { error: 'Target stage does not belong to this organization' },
          { status: 400 },
        )
      }
    }

    const { data, error } = await ctx.supabase
      .from('lead_intelligence_rules')
      .update({
        ...parsed.data,
        updated_at: new Date().toISOString(),
      })
      .eq('id', ruleId)
      .eq('account_id', ctx.accountId)
      .select('*')
      .maybeSingle()

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    if (!data) {
      return NextResponse.json({ error: 'Rule not found' }, { status: 404 })
    }
    return NextResponse.json({ rule: data })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ ruleId: string }> },
) {
  try {
    const ctx = await requireRole('admin')
    const { ruleId } = await context.params

    const { error } = await ctx.supabase
      .from('lead_intelligence_rules')
      .delete()
      .eq('id', ruleId)
      .eq('account_id', ctx.accountId)

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ deleted: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}
