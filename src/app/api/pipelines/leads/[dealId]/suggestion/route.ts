import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkConversationAccess } from '@/lib/auth/conversation-access'
import type { LeadAiSuggestion } from '@/types'

const suggestionDecisionSchema = z.object({
  decision: z.enum(['accept', 'reject']),
})

export async function POST(
  request: Request,
  context: { params: Promise<{ dealId: string }> },
) {
  try {
    const ctx = await requireRole('agent')
    const { dealId } = await context.params
    const raw = await request.json().catch(() => null)
    const parsed = suggestionDecisionSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid decision' }, { status: 400 })
    }

    const { data: deal } = await ctx.supabase
      .from('deals')
      .select(
        'id, pipeline_id, stage_id, conversation_id, lead_temperature, lead_score, ai_pending_suggestion',
      )
      .eq('id', dealId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (!deal) {
      return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
    }

    const d = deal as {
      id: string
      pipeline_id: string
      stage_id: string
      conversation_id: string | null
      lead_temperature: string | null
      lead_score: number | null
      ai_pending_suggestion: LeadAiSuggestion | null
    }

    if (d.conversation_id) {
      const access = await checkConversationAccess(ctx, d.conversation_id)
      if (!access.ok) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
    }

    const suggestion = d.ai_pending_suggestion
    if (!suggestion) {
      return NextResponse.json({ error: 'No pending AI suggestion' }, { status: 404 })
    }

    if (parsed.data.decision === 'reject') {
      await ctx.supabase
        .from('deals')
        .update({
          ai_pending_suggestion: null,
          ai_analysis_status: 'completed',
        })
        .eq('id', d.id)
        .eq('account_id', ctx.accountId)

      await ctx.supabase.from('lead_classification_history').insert({
        account_id: ctx.accountId,
        deal_id: d.id,
        actor_id: ctx.userId,
        event_type: 'ai_suggestion_rejected',
        previous_temperature: d.lead_temperature,
        new_temperature: d.lead_temperature,
        previous_score: d.lead_score,
        new_score: d.lead_score,
        previous_stage_id: d.stage_id,
        new_stage_id: d.stage_id,
        classification_source: 'ai',
        provider: suggestion.provider,
        model: suggestion.model,
        ai_confidence: suggestion.confidence,
        application_mode: 'rejected_suggestion',
        reason: `Rejected AI suggestion (${suggestion.temperature}, score ${suggestion.score})`,
      })

      return NextResponse.json({ ok: true, decision: 'reject' })
    }

    // Accept suggestion — validate stage belongs to same pipeline and is not won/lost
    let nextStageId = d.stage_id
    if (suggestion.stage_id) {
      const { data: stage } = await ctx.supabase
        .from('pipeline_stages')
        .select('id, is_won, is_lost')
        .eq('id', suggestion.stage_id)
        .eq('pipeline_id', d.pipeline_id)
        .maybeSingle()
      if (stage && !(stage as { is_won?: boolean; is_lost?: boolean }).is_won && !(stage as { is_lost?: boolean }).is_lost) {
        nextStageId = (stage as { id: string }).id
      }
    }

    await ctx.supabase
      .from('deals')
      .update({
        lead_temperature: suggestion.temperature,
        lead_score: suggestion.score,
        stage_id: nextStageId,
        classification_source: 'ai',
        classification_reason: suggestion.reason,
        ai_pending_suggestion: null,
        ai_analysis_status: 'completed',
      })
      .eq('id', d.id)
      .eq('account_id', ctx.accountId)

    await ctx.supabase.from('lead_classification_history').insert({
      account_id: ctx.accountId,
      deal_id: d.id,
      actor_id: ctx.userId,
      event_type: 'ai_suggestion_accepted',
      previous_temperature: d.lead_temperature,
      new_temperature: suggestion.temperature,
      previous_score: d.lead_score,
      new_score: suggestion.score,
      previous_stage_id: d.stage_id,
      new_stage_id: nextStageId,
      classification_source: 'ai',
      provider: suggestion.provider,
      model: suggestion.model,
      ai_confidence: suggestion.confidence,
      application_mode: 'accepted_suggestion',
      reason: suggestion.reason,
    })

    return NextResponse.json({ ok: true, decision: 'accept' })
  } catch (error) {
    return toErrorResponse(error)
  }
}
