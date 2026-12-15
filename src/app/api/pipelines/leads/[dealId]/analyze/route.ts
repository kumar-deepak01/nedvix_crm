import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkConversationAccess } from '@/lib/auth/conversation-access'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { runAiLeadClassificationForDeal } from '@/lib/pipelines/ai-classifier'

export async function POST(
  _request: Request,
  context: { params: Promise<{ dealId: string }> },
) {
  try {
    const ctx = await requireRole('agent')
    const { dealId } = await context.params

    const { data: deal } = await ctx.supabase
      .from('deals')
      .select('id, conversation_id')
      .eq('id', dealId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (!deal) {
      return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
    }

    const convId = (deal as { conversation_id: string | null }).conversation_id
    if (convId) {
      const access = await checkConversationAccess(ctx, convId)
      if (!access.ok) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
    }

    const result = await runAiLeadClassificationForDeal(supabaseAdmin(), {
      accountId: ctx.accountId,
      dealId,
      mode: 'manual',
      actorUserId: ctx.userId,
    })

    const { data: updatedDeal } = await ctx.supabase
      .from('deals')
      .select(
        'id, user_id, account_id, pipeline_id, stage_id, contact_id, conversation_id, assigned_to, title, value, currency, notes, expected_close_date, status, closed_at, lead_temperature, lead_score, classification_reason, classification_source, matched_rule_name, manual_override, source, last_customer_activity_at, stage_entered_at, last_decay_at, auto_created, ai_analysis_status, ai_last_analyzed_at, ai_intent_summary, ai_suggested_action, ai_evidence, ai_objections, ai_confidence, ai_human_attention_required, ai_pending_suggestion, created_at, updated_at, contact:contacts(id, name, phone, email), assignee:profiles!deals_assigned_to_fkey(user_id, full_name, email, account_role)',
      )
      .eq('id', dealId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    return NextResponse.json({ ...result, deal: updatedDeal ?? null })
  } catch (error) {
    return toErrorResponse(error)
  }
}
