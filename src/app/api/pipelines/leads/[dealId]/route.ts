import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { dispatchDealMilestoneConversion } from '@/lib/integrations/meta-ads/triggers'

const patchDealSchema = z.object({
  lead_temperature: z.enum(['hot', 'warm', 'cold', 'unclassified']).optional(),
  lead_score: z.number().int().min(0).max(100).nullable().optional(),
  classification_reason: z.string().max(500).nullable().optional(),
  manual_override: z.boolean().optional(),
  stage_id: z.string().uuid().optional(),
  assigned_to: z.string().uuid().nullable().optional(),
  status: z.enum(['open', 'won', 'lost']).optional(),
})

export async function GET(
  _request: Request,
  context: { params: Promise<{ dealId: string }> },
) {
  try {
    const ctx = await requireRole('viewer')
    const { dealId } = await context.params

    const { data: deal, error } = await ctx.supabase
      .from('deals')
      .select(
        'id, user_id, account_id, pipeline_id, stage_id, contact_id, conversation_id, assigned_to, title, value, currency, notes, expected_close_date, status, closed_at, lead_temperature, lead_score, classification_reason, classification_source, matched_rule_name, manual_override, source, last_customer_activity_at, stage_entered_at, last_decay_at, auto_created, ai_analysis_status, ai_last_analyzed_at, ai_intent_summary, ai_suggested_action, ai_evidence, ai_objections, ai_confidence, ai_human_attention_required, ai_pending_suggestion, created_at, updated_at, contact:contacts(id, name, phone, email), assignee:profiles!deals_assigned_to_fkey(user_id, full_name, email, account_role)',
      )
      .eq('id', dealId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (error || !deal) {
      return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
    }

    return NextResponse.json({ deal })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ dealId: string }> },
) {
  try {
    const ctx = await requireRole('agent')
    const { dealId } = await context.params
    const raw = await request.json().catch(() => null)
    const parsed = patchDealSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid request payload' },
        { status: 400 },
      )
    }

    const { data: existing, error: findErr } = await ctx.supabase
      .from('deals')
      .select(
        'id, account_id, pipeline_id, stage_id, lead_temperature, lead_score, classification_reason, manual_override, assigned_to, status',
      )
      .eq('id', dealId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (findErr || !existing) {
      return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
    }

    const input = parsed.data
    const updatePatch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    }

    if (input.stage_id !== undefined) {
      const { data: stage } = await ctx.supabase
        .from('pipeline_stages')
        .select('id, pipeline_id')
        .eq('id', input.stage_id)
        .eq('pipeline_id', existing.pipeline_id)
        .maybeSingle()
      if (!stage) {
        return NextResponse.json({ error: 'Invalid stage for pipeline' }, { status: 400 })
      }
      updatePatch.stage_id = input.stage_id
    }

    if (input.lead_temperature !== undefined) {
      updatePatch.lead_temperature = input.lead_temperature
      updatePatch.classification_source =
        input.lead_temperature === 'unclassified' && input.manual_override === false
          ? 'unclassified'
          : 'manual'
    }
    if (input.lead_score !== undefined) {
      updatePatch.lead_score = input.lead_score
    }
    if (input.classification_reason !== undefined) {
      updatePatch.classification_reason = input.classification_reason?.trim() || null
    }
    if (input.manual_override !== undefined) {
      updatePatch.manual_override = input.manual_override
    }
    if (input.assigned_to !== undefined) {
      if (input.assigned_to !== null) {
        const { data: member } = await ctx.supabase
          .from('profiles')
          .select('user_id')
          .eq('account_id', ctx.accountId)
          .eq('user_id', input.assigned_to)
          .maybeSingle()
        if (!member) {
          return NextResponse.json({ error: 'Assignee not in organization' }, { status: 400 })
        }
      }
      updatePatch.assigned_to = input.assigned_to
    }
    if (input.status !== undefined) {
      updatePatch.status = input.status
    }

    const { data: updated, error: updErr } = await ctx.supabase
      .from('deals')
      .update(updatePatch)
      .eq('id', dealId)
      .eq('account_id', ctx.accountId)
      .select(
        'id, user_id, account_id, pipeline_id, stage_id, contact_id, conversation_id, assigned_to, title, value, currency, notes, expected_close_date, status, closed_at, lead_temperature, lead_score, classification_reason, classification_source, matched_rule_name, manual_override, source, last_customer_activity_at, stage_entered_at, created_at, updated_at, contact:contacts(id, name, phone, email), assignee:profiles!deals_assigned_to_fkey(user_id, full_name, email, account_role)',
      )
      .single()

    if (updErr || !updated) {
      return NextResponse.json(
        { error: updErr?.message ?? 'Failed to update deal' },
        { status: 500 },
      )
    }

    const eventType =
      input.stage_id !== undefined && input.stage_id !== existing.stage_id
        ? 'stage_changed'
        : input.manual_override !== undefined &&
            input.manual_override !== existing.manual_override
          ? 'manual_override'
          : 'manual_classification'

    await ctx.supabase.from('lead_classification_history').insert({
      account_id: ctx.accountId,
      deal_id: dealId,
      actor_id: ctx.userId,
      event_type: eventType,
      previous_temperature: existing.lead_temperature,
      new_temperature: updated.lead_temperature,
      previous_score: existing.lead_score,
      new_score: updated.lead_score,
      previous_stage_id: existing.stage_id,
      new_stage_id: updated.stage_id,
      reason:
        input.classification_reason?.trim() ||
        (eventType === 'stage_changed'
          ? 'Stage updated manually'
          : eventType === 'manual_override'
            ? updated.manual_override
              ? 'Manual override enabled'
              : 'Manual override released'
            : 'Lead classified manually'),
    })

    if (
      updated.stage_id !== existing.stage_id ||
      (updated.status === 'won' && existing.status !== 'won')
    ) {
      void dispatchDealMilestoneConversion({
        admin: supabaseAdmin(),
        accountId: ctx.accountId,
        contactId: updated.contact_id,
        conversationId: updated.conversation_id,
        dealId: updated.id,
        stageId: updated.stage_id,
        dealStatus: updated.status,
        dealValue: updated.value,
        currency: updated.currency,
      }).catch(() => {})
    }

    return NextResponse.json({ deal: updated })
  } catch (error) {
    return toErrorResponse(error)
  }
}
