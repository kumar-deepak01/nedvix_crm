import type { SupabaseClient } from '@supabase/supabase-js'
import type { Deal, LeadTemperature, PipelineStage } from '@/types'
import { resolveLeadNotificationRecipients, sendLeadNotification } from './notifications'

export interface DealAgingInfo {
  daysSinceCreated: number
  daysSinceCustomerActivity: number | null
  hoursInStage: number
  slaBreached: boolean
  isStale: boolean
}

export function computeDealAging(
  deal: Pick<Deal, 'created_at' | 'last_customer_activity_at' | 'stage_entered_at' | 'status'>,
  stage?: Pick<PipelineStage, 'sla_hours' | 'is_won' | 'is_lost'> | null,
  now: Date = new Date(),
): DealAgingInfo {
  const nowMs = now.getTime()
  const createdMs = Date.parse(deal.created_at)
  const daysSinceCreated = Number.isFinite(createdMs)
    ? Math.max(0, Math.floor((nowMs - createdMs) / 86_400_000))
    : 0

  const activityMs = deal.last_customer_activity_at
    ? Date.parse(deal.last_customer_activity_at)
    : Number.NaN
  const daysSinceCustomerActivity = Number.isFinite(activityMs)
    ? Math.max(0, Math.floor((nowMs - activityMs) / 86_400_000))
    : null

  const stageMs = Date.parse(deal.stage_entered_at ?? deal.created_at)
  const hoursInStage = Number.isFinite(stageMs)
    ? Math.max(0, Math.floor((nowMs - stageMs) / 3_600_000))
    : 0

  const isClosed = deal.status === 'won' || deal.status === 'lost' || stage?.is_won || stage?.is_lost
  const slaBreached = Boolean(
    !isClosed && stage?.sla_hours && stage.sla_hours > 0 && hoursInStage > stage.sla_hours,
  )

  const effectiveInactiveDays = daysSinceCustomerActivity ?? daysSinceCreated
  const isStale = !isClosed && effectiveInactiveDays >= 3

  return {
    daysSinceCreated,
    daysSinceCustomerActivity,
    hoursInStage,
    slaBreached,
    isStale,
  }
}

