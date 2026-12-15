import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

export interface JourneyTimelineItem {
  id: string
  kind:
    | 'lead_created'
    | 'customer_enquiry'
    | 'classification_changed'
    | 'score_updated'
    | 'stage_changed'
    | 'rule_matched'
    | 'agent_assigned'
    | 'appointment_booked'
    | 'appointment_rescheduled'
    | 'appointment_cancelled'
    | 'appointment_updated'
    | 'followup_created'
    | 'followup_completed'
    | 'reengaged'
    | 'deal_closed'
    | 'manual_override'
  title: string
  description: string | null
  source: string
  actorName: string | null
  timestamp: string
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ dealId: string }> },
) {
  try {
    const ctx = await requireRole('viewer')
    const { dealId } = await context.params

    const { data: deal } = await ctx.supabase
      .from('deals')
      .select(
        'id, title, status, source, assigned_to, contact_id, conversation_id, created_at, closed_at',
      )
      .eq('id', dealId)
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (!deal) {
      return NextResponse.json({ error: 'Deal not found' }, { status: 404 })
    }

    const dealRow = deal as {
      id: string
      title: string
      status: string
      source: string | null
      assigned_to: string | null
      contact_id: string | null
      conversation_id: string | null
      created_at: string
      closed_at: string | null
    }

    const [histRes, fuRes, calRes, profilesRes, firstMsgRes] = await Promise.all([
      ctx.supabase
        .from('lead_classification_history')
        .select(
          'id, account_id, deal_id, actor_id, event_type, previous_temperature, new_temperature, previous_score, new_score, previous_stage_id, new_stage_id, matched_rule_name, classification_source, reason, created_at',
        )
        .eq('account_id', ctx.accountId)
        .eq('deal_id', dealId)
        .order('created_at', { ascending: false })
        .limit(100),
      ctx.supabase
        .from('lead_followups')
        .select('id, title, status, creation_source, created_by, completed_by, created_at, completed_at')
        .eq('account_id', ctx.accountId)
        .eq('deal_id', dealId)
        .order('created_at', { ascending: false })
        .limit(50),
      ctx.supabase
        .from('calendar_events')
        .select('id, title, status, created_at, updated_at, start_at')
        .eq('account_id', ctx.accountId)
        .eq('deal_id', dealId)
        .order('created_at', { ascending: false })
        .limit(50),
      ctx.supabase
        .from('profiles')
        .select('user_id, full_name, email')
        .eq('account_id', ctx.accountId)
        .limit(200),
      dealRow.conversation_id
        ? ctx.supabase
            .from('messages')
            .select('created_at')
            .eq('account_id', ctx.accountId)
            .eq('conversation_id', dealRow.conversation_id)
            .eq('direction', 'inbound')
            .order('created_at', { ascending: true })
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ])

    if (histRes.error) {
      return NextResponse.json({ error: histRes.error.message }, { status: 500 })
    }

    const profileMap = new Map<string, string>()
    for (const p of profilesRes.data ?? []) {
      const row = p as { user_id: string; full_name: string | null; email: string | null }
      profileMap.set(row.user_id, row.full_name || row.email || 'Team member')
    }

    const history = histRes.data ?? []
    const timeline: JourneyTimelineItem[] = []

    timeline.push({
      id: `deal-created-${dealRow.id}`,
      kind: 'lead_created',
      title: 'Lead created',
      description: `Source: ${dealRow.source || 'manual'}`,
      source: dealRow.source || 'manual',
      actorName: null,
      timestamp: dealRow.created_at,
    })

    if (dealRow.assigned_to) {
      timeline.push({
        id: `agent-assigned-${dealRow.id}`,
        kind: 'agent_assigned',
        title: `Assigned to ${profileMap.get(dealRow.assigned_to) ?? 'Agent'}`,
        description: null,
        source: 'crm',
        actorName: profileMap.get(dealRow.assigned_to) ?? null,
        timestamp: dealRow.created_at,
      })
    }

    const firstInbound = (firstMsgRes.data as { created_at?: string } | null)?.created_at
    if (firstInbound) {
      timeline.push({
        id: `first-enquiry-${dealRow.id}`,
        kind: 'customer_enquiry',
        title: 'First customer WhatsApp enquiry',
        description: null,
        source: 'whatsapp',
        actorName: 'Customer',
        timestamp: firstInbound,
      })
    }

    if (dealRow.closed_at && (dealRow.status === 'won' || dealRow.status === 'lost')) {
      timeline.push({
        id: `deal-closed-${dealRow.id}`,
        kind: 'deal_closed',
        title: dealRow.status === 'won' ? 'Deal marked Won' : 'Deal marked Lost',
        description: null,
        source: 'crm',
        actorName: null,
        timestamp: dealRow.closed_at,
      })
    }

    for (const h of history) {
      const row = h as {
        id: string
        actor_id: string | null
        event_type: string
        previous_temperature: string | null
        new_temperature: string | null
        previous_score: number | null
        new_score: number | null
        previous_stage_id: string | null
        new_stage_id: string | null
        matched_rule_name: string | null
        classification_source: string | null
        reason: string | null
        created_at: string
      }

      let kind: JourneyTimelineItem['kind'] = 'classification_changed'
      let title = row.event_type.replace(/_/g, ' ')
      if (row.event_type === 'reengaged') {
        kind = 'reengaged'
        title = 'Customer re-engaged'
      } else if (row.event_type === 'manual_override') {
        kind = 'manual_override'
        title = 'Manual classification override'
      } else if (row.previous_stage_id !== row.new_stage_id && row.new_stage_id) {
        kind = 'stage_changed'
        title = 'Pipeline stage changed'
      } else if (row.matched_rule_name) {
        kind = 'rule_matched'
        title = `Rule matched: ${row.matched_rule_name}`
      } else if (row.previous_score !== row.new_score && row.previous_temperature === row.new_temperature) {
        kind = 'score_updated'
        title = `Score updated (${row.previous_score ?? '—'} → ${row.new_score ?? '—'})`
      } else if (row.new_temperature) {
        title = `Classification: ${row.previous_temperature ?? 'unclassified'} → ${row.new_temperature}`
      }

      timeline.push({
        id: `hist-${row.id}`,
        kind,
        title,
        description: row.reason,
        source: row.classification_source || 'system',
        actorName: row.actor_id ? (profileMap.get(row.actor_id) ?? 'User') : 'System',
        timestamp: row.created_at,
      })
    }

    for (const fu of fuRes.data ?? []) {
      const f = fu as {
        id: string
        title: string
        status: string
        creation_source: string
        created_by: string | null
        completed_by: string | null
        created_at: string
        completed_at: string | null
      }
      timeline.push({
        id: `fu-create-${f.id}`,
        kind: 'followup_created',
        title: `Follow-up created: ${f.title}`,
        description: null,
        source: f.creation_source,
        actorName: f.created_by ? (profileMap.get(f.created_by) ?? 'User') : 'Automation',
        timestamp: f.created_at,
      })
      if (f.status === 'completed' && f.completed_at) {
        timeline.push({
          id: `fu-done-${f.id}`,
          kind: 'followup_completed',
          title: `Follow-up completed: ${f.title}`,
          description: null,
          source: 'crm',
          actorName: f.completed_by ? (profileMap.get(f.completed_by) ?? 'User') : 'User',
          timestamp: f.completed_at,
        })
      }
    }

    for (const ev of calRes.data ?? []) {
      const c = ev as {
        id: string
        title: string
        status: string
        created_at: string
        updated_at: string
        start_at: string
      }
      timeline.push({
        id: `cal-create-${c.id}`,
        kind: 'appointment_booked',
        title: `Appointment booked: ${c.title}`,
        description: `Scheduled for ${new Date(c.start_at).toLocaleString()}`,
        source: 'calendar',
        actorName: null,
        timestamp: c.created_at,
      })
      if (c.status === 'cancelled') {
        timeline.push({
          id: `cal-cancel-${c.id}`,
          kind: 'appointment_cancelled',
          title: `Appointment cancelled: ${c.title}`,
          description: null,
          source: 'calendar',
          actorName: null,
          timestamp: c.updated_at,
        })
      }
    }

    timeline.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))

    return NextResponse.json({ history, timeline })
  } catch (error) {
    return toErrorResponse(error)
  }
}
