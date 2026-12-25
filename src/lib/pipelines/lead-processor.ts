import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  Deal,
  LeadFollowupPriority,
  LeadIntelligenceRule,
  LeadIntelligenceSettings,
  PipelineStage,
} from '@/types'
import { evaluateClassificationRules } from './rules-engine'
import { createFollowupSafe, scheduleLeadJob } from './followups'
import { dispatchDealMilestoneConversion } from '@/lib/integrations/meta-ads/triggers'
import {
  applyAchievedConversationGoal,
  evaluateConversationGoals,
  type ConversationGoalRow,
} from '@/lib/integrations/conversion-engine/goals'
import { evaluateAndDispatchConversion } from '@/lib/integrations/conversion-engine/engine'
import { dispatchIntegrationEvent } from '@/lib/integrations/core/event-dispatcher'

async function safeLoadConversationGoals(
  admin: SupabaseClient,
  accountId: string,
): Promise<ConversationGoalRow[]> {
  try {
    const { data, error } = await admin
      .from('conversation_goals')
      .select('*')
      .eq('account_id', accountId)
      .eq('is_enabled', true)
    if (error || !Array.isArray(data)) return []
    return data as ConversationGoalRow[]
  } catch {
    return []
  }
}
import { resolveLeadNotificationRecipients, sendLeadNotification } from './notifications'
import { processLeadLifecycleEvent } from './event-hooks'
import { enqueueAiClassificationWindow } from './ai-classifier'
import { isAccountModuleEnabled } from '@/lib/platform/entitlements'
import type { CrmModuleId } from '@/lib/platform/modules'

export interface InboundLeadEventArgs {
  admin: SupabaseClient
  accountId: string
  userId: string
  contactId: string
  contactLabel: string
  conversationId: string
  whatsappMessageId: string
  messageText: string
  receivedAt: string
  preloadedAccess?: {
    accountId: string
    active: boolean
    lockedModules: ReadonlySet<CrmModuleId>
  }
}

