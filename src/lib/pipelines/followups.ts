import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  LeadFollowup,
  LeadFollowupCreationSource,
  LeadFollowupPriority,
} from '@/types'
import { engineSendTemplate, engineSendText } from '@/lib/automations/meta-send'
import { isCustomerServiceWindowOpen } from '@/lib/calendar/notifications'
import { isValidIanaTimeZone } from '@/lib/calendar/validation'

export const LEAD_FOLLOWUP_COLUMNS =
  'id, account_id, deal_id, contact_id, conversation_id, assigned_to, created_by, title, reason, due_at, priority, status, creation_source, source_rule_id, reminder_status, completed_at, completed_by, cancelled_at, whatsapp_attempt_count, last_whatsapp_sent_at, created_at, updated_at'

export function computeFollowupIsOverdue(
  followup: Pick<LeadFollowup, 'status' | 'due_at'>,
  now: Date = new Date(),
): boolean {
  if (followup.status !== 'pending') return false
  const ms = Date.parse(followup.due_at)
  if (!Number.isFinite(ms)) return false
  return ms < now.getTime()
}

export function isWithinBusinessHours(
  now: Date,
  startHour: number,
  endHour: number,
  timeZone?: string | null,
): boolean {
  const tz = timeZone && isValidIanaTimeZone(timeZone) ? timeZone : 'UTC'
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(now)
  const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0')
  const hour = rawHour === 24 ? 0 : rawHour
  return hour >= startHour && hour < endHour
}

export interface CreateFollowupArgs {
  accountId: string
  dealId: string
  contactId?: string | null
  conversationId?: string | null
  assignedTo?: string | null
  createdBy?: string | null
  title: string
  reason?: string | null
  dueAt: string
  priority?: LeadFollowupPriority
  creationSource?: LeadFollowupCreationSource
  sourceRuleId?: string | null
  skipDuplicateCheck?: boolean
}

export async function createFollowupSafe(
  db: SupabaseClient,
  args: CreateFollowupArgs,
): Promise<{
  created: boolean
  skippedReason?: string
  followup: LeadFollowup | null
}> {
  const cleanTitle = args.title.trim()
  if (!cleanTitle) {
    return { created: false, skippedReason: 'empty_title', followup: null }
  }

  // Revalidate deal is still open before creating automatic follow-ups
  if (args.creationSource && args.creationSource !== 'manual') {
    const { data: deal } = await db
      .from('deals')
      .select('id, status')
      .eq('id', args.dealId)
      .eq('account_id', args.accountId)
      .maybeSingle()

    if (!deal || (deal as { status?: string }).status !== 'open') {
      return { created: false, skippedReason: 'deal_closed_or_missing', followup: null }
    }
  }

  // Duplicate pending follow-up prevention
  if (!args.skipDuplicateCheck) {
    const { data: pendingRows } = await db
      .from('lead_followups')
      .select(LEAD_FOLLOWUP_COLUMNS)
      .eq('account_id', args.accountId)
      .eq('deal_id', args.dealId)
      .eq('status', 'pending')
      .limit(20)

    const norm = cleanTitle.toLowerCase()
    const duplicate = (pendingRows ?? []).find((row) => {
      const r = row as LeadFollowup
      if (args.sourceRuleId && r.source_rule_id === args.sourceRuleId) return true
      return r.title.trim().toLowerCase() === norm
    })

    if (duplicate) {
      return {
        created: false,
        skippedReason: 'duplicate_pending_followup',
        followup: duplicate as LeadFollowup,
      }
    }
  }

  const { data, error } = await db
    .from('lead_followups')
    .insert({
      account_id: args.accountId,
      deal_id: args.dealId,
      contact_id: args.contactId ?? null,
      conversation_id: args.conversationId ?? null,
      assigned_to: args.assignedTo ?? null,
      created_by: args.createdBy ?? null,
      title: cleanTitle,
      reason: args.reason?.trim() || null,
      due_at: args.dueAt,
      priority: args.priority ?? 'medium',
      status: 'pending',
      creation_source: args.creationSource ?? 'manual',
      source_rule_id: args.sourceRuleId ?? null,
    })
    .select(LEAD_FOLLOWUP_COLUMNS)
    .single()

  if (error || !data) {
    throw new Error(`Failed to create follow-up: ${error?.message ?? 'unknown error'}`)
  }

  return { created: true, followup: data as LeadFollowup }
}

