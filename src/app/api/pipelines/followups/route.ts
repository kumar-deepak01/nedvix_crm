import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { checkConversationAccess } from '@/lib/auth/conversation-access'
import { getDayBoundsInTimeZone, isValidIanaTimeZone } from '@/lib/calendar/validation'
import {
  LEAD_FOLLOWUP_COLUMNS,
  computeFollowupIsOverdue,
  createFollowupSafe,
} from '@/lib/pipelines/followups'
import type { LeadFollowup } from '@/types'

const createFollowupSchema = z.object({
  deal_id: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  reason: z.string().trim().max(500).nullable().optional(),
  due_at: z.string().datetime({ offset: true }),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
  assigned_to: z.string().uuid().nullable().optional(),
  allow_duplicate: z.boolean().optional(),
})

export async function GET(request: Request) {
  try {
    const ctx = await requireRole('viewer')
    const url = new URL(request.url)
    const bucket = url.searchParams.get('bucket') || 'all'
    const statusFilter = url.searchParams.get('status') || 'all'
    const assignedTo = url.searchParams.get('assignedTo') || 'all'
    const dealId = url.searchParams.get('dealId')
    const priority = url.searchParams.get('priority') || 'all'
    const search = (url.searchParams.get('search') || '').trim().toLowerCase()
    const rawTz = url.searchParams.get('tz') || 'UTC'
    const timeZone = isValidIanaTimeZone(rawTz) ? rawTz : 'UTC'

    let query = ctx.supabase
      .from('lead_followups')
      .select(
        `${LEAD_FOLLOWUP_COLUMNS}, deal:deals(id, title, lead_temperature, lead_score, status, stage_id, pipeline_id), contact:contacts(id, name, phone)`,
      )
      .eq('account_id', ctx.accountId)
      .order('due_at', { ascending: true })
      .limit(500)

    if (dealId) {
      query = query.eq('deal_id', dealId)
    }

    const { data, error } = await query
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    const rawRows = (data ?? []) as unknown as LeadFollowup[]

    // Enrich assignees from profiles without relying on direct FK join to profiles
    const assigneeIds = Array.from(
      new Set(rawRows.map((r) => r.assigned_to).filter((v): v is string => Boolean(v))),
    )
    const profileMap = new Map<string, { user_id: string; full_name: string | null; email: string | null }>()
    if (assigneeIds.length > 0) {
      const { data: profiles } = await ctx.supabase
        .from('profiles')
        .select('user_id, full_name, email')
        .eq('account_id', ctx.accountId)
        .in('user_id', assigneeIds)
      for (const p of profiles ?? []) {
        const row = p as { user_id: string; full_name: string | null; email: string | null }
        profileMap.set(row.user_id, row)
      }
    }

    const now = new Date()
    const nowMs = now.getTime()
    const todayBounds = getDayBoundsInTimeZone(now, timeZone)
    const todayStartMs = Date.parse(todayBounds.startOfDayIso)
    const todayEndMs = Date.parse(todayBounds.endOfDayIso)

    const enriched: LeadFollowup[] = rawRows.map((r) => ({
      ...r,
      is_overdue: computeFollowupIsOverdue(r, now),
      assignee: r.assigned_to ? (profileMap.get(r.assigned_to) ?? null) : null,
    }))

    // Base filter before bucket so summary cards stay meaningful
    const base = enriched.filter((f) => {
      if (assignedTo === 'unassigned' && f.assigned_to) return false
      if (assignedTo !== 'all' && assignedTo !== 'unassigned' && f.assigned_to !== assignedTo) {
        return false
      }
      if (priority !== 'all' && f.priority !== priority) return false
      if (statusFilter !== 'all' && f.status !== statusFilter) return false
      if (search) {
        const hay = [f.title, f.reason, f.deal?.title, f.contact?.name, f.contact?.phone]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(search)) return false
      }
      return true
    })

    const summary = {
      dueToday: base.filter((f) => {
        if (f.status !== 'pending') return false
        const ms = Date.parse(f.due_at)
        return Number.isFinite(ms) && ms >= todayStartMs && ms <= todayEndMs
      }).length,
      upcoming: base.filter((f) => {
        if (f.status !== 'pending') return false
        const ms = Date.parse(f.due_at)
        return Number.isFinite(ms) && ms > todayEndMs
      }).length,
      overdue: base.filter((f) => f.is_overdue).length,
      completed: base.filter((f) => f.status === 'completed').length,
      total: base.length,
    }

    const filtered = base.filter((f) => {
      if (bucket === 'due_today') {
        if (f.status !== 'pending') return false
        const ms = Date.parse(f.due_at)
        return Number.isFinite(ms) && ms >= todayStartMs && ms <= todayEndMs
      }
      if (bucket === 'upcoming') {
        if (f.status !== 'pending') return false
        const ms = Date.parse(f.due_at)
        return Number.isFinite(ms) && ms > todayEndMs
      }
      if (bucket === 'overdue') {
        return Boolean(f.is_overdue && Date.parse(f.due_at) < nowMs)
      }
      if (bucket === 'completed') {
        return f.status === 'completed'
      }
      return true
    })

    return NextResponse.json({ followups: filtered, summary })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('agent')
    const raw = await request.json().catch(() => null)
    const parsed = createFollowupSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid follow-up payload' },
        { status: 400 },
      )
    }

    const input = parsed.data
    const { data: deal, error: dealErr } = await ctx.supabase
      .from('deals')
      .select('id, account_id, contact_id, conversation_id, assigned_to')
      .eq('id', input.deal_id)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (dealErr || !deal) {
      return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
    }

    const dealRow = deal as {
      id: string
      contact_id: string | null
      conversation_id: string | null
      assigned_to: string | null
    }

    if (dealRow.conversation_id) {
      const access = await checkConversationAccess(ctx, dealRow.conversation_id)
      if (!access.ok) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
    }

    const targetAssignee =
      input.assigned_to !== undefined ? input.assigned_to : dealRow.assigned_to ?? ctx.userId
    if (
      targetAssignee &&
      targetAssignee !== ctx.userId &&
      !hasMinRole(ctx.role, 'admin')
    ) {
      return NextResponse.json(
        { error: 'Only admins can assign follow-ups to other teammates' },
        { status: 403 },
      )
    }

    const res = await createFollowupSafe(ctx.supabase, {
      accountId: ctx.accountId,
      dealId: dealRow.id,
      contactId: dealRow.contact_id,
      conversationId: dealRow.conversation_id,
      assignedTo: targetAssignee,
      createdBy: ctx.userId,
      title: input.title,
      reason: input.reason ?? null,
      dueAt: input.due_at,
      priority: input.priority,
      creationSource: 'manual',
      skipDuplicateCheck: Boolean(input.allow_duplicate),
    })

    if (!res.created) {
      return NextResponse.json(
        {
          followup: res.followup,
          duplicate: res.skippedReason === 'duplicate_pending_followup',
          skippedReason: res.skippedReason,
        },
        { status: 200 },
      )
    }

    return NextResponse.json({ followup: res.followup }, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
