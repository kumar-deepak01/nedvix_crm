import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  LeadFollowupPriority,
  LeadIntelligenceRule,
  LeadRuleTriggerEvent,
  LeadTemperature,
  PipelineStage,
} from '@/types'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { evaluateClassificationRules } from './rules-engine'
import { createFollowupSafe, scheduleLeadJob } from './followups'
import { resolveLeadNotificationRecipients, sendLeadNotification } from './notifications'

export interface LeadLifecycleEventArgs {
  accountId: string
  triggerEvent: LeadRuleTriggerEvent
  idempotencyKey: string
  dealId?: string | null
  contactId?: string | null
  conversationId?: string | null
  flowId?: string | null
  nodeKey?: string | null
  replyId?: string | null
  messageText?: string | null
  reason?: string | null
  eventTitle?: string | null
  occurredAt?: string | null
  now?: Date
}

export interface LeadLifecycleEventResult {
  processed: boolean
  skippedReason?: string
  dealId?: string
  matchedRulesCount: number
  createdFollowups: number
  scheduledJobs: number
}

export async function processLeadLifecycleEvent(
  args: LeadLifecycleEventArgs,
  dbClient?: SupabaseClient,
): Promise<LeadLifecycleEventResult> {
  const db = dbClient ?? supabaseAdmin()
  const now = args.now ?? new Date()
  const nowIso = now.toISOString()

  const { data: settings } = await db
    .from('lead_intelligence_settings')
    .select(
      'account_id, is_enabled, auto_move_stages, auto_scoring_enabled, respect_manual_override, auto_followups_enabled, default_followup_due_minutes, auto_whatsapp_followups_enabled, internal_notifications_enabled, notify_on_hot_lead, notify_on_no_show, notify_on_reengagement',
    )
    .eq('account_id', args.accountId)
    .maybeSingle()

  if (!settings || !(settings as { is_enabled?: boolean }).is_enabled) {
    return {
      processed: false,
      skippedReason: 'lead_intelligence_disabled',
      matchedRulesCount: 0,
      createdFollowups: 0,
      scheduledJobs: 0,
    }
  }

  const cfg = settings as {
    is_enabled: boolean
    auto_move_stages: boolean
    auto_scoring_enabled: boolean
    respect_manual_override: boolean
    auto_followups_enabled: boolean
    default_followup_due_minutes: number
    auto_whatsapp_followups_enabled: boolean
    internal_notifications_enabled: boolean
    notify_on_hot_lead: boolean
    notify_on_no_show: boolean
    notify_on_reengagement: boolean
  }

  // Idempotent event log
  const { data: existingEvent } = await db
    .from('lead_intelligence_events')
    .select('id, status')
    .eq('account_id', args.accountId)
    .eq('idempotency_key', args.idempotencyKey)
    .maybeSingle()

  if (existingEvent && (existingEvent as { status: string }).status === 'processed') {
    return {
      processed: false,
      skippedReason: 'duplicate_event',
      matchedRulesCount: 0,
      createdFollowups: 0,
      scheduledJobs: 0,
    }
  }

  let eventId = (existingEvent as { id?: string } | null)?.id ?? null
  if (!eventId) {
    const { data: insertedEvent, error: insErr } = await db
      .from('lead_intelligence_events')
      .insert({
        account_id: args.accountId,
        idempotency_key: args.idempotencyKey,
        event_type: args.triggerEvent,
        contact_id: args.contactId ?? null,
        conversation_id: args.conversationId ?? null,
        deal_id: args.dealId ?? null,
        payload: {
          flow_id: args.flowId ?? null,
          node_key: args.nodeKey ?? null,
          reply_id: args.replyId ?? null,
          event_title: args.eventTitle ?? null,
        },
        status: 'pending',
        attempt_count: 1,
      })
      .select('id')
      .single()

    if (insErr) {
      if ((insErr as { code?: string }).code === '23505') {
        return {
          processed: false,
          skippedReason: 'duplicate_event',
          matchedRulesCount: 0,
          createdFollowups: 0,
          scheduledJobs: 0,
        }
      }
      throw new Error(`Failed to record lifecycle event: ${insErr.message}`)
    }
    eventId = (insertedEvent as { id: string }).id
  }

  try {
    // Resolve deal
    type DealRow = {
      id: string
      pipeline_id: string
      stage_id: string
      contact_id: string | null
      conversation_id: string | null
      assigned_to: string | null
      title: string
      status: string
      lead_temperature: LeadTemperature
      lead_score: number | null
      manual_override: boolean
    }
    let deal: DealRow | null = null

    if (args.dealId) {
      const { data } = await db
        .from('deals')
        .select(
          'id, pipeline_id, stage_id, contact_id, conversation_id, assigned_to, title, status, lead_temperature, lead_score, manual_override',
        )
        .eq('id', args.dealId)
        .eq('account_id', args.accountId)
        .maybeSingle()
      deal = (data as DealRow | null) ?? null
    } else if (args.contactId) {
      const { data } = await db
        .from('deals')
        .select(
          'id, pipeline_id, stage_id, contact_id, conversation_id, assigned_to, title, status, lead_temperature, lead_score, manual_override',
        )
        .eq('account_id', args.accountId)
        .eq('contact_id', args.contactId)
        .eq('status', 'open')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      deal = (data as DealRow | null) ?? null
    }

    if (!deal) {
      await db
        .from('lead_intelligence_events')
        .update({ status: 'skipped', processed_at: nowIso, last_error: 'no_open_deal' })
        .eq('id', eventId)
      return {
        processed: false,
        skippedReason: 'no_open_deal',
        matchedRulesCount: 0,
        createdFollowups: 0,
        scheduledJobs: 0,
      }
    }

    const [rulesRes, stagesRes] = await Promise.all([
      db
        .from('lead_intelligence_rules')
        .select('*')
        .eq('account_id', args.accountId)
        .eq('is_active', true)
        .eq('trigger_event', args.triggerEvent)
        .order('priority', { ascending: true })
        .order('created_at', { ascending: true }),
      db
        .from('pipeline_stages')
        .select('id, pipeline_id, name, position, color, is_won, is_lost, sla_hours, created_at')
        .eq('pipeline_id', deal.pipeline_id)
        .order('position', { ascending: true }),
    ])

    const rules = (rulesRes.data ?? []) as LeadIntelligenceRule[]
    const stages = (stagesRes.data ?? []) as PipelineStage[]

    const evalResult = evaluateClassificationRules({
      rules,
      messageText: args.messageText ?? args.eventTitle ?? '',
      triggerEvent: args.triggerEvent,
      flowId: args.flowId ?? null,
      nodeKey: args.nodeKey ?? null,
      replyId: args.replyId ?? null,
      currentStageId: deal.stage_id,
      currentTemperature: deal.lead_temperature ?? 'unclassified',
      currentScore: deal.lead_score ?? null,
      stages,
    })

    const prevTemp = deal.lead_temperature ?? 'unclassified'
    const prevScore = deal.lead_score ?? null
    const prevStageId = deal.stage_id

    let nextTemp = prevTemp
    let nextScore = prevScore
    let nextStageId = prevStageId
    let createdFollowups = 0
    let scheduledJobs = 0

    const respectOverride = cfg.respect_manual_override && deal.manual_override
    if (!respectOverride && evalResult.matchedRules.length > 0) {
      if (evalResult.resultingTemperature) {
        nextTemp = evalResult.resultingTemperature
      }
      if (cfg.auto_scoring_enabled && evalResult.resultingScore !== null) {
        nextScore = evalResult.resultingScore
      }
      if (cfg.auto_move_stages && evalResult.proposedStageId) {
        nextStageId = evalResult.proposedStageId
      }

      const changed =
        nextTemp !== prevTemp || nextScore !== prevScore || nextStageId !== prevStageId
      if (changed) {
        await db
          .from('deals')
          .update({
            lead_temperature: nextTemp,
            lead_score: nextScore,
            stage_id: nextStageId,
            classification_source: 'event',
            matched_rule_name: evalResult.primaryMatchedRuleName ?? null,
            classification_reason:
              args.reason ??
              `Event ${args.triggerEvent}${evalResult.primaryMatchedRuleName ? ` matched rule "${evalResult.primaryMatchedRuleName}"` : ''}`,
          })
          .eq('id', deal.id)
          .eq('account_id', args.accountId)

        await db.from('lead_classification_history').insert({
          account_id: args.accountId,
          deal_id: deal.id,
          event_type: args.triggerEvent,
          previous_temperature: prevTemp,
          new_temperature: nextTemp,
          previous_score: prevScore,
          new_score: nextScore,
          previous_stage_id: prevStageId,
          new_stage_id: nextStageId,
          matched_rule_id: evalResult.primaryMatchedRuleId ?? null,
          matched_rule_name: evalResult.primaryMatchedRuleName ?? null,
          event_id: eventId,
          classification_source: 'event',
          reason: args.reason ?? `Event: ${args.triggerEvent}`,
        })
      }
    }

    // Execute L3 actions for matched rules (follow-ups, internal notifications, optional WA follow-ups)
    for (const match of evalResult.matchedRules) {
      const rule = match.rule
      if (!rule) continue
      const actions = rule.actions ?? {}

      let createdFollowupId: string | null = null
      if (cfg.auto_followups_enabled && actions.create_followup?.title) {
        const delayMins = Math.max(0, Number(actions.create_followup.delay_minutes ?? 0))
        if (delayMins > 0) {
          const runAt = new Date(now.getTime() + delayMins * 60_000).toISOString()
          const jobRes = await scheduleLeadJob(db, {
            accountId: args.accountId,
            jobType: 'create_followup',
            idempotencyKey: `followup:${args.idempotencyKey}:${rule.id}`,
            dealId: deal.id,
            contactId: deal.contact_id ?? args.contactId ?? null,
            conversationId: deal.conversation_id ?? args.conversationId ?? null,
            ruleId: rule.id,
            payload: {
              title: actions.create_followup.title,
              reason: actions.create_followup.reason ?? `Triggered by ${args.triggerEvent}`,
              priority: actions.create_followup.priority ?? 'medium',
              due_minutes: cfg.default_followup_due_minutes ?? 1440,
              assigned_to: deal.assigned_to,
              creation_source: args.triggerEvent.startsWith('appointment_')
                ? 'calendar_event'
                : args.triggerEvent.startsWith('flow_')
                  ? 'flow_event'
                  : 'rule',
            },
            runAt,
          })
          if (jobRes.scheduled) scheduledJobs += 1
        } else {
          const dueAt = new Date(
            now.getTime() + (cfg.default_followup_due_minutes ?? 1440) * 60_000,
          ).toISOString()
          const fuRes = await createFollowupSafe(db, {
            accountId: args.accountId,
            dealId: deal.id,
            contactId: deal.contact_id ?? args.contactId ?? null,
            conversationId: deal.conversation_id ?? args.conversationId ?? null,
            assignedTo: deal.assigned_to,
            title: actions.create_followup.title,
            reason: actions.create_followup.reason ?? `Triggered by ${args.triggerEvent}`,
            dueAt,
            priority: (actions.create_followup.priority as LeadFollowupPriority) ?? 'medium',
            creationSource: args.triggerEvent.startsWith('appointment_')
              ? 'calendar_event'
              : args.triggerEvent.startsWith('flow_')
                ? 'flow_event'
                : 'rule',
            sourceRuleId: rule.id,
          })
          if (fuRes.created && fuRes.followup) {
            createdFollowups += 1
            createdFollowupId = fuRes.followup.id
          }
        }
      }

      if (
        cfg.internal_notifications_enabled &&
        (actions.notify_assigned_agent || actions.notify_admins)
      ) {
        const recipients = await resolveLeadNotificationRecipients(db, args.accountId, deal.assigned_to, {
          notifyAssignedAgent: Boolean(actions.notify_assigned_agent),
          notifyAdmins: Boolean(actions.notify_admins),
        })
        await sendLeadNotification(db, {
          accountId: args.accountId,
          recipientUserIds: recipients,
          type:
            args.triggerEvent === 'appointment_no_show'
              ? 'lead_no_show'
              : args.triggerEvent === 'lead_reengaged'
                ? 'lead_reengaged'
                : 'lead_hot',
          title: `${rule.name}: ${deal.title}`,
          body: args.reason ?? `Triggered by ${args.triggerEvent}`,
          conversationId: deal.conversation_id ?? args.conversationId ?? null,
          contactId: deal.contact_id ?? args.contactId ?? null,
          dedupeKey: `rule_notify:${args.idempotencyKey}:${rule.id}`,
        })
      }

      if (cfg.auto_whatsapp_followups_enabled && actions.send_whatsapp_followup) {
        const waCfg = actions.send_whatsapp_followup
        const delayMins = Math.max(0, Number(waCfg.delay_minutes ?? 0))
        const runAt = new Date(now.getTime() + delayMins * 60_000).toISOString()
        const jobRes = await scheduleLeadJob(db, {
          accountId: args.accountId,
          jobType: 'send_whatsapp_followup',
          idempotencyKey: `wa_followup:${args.idempotencyKey}:${rule.id}`,
          dealId: deal.id,
          followupId: createdFollowupId,
          contactId: deal.contact_id ?? args.contactId ?? null,
          conversationId: deal.conversation_id ?? args.conversationId ?? null,
          ruleId: rule.id,
          payload: {
            template_name: waCfg.template_name ?? null,
            template_language: waCfg.template_language ?? 'en',
            message_text: waCfg.message_text ?? null,
          },
          runAt,
        })
        if (jobRes.scheduled) scheduledJobs += 1
      }
    }

    // Built-in default internal alerts (even without custom rule)
    if (cfg.internal_notifications_enabled) {
      if (args.triggerEvent === 'appointment_no_show' && cfg.notify_on_no_show) {
        const recipients = await resolveLeadNotificationRecipients(db, args.accountId, deal.assigned_to, {
          notifyAssignedAgent: true,
          notifyAdmins: !deal.assigned_to,
        })
        await sendLeadNotification(db, {
          accountId: args.accountId,
          recipientUserIds: recipients,
          type: 'lead_no_show',
          title: `Appointment no-show: ${deal.title}`,
          body: args.eventTitle ? `Missed: ${args.eventTitle}` : 'Customer missed scheduled appointment.',
          conversationId: deal.conversation_id ?? args.conversationId ?? null,
          contactId: deal.contact_id ?? args.contactId ?? null,
          dedupeKey: `no_show:${args.idempotencyKey}`,
        })
      }

      if (nextTemp === 'hot' && prevTemp !== 'hot' && cfg.notify_on_hot_lead) {
        const recipients = await resolveLeadNotificationRecipients(db, args.accountId, deal.assigned_to, {
          notifyAssignedAgent: true,
          notifyAdmins: !deal.assigned_to,
        })
        await sendLeadNotification(db, {
          accountId: args.accountId,
          recipientUserIds: recipients,
          type: 'lead_hot',
          title: `Hot lead: ${deal.title}`,
          body: `Lead moved to Hot via ${args.triggerEvent}.`,
          conversationId: deal.conversation_id ?? args.conversationId ?? null,
          contactId: deal.contact_id ?? args.contactId ?? null,
          dedupeKey: `hot_lead:${deal.id}:${args.idempotencyKey}`,
        })
      }
    }

    await db
      .from('lead_intelligence_events')
      .update({ status: 'processed', deal_id: deal.id, processed_at: nowIso })
      .eq('id', eventId)

    return {
      processed: true,
      dealId: deal.id,
      matchedRulesCount: evalResult.matchedRules.length,
      createdFollowups,
      scheduledJobs,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await db
      .from('lead_intelligence_events')
      .update({ status: 'failed', last_error: msg })
      .eq('id', eventId)
    return {
      processed: false,
      skippedReason: msg,
      matchedRulesCount: 0,
      createdFollowups: 0,
      scheduledJobs: 0,
    }
  }
}