export async function scheduleLeadJob(
  db: SupabaseClient,
  args: {
    accountId: string
    jobType: 'create_followup' | 'send_whatsapp_followup' | 'followup_due_reminder' | 'analyze_lead_ai'
    idempotencyKey: string
    dealId?: string | null
    followupId?: string | null
    contactId?: string | null
    conversationId?: string | null
    ruleId?: string | null
    payload: Record<string, unknown>
    runAt: string
  },
): Promise<{ scheduled: boolean }> {
  const { error } = await db.from('lead_scheduled_jobs').insert({
    account_id: args.accountId,
    job_type: args.jobType,
    idempotency_key: args.idempotencyKey,
    deal_id: args.dealId ?? null,
    followup_id: args.followupId ?? null,
    contact_id: args.contactId ?? null,
    conversation_id: args.conversationId ?? null,
    rule_id: args.ruleId ?? null,
    payload: args.payload,
    run_at: args.runAt,
    status: 'pending',
  })

  if (error) {
    if ((error as { code?: string }).code === '23505') {
      return { scheduled: false }
    }
    throw new Error(`Failed to schedule job: ${error.message}`)
  }

  return { scheduled: true }
}

export interface ScheduledJobRow {
  id: string
  account_id: string
  job_type: 'create_followup' | 'send_whatsapp_followup' | 'followup_due_reminder' | 'analyze_lead_ai'
  idempotency_key: string
  deal_id: string | null
  followup_id: string | null
  contact_id: string | null
  conversation_id: string | null
  rule_id: string | null
  payload: Record<string, unknown>
  run_at: string
  status: string
  attempt_count: number
  max_attempts: number
  created_at: string
}

async function finishJob(
  db: SupabaseClient,
  jobId: string,
  status: 'completed' | 'skipped' | 'failed',
  lastError?: string | null,
) {
  await db
    .from('lead_scheduled_jobs')
    .update({
      status,
      locked_until: null,
      last_error: lastError ?? null,
      completed_at: status === 'completed' ? new Date().toISOString() : null,
    })
    .eq('id', jobId)
}