export async function processInboundLeadIntelligence(
  args: InboundLeadEventArgs,
): Promise<{ status: 'disabled' | 'duplicate' | 'skipped' | 'processed' | 'failed'; dealId?: string }> {
  const { admin, accountId, preloadedAccess } = args
  let eventId: string | null = null

  try {
    const pipelinesEnabled =
      preloadedAccess !== undefined && preloadedAccess.accountId === accountId
        ? preloadedAccess.active && !preloadedAccess.lockedModules.has('pipelines')
        : await isAccountModuleEnabled(accountId, 'pipelines')
    if (!pipelinesEnabled) {
      return { status: 'disabled' }
    }
    // 1. Check organization settings — when disabled, leave CRM behavior unchanged
    const { data: settingsRow, error: setErr } = await admin
      .from('lead_intelligence_settings')
      .select(
        'account_id, is_enabled, classification_mode, auto_create_deals, auto_create_pipeline_id, auto_create_stage_id, auto_create_default_temperature, auto_move_stages, auto_scoring_enabled, respect_manual_override, auto_followups_enabled, default_followup_due_minutes, auto_whatsapp_followups_enabled, reengagement_alerts_enabled, internal_notifications_enabled, notify_on_hot_lead, notify_on_reengagement, ai_classification_enabled, ai_analysis_window_minutes',
      )
      .eq('account_id', accountId)
      .maybeSingle()

    if (setErr || !settingsRow || !settingsRow.is_enabled) {
      return { status: 'disabled' }
    }

    const settings = settingsRow as unknown as LeadIntelligenceSettings

    // 2. Claim durable idempotent event row
    const { data: insertedEvent, error: evErr } = await admin
      .from('lead_intelligence_events')
      .insert({
        account_id: accountId,
        idempotency_key: args.whatsappMessageId,
        event_type: 'customer_message',
        contact_id: args.contactId,
        conversation_id: args.conversationId,
        payload: { message_length: args.messageText.length },
        status: 'pending',
        attempt_count: 1,
      })
      .select('id')
      .single()

    if (evErr) {
      if (evErr.code === '23505') {
        const { data: existingEv } = await admin
          .from('lead_intelligence_events')
          .select('id, status, attempt_count')
          .eq('account_id', accountId)
          .eq('idempotency_key', args.whatsappMessageId)
          .maybeSingle()

        if (!existingEv || existingEv.status === 'processed' || existingEv.status === 'skipped') {
          return { status: 'duplicate' }
        }
        if (existingEv.status === 'failed' && (existingEv.attempt_count ?? 0) < 3) {
          eventId = existingEv.id
          await admin
            .from('lead_intelligence_events')
            .update({
              status: 'pending',
              attempt_count: (existingEv.attempt_count ?? 0) + 1,
            })
            .eq('id', eventId)
        } else {
          return { status: 'duplicate' }
        }
      } else {
        console.warn('[lead-intel] event claim failed:', evErr.message)
        return { status: 'failed' }
      }
    } else {
      eventId = insertedEvent?.id ?? null
    }

    // 3. Resolve existing open deal or auto-create if configured
    let deal: Deal | null = null
    let isNewDeal = false

    const dealQuery = admin
      .from('deals')
      .select(
        'id, account_id, pipeline_id, stage_id, contact_id, conversation_id, assigned_to, title, status, lead_temperature, lead_score, classification_reason, manual_override, last_customer_activity_at, last_decay_at',
      )
      .eq('account_id', accountId)
      .eq('contact_id', args.contactId)
      .eq('status', 'open')
      .order('created_at', { ascending: false })
      .limit(1)

    const { data: existingDeals } = settings.auto_create_pipeline_id
      ? await dealQuery.eq('pipeline_id', settings.auto_create_pipeline_id)
      : await dealQuery

    deal = (existingDeals?.[0] as Deal | undefined) ?? null

    if (!deal && settings.auto_create_deals) {
      // Verify pipeline & stage ownership before auto-creating, falling back to
      // the configured pipeline's first stage (or org's default pipeline) when unset.
      const pipeRes = settings.auto_create_pipeline_id
        ? await admin
            .from('pipelines')
            .select('id')
            .eq('id', settings.auto_create_pipeline_id)
            .eq('account_id', accountId)
            .maybeSingle()
        : await admin
            .from('pipelines')
            .select('id')
            .eq('account_id', accountId)
            .order('created_at', { ascending: true })
            .limit(1)
            .maybeSingle()

      const pipeRow = pipeRes.data as { id: string } | null

      if (pipeRow) {
        const [stageRes, acctRes] = await Promise.all([
          settings.auto_create_stage_id
            ? admin
                .from('pipeline_stages')
                .select('id, pipeline_id')
                .eq('id', settings.auto_create_stage_id)
                .eq('pipeline_id', pipeRow.id)
                .maybeSingle()
            : admin
                .from('pipeline_stages')
                .select('id, pipeline_id')
                .eq('pipeline_id', pipeRow.id)
                .order('position', { ascending: true })
                .limit(1)
                .maybeSingle(),
          admin
            .from('accounts')
            .select('default_currency')
            .eq('id', accountId)
            .maybeSingle(),
        ])

        const stageRow = stageRes.data as { id: string; pipeline_id: string } | null
        const acctRow = acctRes.data as { default_currency?: string | null } | null

        if (stageRow) {
          const { data: createdDeal, error: createErr } = await admin
          .from('deals')
          .insert({
            account_id: accountId,
            user_id: args.userId,
            pipeline_id: pipeRow.id,
            stage_id: stageRow.id,
            contact_id: args.contactId,
            conversation_id: args.conversationId,
            title: `${args.contactLabel} — WhatsApp Enquiry`,
            value: 0,
            currency: acctRow?.default_currency ?? 'USD',
            status: 'open',
            source: 'whatsapp',
            auto_created: true,
            lead_temperature: settings.auto_create_default_temperature ?? 'unclassified',
            classification_source: 'unclassified',
            last_customer_activity_at: args.receivedAt,
            stage_entered_at: args.receivedAt,
          })
          .select(
            'id, account_id, pipeline_id, stage_id, contact_id, conversation_id, status, lead_temperature, lead_score, classification_reason, manual_override, last_customer_activity_at',
          )
          .single()

        if (createErr && createErr.code === '23505') {
          const { data: raced } = await admin
            .from('deals')
            .select(
              'id, account_id, pipeline_id, stage_id, contact_id, conversation_id, status, lead_temperature, lead_score, classification_reason, manual_override, last_customer_activity_at',
            )
            .eq('account_id', accountId)
            .eq('contact_id', args.contactId)
            .eq('pipeline_id', pipeRow.id)
            .eq('status', 'open')
            .limit(1)
          deal = (raced?.[0] as Deal | undefined) ?? null
          } else if (createdDeal) {
            deal = createdDeal as unknown as Deal
            isNewDeal = true
          }
        }
      }
    }

    if (!deal) {
      if (eventId) {
        await admin
          .from('lead_intelligence_events')
          .update({ status: 'skipped', processed_at: new Date().toISOString() })
          .eq('id', eventId)
      }
      return { status: 'skipped' }
    }

    // Stale-event protection for last_customer_activity_at
    const prevActMs = deal.last_customer_activity_at
      ? Date.parse(deal.last_customer_activity_at)
      : 0
    const nextActMs = Date.parse(args.receivedAt)
    const activityPatch =
      Number.isFinite(nextActMs) && nextActMs > prevActMs
        ? { last_customer_activity_at: args.receivedAt }
        : {}

    // Respect manual override when enabled
    if (deal.manual_override && settings.respect_manual_override !== false) {
      if (Object.keys(activityPatch).length > 0) {
        await admin
          .from('deals')
          .update(activityPatch)
          .eq('id', deal.id)
          .eq('account_id', accountId)
      }
      if (eventId) {
        await admin
          .from('lead_intelligence_events')
          .update({
            status: 'processed',
            deal_id: deal.id,
            processed_at: new Date().toISOString(),
          })
          .eq('id', eventId)
      }
      return { status: 'processed', dealId: deal.id }
    }

    // 4. Load rules, pipeline stages, prior rule-application history, and active goals in parallel
    const [rulesRes, stagesRes, histRes, activeGoals] = await Promise.all([
      admin
        .from('lead_intelligence_rules')
        .select('*')
        .eq('account_id', accountId)
        .eq('is_active', true)
        .order('priority', { ascending: true }),
      admin
        .from('pipeline_stages')
        .select('id, pipeline_id, name, position, color, is_won, is_lost, sla_hours, created_at')
        .eq('pipeline_id', deal.pipeline_id)
        .order('position', { ascending: true }),
      admin
        .from('lead_classification_history')
        .select('matched_rule_id')
        .eq('account_id', accountId)
        .eq('deal_id', deal.id)
        .not('matched_rule_id', 'is', null),
      safeLoadConversationGoals(admin, accountId),
    ])

    const rules = (rulesRes.data ?? []) as LeadIntelligenceRule[]
    const stages = (stagesRes.data ?? []) as PipelineStage[]
    const alreadyAppliedRuleIds = new Set<string>(
      (histRes.data ?? [])
        .map((r: { matched_rule_id: string | null }) => r.matched_rule_id)
        .filter((id): id is string => Boolean(id)),
    )

    // Bounded multi-message context only when at least one active AND rule exists
    let recentCustomerMessages: string[] | undefined
    if (args.conversationId && rules.some((r) => r.condition_logic === 'AND')) {
      const { data: recentMsgs } = await admin
        .from('messages')
        .select('content')
        .eq('conversation_id', args.conversationId)
        .eq('sender_type', 'customer')
        .order('created_at', { ascending: false })
        .limit(3)
      if (Array.isArray(recentMsgs) && recentMsgs.length > 0) {
        recentCustomerMessages = recentMsgs
          .map((m: { content?: string | null }) => m.content ?? '')
          .filter(Boolean)
          .reverse()
      }
    }

    const evalRes = evaluateClassificationRules({
      messageText: args.messageText,
      recentCustomerMessages,
      triggerEvent: isNewDeal ? 'new_enquiry' : 'customer_message',
      currentTemperature: deal.lead_temperature ?? 'unclassified',
      currentScore: deal.lead_score ?? null,
      currentStageId: deal.stage_id,
      dealStatus: deal.status,
      stages,
      rules,
      alreadyAppliedRuleIds,
      autoScoringEnabled: settings.auto_scoring_enabled !== false,
      autoMoveStages: settings.auto_move_stages === true,
    })

    const nextStageId = evalRes.proposedStageId ?? deal.stage_id
    const changed =
      evalRes.resultingTemperature !== (deal.lead_temperature ?? 'unclassified') ||
      evalRes.resultingScore !== (deal.lead_score ?? null) ||
      nextStageId !== deal.stage_id

    const dealUpdate: Record<string, unknown> = {
      ...activityPatch,
      ...(changed || evalRes.primaryMatchedRuleId
        ? {
            lead_temperature: evalRes.resultingTemperature,
            lead_score: evalRes.resultingScore,
            stage_id: nextStageId,
            classification_reason: evalRes.explanation,
            classification_source: evalRes.primaryMatchedRuleId ? 'rule' : 'unclassified',
            matched_rule_name: evalRes.primaryMatchedRuleName,
            updated_at: new Date().toISOString(),
          }
        : {}),
    }

    if (Object.keys(dealUpdate).length > 0) {
      await admin
        .from('deals')
        .update(dealUpdate)
        .eq('id', deal.id)
        .eq('account_id', accountId)
    }

    const tempChanged =
      evalRes.resultingTemperature !== (deal.lead_temperature ?? 'unclassified')
    const stageChanged = nextStageId !== deal.stage_id

    if (isNewDeal || tempChanged || stageChanged) {
      const hubEvent = isNewDeal
        ? 'lead.created'
        : stageChanged
          ? 'pipeline.stage_changed'
          : 'lead.temperature_changed'

      void dispatchIntegrationEvent({
        admin,
        accountId,
        eventType: hubEvent,
        entityType: 'deal',
        entityId: deal.id,
        contactId: args.contactId,
        conversationId: args.conversationId,
        dealId: deal.id,
        pipelineId: deal.pipeline_id,
        stageId: nextStageId,
        leadTemperature: evalRes.resultingTemperature,
        idempotencySuffix: isNewDeal ? undefined : `${deal.id}:${evalRes.resultingTemperature}:${nextStageId}`,
        record: {
          lead_id: deal.id,
          contact_name: args.contactLabel,
          lead_source: 'whatsapp',
          pipeline: deal.pipeline_id,
          pipeline_stage: nextStageId,
          lead_temperature: evalRes.resultingTemperature,
          lead_score: evalRes.resultingScore,
          enquiry_date: args.receivedAt,
          last_activity: args.receivedAt,
        },
      }).catch(() => {})
    }

    // Re-engagement detection for cold or previously decayed leads
    const isReengaged =
      !isNewDeal &&
      (deal.lead_temperature === 'cold' || Boolean(deal.last_decay_at)) &&
      args.messageText.trim().length > 0

    if (isReengaged) {
      if (
        settings.reengagement_alerts_enabled !== false &&
        settings.internal_notifications_enabled !== false &&
        settings.notify_on_reengagement !== false
      ) {
        const recipients = await resolveLeadNotificationRecipients(
          admin,
          accountId,
          deal.assigned_to,
          { notifyAssignedAgent: true, notifyAdmins: !deal.assigned_to },
        )
        await sendLeadNotification(admin, {
          accountId,
          recipientUserIds: recipients,
          type: 'lead_reengaged',
          title: `Lead re-engaged: ${deal.title || args.contactLabel}`,
          body: 'Previously inactive lead sent a new WhatsApp message.',
          conversationId: args.conversationId,
          contactId: args.contactId,
          dedupeKey: `reengaged:${deal.id}:${args.whatsappMessageId}`,
        })
      }

      if (!deal.manual_override && deal.lead_temperature === 'cold') {
        await admin
          .from('deals')
          .update({
            lead_temperature: 'warm',
            last_decay_at: null,
            classification_source: 'event',
            classification_reason: 'Customer re-engaged with new message',
          })
          .eq('id', deal.id)
          .eq('account_id', accountId)

        await admin.from('lead_classification_history').insert({
          account_id: accountId,
          deal_id: deal.id,
          event_type: 'reengaged',
          previous_temperature: 'cold',
          new_temperature: 'warm',
          previous_score: deal.lead_score ?? null,
          new_score: deal.lead_score ?? null,
          previous_stage_id: deal.stage_id,
          new_stage_id: deal.stage_id,
          event_id: eventId,
          classification_source: 'event',
          reason: 'Inactive cold lead replied and re-engaged',
        })
        deal.lead_temperature = 'warm'
      }

      await processLeadLifecycleEvent(
        {
          accountId,
          triggerEvent: 'lead_reengaged',
          idempotencyKey: `reengage:${args.whatsappMessageId}`,
          dealId: deal.id,
          contactId: args.contactId,
          conversationId: args.conversationId,
          messageText: args.messageText,
          reason: 'Customer re-engaged after inactivity',
        },
        admin,
      )
    }

    if (changed && evalRes.primaryMatchedRuleId) {
      await admin.from('lead_classification_history').insert({
        account_id: accountId,
        deal_id: deal.id,
        event_type: nextStageId !== deal.stage_id ? 'rule_stage_moved' : 'rule_classification',
        previous_temperature: deal.lead_temperature ?? 'unclassified',
        new_temperature: evalRes.resultingTemperature,
        previous_score: deal.lead_score ?? null,
        new_score: evalRes.resultingScore,
        previous_stage_id: deal.stage_id,
        new_stage_id: nextStageId,
        matched_rule_id: evalRes.primaryMatchedRuleId,
        matched_rule_name: evalRes.primaryMatchedRuleName,
        event_id: eventId,
        classification_source: 'rule',
        reason: evalRes.explanation,
      })

      if (nextStageId && nextStageId !== deal.stage_id) {
        void dispatchDealMilestoneConversion({
          admin,
          accountId,
          contactId: args.contactId,
          conversationId: args.conversationId,
          dealId: deal.id,
          stageId: nextStageId,
          dealStatus: deal.status ?? 'open',
          dealValue: deal.value ?? null,
          currency: deal.currency ?? null,
        }).catch(() => {})
      }
    }

    // L3 Rule Actions on inbound message (follow-up creation, notifications, optional WA follow-up)
    const now = new Date()
    for (const match of evalRes.matchedRules) {
      const rule = match.rule
      if (!rule) continue
      const actions = rule.actions ?? {}
      let createdFollowupId: string | null = null

      if (settings.auto_followups_enabled && actions.create_followup?.title) {
        const delayMins = Math.max(0, Number(actions.create_followup.delay_minutes ?? 0))
        if (delayMins > 0) {
          await scheduleLeadJob(admin, {
            accountId,
            jobType: 'create_followup',
            idempotencyKey: `msg_followup:${args.whatsappMessageId}:${rule.id}`,
            dealId: deal.id,
            contactId: args.contactId,
            conversationId: args.conversationId,
            ruleId: rule.id,
            payload: {
              title: actions.create_followup.title,
              reason: actions.create_followup.reason ?? evalRes.explanation,
              priority: actions.create_followup.priority ?? 'medium',
              due_minutes: settings.default_followup_due_minutes ?? 1440,
              assigned_to: deal.assigned_to ?? null,
              creation_source: 'rule',
            },
            runAt: new Date(now.getTime() + delayMins * 60_000).toISOString(),
          })
        } else {
          const fuRes = await createFollowupSafe(admin, {
            accountId,
            dealId: deal.id,
            contactId: args.contactId,
            conversationId: args.conversationId,
            assignedTo: deal.assigned_to ?? null,
            title: actions.create_followup.title,
            reason: actions.create_followup.reason ?? evalRes.explanation,
            dueAt: new Date(
              now.getTime() + (settings.default_followup_due_minutes ?? 1440) * 60_000,
            ).toISOString(),
            priority: (actions.create_followup.priority as LeadFollowupPriority) ?? 'medium',
            creationSource: 'rule',
            sourceRuleId: rule.id,
          })
          if (fuRes.created && fuRes.followup) {
            createdFollowupId = fuRes.followup.id
          }
        }
      }

      if (
        settings.internal_notifications_enabled !== false &&
        (actions.notify_assigned_agent || actions.notify_admins)
      ) {
        const recipients = await resolveLeadNotificationRecipients(
          admin,
          accountId,
          deal.assigned_to,
          {
            notifyAssignedAgent: Boolean(actions.notify_assigned_agent),
            notifyAdmins: Boolean(actions.notify_admins),
          },
        )
        await sendLeadNotification(admin, {
          accountId,
          recipientUserIds: recipients,
          type: 'lead_hot',
          title: `${rule.name}: ${deal.title || args.contactLabel}`,
          body: evalRes.explanation,
          conversationId: args.conversationId,
          contactId: args.contactId,
          dedupeKey: `msg_rule_notify:${args.whatsappMessageId}:${rule.id}`,
        })
      }

      if (settings.auto_whatsapp_followups_enabled && actions.send_whatsapp_followup) {
        const waCfg = actions.send_whatsapp_followup
        const delayMins = Math.max(0, Number(waCfg.delay_minutes ?? 0))
        await scheduleLeadJob(admin, {
          accountId,
          jobType: 'send_whatsapp_followup',
          idempotencyKey: `msg_wa_followup:${args.whatsappMessageId}:${rule.id}`,
          dealId: deal.id,
          followupId: createdFollowupId,
          contactId: args.contactId,
          conversationId: args.conversationId,
          ruleId: rule.id,
          payload: {
            template_name: waCfg.template_name ?? null,
            template_language: waCfg.template_language ?? 'en',
            message_text: waCfg.message_text ?? null,
          },
          runAt: new Date(now.getTime() + delayMins * 60_000).toISOString(),
        })
      }
    }

    if (
      evalRes.resultingTemperature === 'hot' &&
      deal.lead_temperature !== 'hot' &&
      settings.internal_notifications_enabled !== false &&
      settings.notify_on_hot_lead !== false
    ) {
      const recipients = await resolveLeadNotificationRecipients(admin, accountId, deal.assigned_to, {
        notifyAssignedAgent: true,
        notifyAdmins: !deal.assigned_to,
      })
      await sendLeadNotification(admin, {
        accountId,
        recipientUserIds: recipients,
        type: 'lead_hot',
        title: `Hot lead: ${deal.title || args.contactLabel}`,
        body: evalRes.explanation,
        conversationId: args.conversationId,
        contactId: args.contactId,
        dedupeKey: `hot_lead:${deal.id}:${args.whatsappMessageId}`,
      })
    }

    // Evaluate organization Conversation Goals (hybrid context-aware, zero extra AI tokens)
    if (activeGoals.length > 0 && !(settings.respect_manual_override && deal.manual_override)) {
      try {
        const { data: recentMsgs } = await admin
          .from('messages')
          .select('content')
          .eq('conversation_id', args.conversationId)
          .eq('direction', 'inbound')
          .order('created_at', { ascending: false })
          .limit(12)

        const msgTexts = Array.isArray(recentMsgs)
          ? [...recentMsgs]
              .reverse()
              .map((m) => (typeof m.content === 'string' ? m.content : ''))
              .filter(Boolean)
          : [args.messageText]
        if (msgTexts.length === 0) msgTexts.push(args.messageText)

        const goalEval = evaluateConversationGoals({
          goals: activeGoals,
          latestMessage: args.messageText,
          conversationMessages: msgTexts,
        })

        for (const match of goalEval.matches) {
          if (!match.matched) continue
          const applied = await applyAchievedConversationGoal({
            admin,
            accountId,
            deal,
            match,
          })
          if (applied.applied && match.goal.conversion_eligible && match.goal.mode === 'automatic') {
            await evaluateAndDispatchConversion({
              admin,
              accountId,
              sourceType: 'ai_goal',
              milestone: match.goal.crm_milestone,
              contactId: args.contactId,
              conversationId: args.conversationId,
              dealId: deal.id,
              goalId: match.goal.id,
              pipelineId: deal.pipeline_id,
              stageId: applied.movedStageId ?? deal.stage_id,
              confidence: match.confidence,
              dealValue: deal.value ?? null,
              currency: deal.currency ?? null,
            })
          }
        }
      } catch (goalErr) {
        console.warn('[conversion-engine] goal evaluation hook failed (continuing):', goalErr)
      }
    }

    // L5 Optional AI Classification Window (Rule-Based Mode makes ZERO AI requests)
    if (
      settings.ai_classification_enabled &&
      settings.classification_mode !== 'rule_based' &&
      !(settings.respect_manual_override && deal.manual_override)
    ) {
      const shouldEnqueueAi =
        settings.classification_mode === 'full_ai' ||
        (settings.classification_mode === 'hybrid' && evalRes.matchedRules.length === 0)

      if (shouldEnqueueAi) {
        await enqueueAiClassificationWindow(admin, {
          accountId,
          dealId: deal.id,
          conversationId: args.conversationId,
          whatsappMessageId: args.whatsappMessageId,
          messageText: args.messageText,
          windowMinutes: settings.ai_analysis_window_minutes ?? 15,
        })
      }
    }

    if (eventId) {
      await admin
        .from('lead_intelligence_events')
        .update({
          status: 'processed',
          deal_id: deal.id,
          processed_at: new Date().toISOString(),
        })
        .eq('id', eventId)
    }

    return { status: 'processed', dealId: deal.id }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn('[lead-intel] processing failed (continuing):', msg)
    if (eventId) {
      try {
        await admin
          .from('lead_intelligence_events')
          .update({ status: 'failed', last_error: msg.slice(0, 500) })
          .eq('id', eventId)
      } catch {
        // best-effort
      }
    }
    return { status: 'failed' }
  }
}
