import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { checkConversationAccess } from '@/lib/auth/conversation-access'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { LEAD_FOLLOWUP_COLUMNS, computeFollowupIsOverdue } from '@/lib/pipelines/followups'
import type { LeadFollowup } from '@/types'

const patchFollowupSchema = z.object({
  action: z.enum(['complete', 'cancel', 'reopen']).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  reason: z.string().trim().max(500).nullable().optional(),
  due_at: z.string().datetime({ offset: true }).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  assigned_to: z.string().uuid().nullable().optional(),
})

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole('agent')
    const { id } = await context.params
    const raw = await request.json().catch(() => null)
    const parsed = patchFollowupSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid follow-up update' },
        { status: 400 },
      )
    }

    const { data: existing, error: findErr } = await ctx.supabase
      .from('lead_followups')
      .select(LEAD_FOLLOWUP_COLUMNS)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (findErr || !existing) {
      return NextResponse.json({ error: 'Follow-up not found' }, { status: 404 })
    }

    const row = existing as LeadFollowup
    if (!hasMinRole(ctx.role, 'admin')) {
      if (row.conversation_id) {
        const access = await checkConversationAccess(ctx, row.conversation_id)
        if (!access.ok) {
          return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }
      } else if (row.assigned_to && row.assigned_to !== ctx.userId) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }

      if (
        parsed.data.assigned_to !== undefined &&
        parsed.data.assigned_to !== row.assigned_to &&
        parsed.data.assigned_to !== ctx.userId
      ) {
        return NextResponse.json(
          { error: 'Only admins can reassign follow-ups to other teammates' },
          { status: 403 },
        )
      }
    }

    const input = parsed.data
    const patch: Record<string, unknown> = {}
    const nowIso = new Date().toISOString()

    if (input.action === 'complete') {
      patch.status = 'completed'
      patch.completed_at = nowIso
      patch.completed_by = ctx.userId
    } else if (input.action === 'cancel') {
      patch.status = 'cancelled'
      patch.cancelled_at = nowIso
    } else if (input.action === 'reopen') {
      patch.status = 'pending'
      patch.completed_at = null
      patch.completed_by = null
      patch.cancelled_at = null
    }

    if (input.title !== undefined) patch.title = input.title
    if (input.reason !== undefined) patch.reason = input.reason
    if (input.due_at !== undefined) patch.due_at = input.due_at
    if (input.priority !== undefined) patch.priority = input.priority
    if (input.assigned_to !== undefined) patch.assigned_to = input.assigned_to

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ followup: { ...row, is_overdue: computeFollowupIsOverdue(row) } })
    }

    const { data: updated, error: updErr } = await ctx.supabase
      .from('lead_followups')
      .update(patch)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select(LEAD_FOLLOWUP_COLUMNS)
      .single()

    if (updErr || !updated) {
      return NextResponse.json({ error: updErr?.message ?? 'Update failed' }, { status: 500 })
    }

    if (input.action === 'complete' || input.action === 'cancel') {
      await supabaseAdmin()
        .from('lead_scheduled_jobs')
        .update({ status: 'cancelled' })
        .eq('account_id', ctx.accountId)
        .eq('followup_id', id)
        .eq('status', 'pending')
    }

    const updatedRow = updated as LeadFollowup
    return NextResponse.json({
      followup: {
        ...updatedRow,
        is_overdue: computeFollowupIsOverdue(updatedRow),
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole('admin')
    const { id } = await context.params

    const { error } = await ctx.supabase
      .from('lead_followups')
      .delete()
      .eq('id', id)
      .eq('account_id', ctx.accountId)

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ ok: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}