export async function executeScheduledLeadJob(
  db: SupabaseClient,
  job: ScheduledJobRow,
  now: Date = new Date(),
): Promise<{ outcome: 'completed' | 'skipped' | 'rescheduled' | 'failed'; reason?: string }> {
  try {
    if (job.job_type === 'create_followup') {
      if (!job.deal_id) {
        await finishJob(db, job.id, 'skipped', 'missing_deal_id')
        return { outcome: 'skipped', reason: 'missing_deal_id' }
      }

      const payload = job.payload ?? {}
      const dueMinutes = Math.max(1, Number(payload.due_minutes ?? 1440))
      const dueAt = new Date(now.getTime() + dueMinutes * 60_000).toISOString()

      const res = await createFollowupSafe(db, {
        accountId: job.account_id,
        dealId: job.deal_id,
        contactId: job.contact_id,
        conversationId: job.conversation_id,
        assignedTo: typeof payload.assigned_to === 'string' ? payload.assigned_to : null,
        title: String(payload.title || 'Scheduled follow-up'),
        reason: typeof payload.reason === 'string' ? payload.reason : null,
        dueAt,
        priority: (payload.priority as LeadFollowupPriority) ?? 'medium',
        creationSource: (payload.creation_source as LeadFollowupCreationSource) ?? 'rule',
        sourceRuleId: job.rule_id,
      })

      await finishJob(db, job.id, res.created ? 'completed' : 'skipped', res.skippedReason ?? null)
      return { outcome: res.created ? 'completed' : 'skipped', reason: res.skippedReason }
    }

    if (job.job_type === 'send_whatsapp_followup') {
      const { data: settings } = await db
        .from('lead_intelligence_settings')
        .select(
          'is_enabled, timezone, auto_whatsapp_followups_enabled, whatsapp_followup_max_attempts, whatsapp_followup_min_interval_hours, whatsapp_followup_business_hours_only, whatsapp_followup_business_start_hour, whatsapp_followup_business_end_hour, whatsapp_followup_stop_on_reply, whatsapp_followup_stop_on_conversion',
        )
        .eq('account_id', job.account_id)
        .maybeSingle()

      const cfg = settings as Record<string, unknown> | null
      if (!cfg?.is_enabled || !cfg?.auto_whatsapp_followups_enabled) {
        await finishJob(db, job.id, 'skipped', 'auto_whatsapp_followups_disabled')
        return { outcome: 'skipped', reason: 'auto_whatsapp_followups_disabled' }
      }

      if (!job.deal_id || !job.conversation_id || !job.contact_id) {
        await finishJob(db, job.id, 'skipped', 'missing_target_entities')
        return { outcome: 'skipped', reason: 'missing_target_entities' }
      }

      const [dealRes, contactRes, followupRes] = await Promise.all([
        db
          .from('deals')
          .select('id, status, last_customer_activity_at')
          .eq('id', job.deal_id)
          .eq('account_id', job.account_id)
          .maybeSingle(),
        db
          .from('contacts')
          .select('id, opted_out')
          .eq('id', job.contact_id)
          .eq('account_id', job.account_id)
          .maybeSingle(),
        job.followup_id
          ? db
              .from('lead_followups')
              .select('id, status, whatsapp_attempt_count, last_whatsapp_sent_at')
              .eq('id', job.followup_id)
              .eq('account_id', job.account_id)
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ])

      const deal = dealRes.data as { id: string; status: string; last_customer_activity_at: string | null } | null
      if (!deal || (cfg.whatsapp_followup_stop_on_conversion !== false && deal.status !== 'open')) {
        await finishJob(db, job.id, 'skipped', 'deal_closed_or_missing')
        return { outcome: 'skipped', reason: 'deal_closed_or_missing' }
      }

      const contact = contactRes.data as { id: string; opted_out?: boolean | null } | null
      if (!contact || contact.opted_out === true) {
        await finishJob(db, job.id, 'skipped', 'contact_opted_out')
        return { outcome: 'skipped', reason: 'contact_opted_out' }
      }

      if (job.followup_id) {
        const fu = followupRes.data as {
          id: string
          status: string
          whatsapp_attempt_count: number
          last_whatsapp_sent_at: string | null
        } | null
        if (!fu || fu.status !== 'pending') {
          await finishJob(db, job.id, 'skipped', 'followup_not_pending')
          return { outcome: 'skipped', reason: 'followup_not_pending' }
        }
        const maxAttempts = Number(cfg.whatsapp_followup_max_attempts ?? 2)
        if ((fu.whatsapp_attempt_count ?? 0) >= maxAttempts) {
          await finishJob(db, job.id, 'skipped', 'max_attempts_reached')
          return { outcome: 'skipped', reason: 'max_attempts_reached' }
        }
        if (fu.last_whatsapp_sent_at) {
          const minHours = Number(cfg.whatsapp_followup_min_interval_hours ?? 24)
          const nextAllowed = Date.parse(fu.last_whatsapp_sent_at) + minHours * 3600_000
          if (Number.isFinite(nextAllowed) && now.getTime() < nextAllowed) {
            await db
              .from('lead_scheduled_jobs')
              .update({
                status: 'pending',
                locked_until: null,
                run_at: new Date(nextAllowed).toISOString(),
              })
              .eq('id', job.id)
            return { outcome: 'rescheduled', reason: 'min_interval_not_elapsed' }
          }
        }
      }

      if (
        cfg.whatsapp_followup_stop_on_reply !== false &&
        deal.last_customer_activity_at &&
        Date.parse(deal.last_customer_activity_at) > Date.parse(job.created_at)
      ) {
        await finishJob(db, job.id, 'skipped', 'customer_replied')
        return { outcome: 'skipped', reason: 'customer_replied' }
      }

      if (cfg.whatsapp_followup_business_hours_only !== false) {
        const startH = Number(cfg.whatsapp_followup_business_start_hour ?? 9)
        const endH = Number(cfg.whatsapp_followup_business_end_hour ?? 19)
        const tz = typeof cfg.timezone === 'string' ? cfg.timezone : 'UTC'
        if (!isWithinBusinessHours(now, startH, endH, tz)) {
          const retryAt = new Date(now.getTime() + 60 * 60_000).toISOString()
          await db
            .from('lead_scheduled_jobs')
            .update({ status: 'pending', locked_until: null, run_at: retryAt })
            .eq('id', job.id)
          return { outcome: 'rescheduled', reason: 'outside_business_hours' }
        }
      }

      const payload = job.payload ?? {}
      const templateName = typeof payload.template_name === 'string' ? payload.template_name.trim() : ''
      const templateLang = typeof payload.template_language === 'string' ? payload.template_language.trim() : 'en'
      const messageText = typeof payload.message_text === 'string' ? payload.message_text.trim() : ''
      const windowOpen = isCustomerServiceWindowOpen(deal.last_customer_activity_at, now)

      // Resolve an actor userId for outbound messages insert audit
      const { data: adminProfile } = await db
        .from('profiles')
        .select('user_id')
        .eq('account_id', job.account_id)
        .in('account_role', ['owner', 'admin'])
        .limit(1)
        .maybeSingle()

      const actorUserId = (adminProfile as { user_id?: string } | null)?.user_id
      if (!actorUserId) {
        await finishJob(db, job.id, 'skipped', 'no_account_admin_for_audit')
        return { outcome: 'skipped', reason: 'no_account_admin_for_audit' }
      }

      let sendResult: { whatsapp_message_id: string; skipped?: boolean } | null = null
      if (templateName) {
        sendResult = await engineSendTemplate({
          accountId: job.account_id,
          userId: actorUserId,
          conversationId: job.conversation_id,
          contactId: job.contact_id,
          templateName,
          language: templateLang || 'en',
        })
      } else if (messageText && windowOpen) {
        sendResult = await engineSendText({
          accountId: job.account_id,
          userId: actorUserId,
          conversationId: job.conversation_id,
          contactId: job.contact_id,
          text: messageText,
        })
      } else {
        await finishJob(db, job.id, 'skipped', 'window_closed_no_template')
        return { outcome: 'skipped', reason: 'window_closed_no_template' }
      }

      if (sendResult.skipped || !sendResult.whatsapp_message_id) {
        await finishJob(db, job.id, 'skipped', 'whatsapp_send_not_configured')
        return { outcome: 'skipped', reason: 'whatsapp_send_not_configured' }
      }

      if (job.followup_id) {
        const currentCount = Number(
          (followupRes.data as { whatsapp_attempt_count?: number } | null)?.whatsapp_attempt_count ?? 0,
        )
        await db
          .from('lead_followups')
          .update({
            whatsapp_attempt_count: currentCount + 1,
            last_whatsapp_sent_at: now.toISOString(),
            reminder_status: 'sent',
          })
          .eq('id', job.followup_id)
          .eq('account_id', job.account_id)
      }

      await db.from('lead_classification_history').insert({
        account_id: job.account_id,
        deal_id: job.deal_id,
        event_type: 'whatsapp_followup_sent',
        classification_source: 'event',
        reason: templateName
          ? `Automated WhatsApp follow-up template "${templateName}" sent`
          : 'Automated WhatsApp follow-up message sent',
      })

      await finishJob(db, job.id, 'completed', null)
      return { outcome: 'completed' }
    }

    if (job.job_type === 'analyze_lead_ai') {
      if (!job.deal_id) {
        await finishJob(db, job.id, 'skipped', 'missing_deal_id')
        return { outcome: 'skipped', reason: 'missing_deal_id' }
      }
      const { runAiLeadClassificationForDeal } = await import('./ai-classifier')
      const res = await runAiLeadClassificationForDeal(db, {
        accountId: job.account_id,
        dealId: job.deal_id,
        mode: 'auto',
        now,
      })
      const jobStatus =
        res.status === 'failed'
          ? 'failed'
          : res.status === 'skipped'
            ? 'skipped'
            : 'completed'
      await finishJob(db, job.id, jobStatus, res.reason ?? null)
      return { outcome: jobStatus, reason: res.reason }
    }

    await finishJob(db, job.id, 'skipped', 'unsupported_job_type')
    return { outcome: 'skipped', reason: 'unsupported_job_type' }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const terminal = job.attempt_count >= job.max_attempts
    await db
      .from('lead_scheduled_jobs')
      .update({
        status: terminal ? 'failed' : 'pending',
        locked_until: null,
        last_error: msg,
        run_at: terminal ? job.run_at : new Date(now.getTime() + 5 * 60_000).toISOString(),
      })
      .eq('id', job.id)
    return { outcome: 'failed', reason: msg }
  }
}