export async function runLeadDecaySweep(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<{ accountsChecked: number; decayedCount: number }> {
  const { data: settingsRows } = await db
    .from('lead_intelligence_settings')
    .select(
      'account_id, is_enabled, decay_enabled, hot_to_warm_days, warm_to_cold_days, decay_skip_if_upcoming_appointment, decay_skip_if_pending_followup, respect_manual_override',
    )
    .eq('is_enabled', true)
    .eq('decay_enabled', true)

  const configs = (settingsRows ?? []) as Array<{
    account_id: string
    hot_to_warm_days: number
    warm_to_cold_days: number
    decay_skip_if_upcoming_appointment: boolean
    decay_skip_if_pending_followup: boolean
    respect_manual_override: boolean
  }>

  let decayedCount = 0
  const nowIso = now.toISOString()

  for (const cfg of configs) {
    const { data: deals } = await db
      .from('deals')
      .select(
        'id, account_id, contact_id, lead_temperature, lead_score, stage_id, manual_override, last_customer_activity_at, created_at',
      )
      .eq('account_id', cfg.account_id)
      .eq('status', 'open')
      .in('lead_temperature', ['hot', 'warm'])
      .limit(500)

    if (!deals || deals.length === 0) continue

    const dealIds = deals.map((d) => (d as { id: string }).id)
    const [upcomingEventsRes, pendingFollowupsRes] = await Promise.all([
      cfg.decay_skip_if_upcoming_appointment
        ? db
            .from('calendar_events')
            .select('deal_id, contact_id')
            .eq('account_id', cfg.account_id)
            .in('status', ['scheduled', 'confirmed'])
            .gt('start_at', nowIso)
        : Promise.resolve({ data: [] }),
      cfg.decay_skip_if_pending_followup
        ? db
            .from('lead_followups')
            .select('deal_id')
            .eq('account_id', cfg.account_id)
            .eq('status', 'pending')
            .in('deal_id', dealIds)
            .gte('due_at', nowIso)
        : Promise.resolve({ data: [] }),
    ])

    const dealsWithAppointment = new Set<string>()
    const contactsWithAppointment = new Set<string>()
    for (const ev of upcomingEventsRes.data ?? []) {
      const r = ev as { deal_id?: string | null; contact_id?: string | null }
      if (r.deal_id) dealsWithAppointment.add(r.deal_id)
      if (r.contact_id) contactsWithAppointment.add(r.contact_id)
    }

    const dealsWithFollowup = new Set<string>(
      (pendingFollowupsRes.data ?? []).map((f) => (f as { deal_id: string }).deal_id),
    )

    for (const raw of deals) {
      const d = raw as {
        id: string
        account_id: string
        contact_id: string | null
        lead_temperature: LeadTemperature
        lead_score: number | null
        stage_id: string
        manual_override: boolean
        last_customer_activity_at: string | null
        created_at: string
      }

      if (cfg.respect_manual_override && d.manual_override) continue
      if (
        cfg.decay_skip_if_upcoming_appointment &&
        (dealsWithAppointment.has(d.id) || (d.contact_id && contactsWithAppointment.has(d.contact_id)))
      ) {
        continue
      }
      if (cfg.decay_skip_if_pending_followup && dealsWithFollowup.has(d.id)) {
        continue
      }

      // Only customer activity counts — never outgoing agent or AI replies
      const activityIso = d.last_customer_activity_at ?? d.created_at
      const activityMs = Date.parse(activityIso)
      if (!Number.isFinite(activityMs)) continue
      const inactiveDays = (now.getTime() - activityMs) / 86_400_000

      let nextTemp: LeadTemperature | null = null
      let reason = ''

      if (d.lead_temperature === 'hot' && inactiveDays >= cfg.hot_to_warm_days) {
        nextTemp = 'warm'
        reason = `Inactivity decay: Hot → Warm after ${Math.floor(inactiveDays)}d without customer reply`
      } else if (d.lead_temperature === 'warm' && inactiveDays >= cfg.warm_to_cold_days) {
        nextTemp = 'cold'
        reason = `Inactivity decay: Warm → Cold after ${Math.floor(inactiveDays)}d without customer reply`
      }

      if (!nextTemp) continue

      const { error: updErr } = await db
        .from('deals')
        .update({
          lead_temperature: nextTemp,
          classification_reason: reason,
          classification_source: 'event',
          last_decay_at: nowIso,
        })
        .eq('id', d.id)
        .eq('account_id', d.account_id)
        .eq('lead_temperature', d.lead_temperature)

      if (!updErr) {
        decayedCount += 1
        await db.from('lead_classification_history').insert({
          account_id: d.account_id,
          deal_id: d.id,
          event_type: 'temperature_decay',
          previous_temperature: d.lead_temperature,
          new_temperature: nextTemp,
          previous_score: d.lead_score,
          new_score: d.lead_score,
          previous_stage_id: d.stage_id,
          new_stage_id: d.stage_id,
          classification_source: 'event',
          reason,
        })
      }
    }
  }

  return { accountsChecked: configs.length, decayedCount }
}

export async function runFollowupReminderSweep(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<{ dueNotified: number; overdueNotified: number }> {
  const { data: settingsRows } = await db
    .from('lead_intelligence_settings')
    .select(
      'account_id, is_enabled, internal_notifications_enabled, notify_on_followup_due, notify_on_followup_overdue',
    )
    .eq('is_enabled', true)
    .eq('internal_notifications_enabled', true)

  let dueNotified = 0
  let overdueNotified = 0
  const soonIso = new Date(now.getTime() + 15 * 60_000).toISOString()
  const nowIso = now.toISOString()

  for (const raw of settingsRows ?? []) {
    const cfg = raw as {
      account_id: string
      notify_on_followup_due: boolean
      notify_on_followup_overdue: boolean
    }
    if (!cfg.notify_on_followup_due && !cfg.notify_on_followup_overdue) continue

    const { data: followups } = await db
      .from('lead_followups')
      .select('id, account_id, deal_id, contact_id, conversation_id, assigned_to, title, due_at')
      .eq('account_id', cfg.account_id)
      .eq('status', 'pending')
      .lte('due_at', soonIso)
      .limit(200)

    for (const fRaw of followups ?? []) {
      const f = fRaw as {
        id: string
        account_id: string
        deal_id: string
        contact_id: string | null
        conversation_id: string | null
        assigned_to: string | null
        title: string
        due_at: string
      }

      const isOverdue = f.due_at < nowIso
      if (isOverdue && !cfg.notify_on_followup_overdue) continue
      if (!isOverdue && !cfg.notify_on_followup_due) continue

      const type = isOverdue ? 'lead_followup_overdue' : 'lead_followup_due'
      const dedupeKey = `${type}:${f.id}`
      const recipients = await resolveLeadNotificationRecipients(db, cfg.account_id, f.assigned_to, {
        notifyAssignedAgent: true,
        notifyAdmins: !f.assigned_to,
      })

      const res = await sendLeadNotification(db, {
        accountId: cfg.account_id,
        recipientUserIds: recipients,
        type,
        title: isOverdue ? `Overdue follow-up: ${f.title}` : `Follow-up due: ${f.title}`,
        body: isOverdue
          ? 'This lead follow-up is past its scheduled due time.'
          : 'This lead follow-up is due now.',
        conversationId: f.conversation_id,
        contactId: f.contact_id,
        dedupeKey,
      })

      if (res.sentCount > 0) {
        if (isOverdue) overdueNotified += 1
        else dueNotified += 1
      }
    }
  }

  return { dueNotified, overdueNotified }
}
