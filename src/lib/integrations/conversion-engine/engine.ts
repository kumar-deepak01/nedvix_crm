import type { SupabaseClient } from "@supabase/supabase-js";
import {
  recordAndDeliverMetaConversion,
  type VerifiedPaymentEvidence,
} from "@/lib/integrations/meta-ads/delivery";
import { uploadGoogleAdsClickConversion } from "@/lib/integrations/google-ads/service";
import { dispatchIntegrationEvent } from "@/lib/integrations/core/event-dispatcher";
import {
  CRM_MILESTONE_CATALOG,
  normalizeMetaAdsConfig,
  type CrmMilestone,
  type MetaMessagingEventName,
} from "@/lib/integrations/meta-ads/types";

export type ConversionSourceType =
  | "ai_goal"
  | "rule_qualification"
  | "pipeline_stage"
  | "appointment_confirmed"
  | "appointment_completed"
  | "verified_payment"
  | "deal_won"
  | "manual_qualification";

export interface ConversionRuleRow {
  id: string;
  account_id: string;
  name: string;
  is_enabled: boolean;
  source_type: ConversionSourceType;
  goal_id: string | null;
  pipeline_id: string | null;
  stage_id: string | null;
  conditions: Record<string, unknown>;
  provider: string;
  provider_event_name: string;
  delivery_mode: "automatic" | "require_approval" | "disabled";
}

export interface CentralizedConversionEventInput {
  admin: SupabaseClient;
  accountId: string;
  sourceType: ConversionSourceType;
  milestone: CrmMilestone;
  contactId: string;
  conversationId?: string | null;
  dealId?: string | null;
  appointmentId?: string | null;
  goalId?: string | null;
  pipelineId?: string | null;
  stageId?: string | null;
  confidence?: number;
  dealValue?: number | null;
  currency?: string | null;
  verifiedPayment?: VerifiedPaymentEvidence | null;
  eventTime?: Date;
}

export interface ConversionDispatchSummary {
  evaluatedRules: number;
  matchedRules: number;
  dispatched: boolean;
  reason: string;
}

/**
 * Pure, side-effect-free rule condition evaluator used by both live
 * event routing and the Test Rule Simulator.
 */
export function evaluateConversionRuleMatch(params: {
  rule: ConversionRuleRow;
  sourceType: ConversionSourceType;
  goalId?: string | null;
  pipelineId?: string | null;
  stageId?: string | null;
  confidence?: number;
  hasValidAttribution?: boolean;
}): { matched: boolean; reason: string } {
  const {
    rule,
    sourceType,
    goalId,
    pipelineId,
    stageId,
    confidence = 1,
    hasValidAttribution = true,
  } = params;

  if (!rule.is_enabled || rule.delivery_mode === "disabled") {
    return { matched: false, reason: "Rule is disabled." };
  }
  if (rule.source_type !== sourceType) {
    return {
      matched: false,
      reason: `Source "${sourceType}" does not match rule source "${rule.source_type}".`,
    };
  }
  if (rule.goal_id && rule.goal_id !== goalId) {
    return { matched: false, reason: "Conversation goal does not match." };
  }
  if (rule.pipeline_id && rule.pipeline_id !== pipelineId) {
    return { matched: false, reason: "Pipeline does not match." };
  }
  if (rule.stage_id && rule.stage_id !== stageId) {
    return { matched: false, reason: "Pipeline stage does not match." };
  }

  const minConfidence = Number(rule.conditions?.min_confidence ?? 0);
  if (Number.isFinite(minConfidence) && confidence < minConfidence) {
    return {
      matched: false,
      reason: `Confidence ${confidence} is below minimum ${minConfidence}.`,
    };
  }

  if (
    rule.conditions?.require_ad_attribution !== false &&
    !hasValidAttribution
  ) {
    return {
      matched: false,
      reason: "No valid unexpired Click-to-WhatsApp attribution (ctwa_clid).",
    };
  }

  return { matched: true, reason: "All conversion rule conditions satisfied." };
}

/**
 * Provider-independent centralized conversion engine.
 * Evaluates configured conversion rules first, then falls back to
 * provider milestone configuration while preserving atomic deduplication.
 */
export async function evaluateAndDispatchConversion(
  input: CentralizedConversionEventInput,
): Promise<ConversionDispatchSummary> {
  const {
    admin,
    accountId,
    sourceType,
    milestone,
    contactId,
    conversationId = null,
    dealId = null,
    appointmentId = null,
    goalId = null,
    pipelineId = null,
    stageId = null,
    confidence = 1,
    dealValue = null,
    currency = null,
    verifiedPayment = null,
    eventTime = new Date(),
  } = input;

  try {
    const { data: rules } = await admin
      .from("conversion_rules")
      .select(
        "id, account_id, name, is_enabled, source_type, goal_id, pipeline_id, stage_id, conditions, provider, provider_event_name, delivery_mode",
      )
      .eq("account_id", accountId)
      .eq("is_enabled", true)
      .eq("source_type", sourceType);

    const ruleList = (rules ?? []) as ConversionRuleRow[];
    if (ruleList.length > 0) {
      let matchedRules = 0;
      for (const rule of ruleList) {
        const evalRes = evaluateConversionRuleMatch({
          rule,
          sourceType,
          goalId,
          pipelineId,
          stageId,
          confidence,
        });
        if (!evalRes.matched) continue;
        matchedRules += 1;

        if (rule.provider === "meta_ads" && rule.delivery_mode === "automatic") {
          await recordAndDeliverMetaConversion({
            admin,
            accountId,
            milestone,
            contactId,
            conversationId,
            dealId,
            appointmentId,
            dealValue,
            currency,
            verifiedPayment,
            overrideEventName:
              (rule.provider_event_name as MetaMessagingEventName) || null,
            eventTime,
          });
        } else if (
          rule.provider === "google_ads" &&
          rule.delivery_mode === "automatic"
        ) {
          await uploadGoogleAdsClickConversion({
            admin,
            accountId,
            contactId,
            milestone,
            conversionValue: verifiedPayment?.amount ?? dealValue ?? undefined,
            currencyCode: verifiedPayment?.currency ?? currency ?? undefined,
            orderId:
              verifiedPayment?.transactionId ??
              dealId ??
              appointmentId ??
              `${contactId}:${milestone}`,
            eventTime,
          });
        }
      }

      // Independent Google Ads & Hub event dispatch (never gated on Meta Ads)
      void uploadGoogleAdsClickConversion({
        admin,
        accountId,
        contactId,
        milestone,
        conversionValue: verifiedPayment?.amount ?? dealValue ?? undefined,
        currencyCode: verifiedPayment?.currency ?? currency ?? undefined,
        orderId:
          verifiedPayment?.transactionId ??
          dealId ??
          appointmentId ??
          `${contactId}:${milestone}`,
        eventTime,
      }).catch(() => {});

      const hubEvent =
        sourceType === "ai_goal"
          ? "conversation.goal_completed"
          : sourceType === "verified_payment"
            ? "payment.verified"
            : sourceType === "deal_won"
              ? "deal.won"
              : sourceType === "pipeline_stage"
                ? "pipeline.stage_changed"
                : "lead.qualified";
      void dispatchIntegrationEvent({
        admin,
        accountId,
        eventType: hubEvent,
        entityType: dealId ? "deal" : "contact",
        entityId: dealId || contactId,
        contactId,
        conversationId,
        dealId,
        pipelineId,
        stageId,
        idempotencySuffix: verifiedPayment?.transactionId || undefined,
        record: {
          lead_id: dealId ?? contactId,
          milestone,
          deal_value: verifiedPayment?.amount ?? dealValue ?? "",
          verified_payment_status: verifiedPayment ? "paid" : "",
        },
      }).catch(() => {});

      return {
        evaluatedRules: ruleList.length,
        matchedRules,
        dispatched: matchedRules > 0,
        reason: matchedRules > 0 ? "RULE_DISPATCHED" : "NO_RULE_MATCHED",
      };
    }

    // Fallback to Meta Ads integration milestone settings when no custom
    // conversion_rules rows override this source. Also independently dispatch
    // Google Ads & Hub events so they work even when Meta Ads is disconnected.
    const [delivery, gadsRes] = await Promise.all([
      recordAndDeliverMetaConversion({
        admin,
        accountId,
        milestone,
        contactId,
        conversationId,
        dealId,
        appointmentId,
        dealValue,
        currency,
        verifiedPayment,
        eventTime,
      }),
      uploadGoogleAdsClickConversion({
        admin,
        accountId,
        contactId,
        milestone,
        conversionValue: verifiedPayment?.amount ?? dealValue ?? undefined,
        currencyCode: verifiedPayment?.currency ?? currency ?? undefined,
        orderId:
          verifiedPayment?.transactionId ??
          dealId ??
          appointmentId ??
          `${contactId}:${milestone}`,
        eventTime,
      }),
    ]);

    const hubEvent =
      sourceType === "ai_goal"
        ? "conversation.goal_completed"
        : sourceType === "verified_payment"
          ? "payment.verified"
          : sourceType === "deal_won"
            ? "deal.won"
            : sourceType === "pipeline_stage"
              ? "pipeline.stage_changed"
              : "lead.qualified";

    void dispatchIntegrationEvent({
      admin,
      accountId,
      eventType: hubEvent,
      entityType: dealId ? "deal" : "contact",
      entityId: dealId || contactId,
      contactId,
      conversationId,
      dealId,
      pipelineId,
      stageId,
      idempotencySuffix: verifiedPayment?.transactionId || undefined,
      record: {
        lead_id: dealId ?? contactId,
        milestone,
        deal_value: verifiedPayment?.amount ?? dealValue ?? "",
        verified_payment_status: verifiedPayment ? "paid" : "",
      },
    }).catch(() => {});

    return {
      evaluatedRules: 0,
      matchedRules: delivery.queued || gadsRes.delivered ? 1 : 0,
      dispatched: delivery.delivered || gadsRes.delivered,
      reason: delivery.delivered
        ? delivery.reason
        : gadsRes.delivered
          ? "GOOGLE_ADS_UPLOADED"
          : delivery.reason,
    };
  } catch (err) {
    console.warn("[conversion-engine] evaluation failed:", err);
    return {
      evaluatedRules: 0,
      matchedRules: 0,
      dispatched: false,
      reason: err instanceof Error ? err.message : "ENGINE_ERROR",
    };
  }
}

/**
 * Processes neutral business events enqueued by database triggers (such as
 * direct Drag-and-Drop stage updates) through the centralized conversion engine.
 */
export async function processPendingBusinessEvents(
  admin: SupabaseClient,
  now = new Date(),
): Promise<{ processed: number; dispatched: number }> {
  const { data: rows, error } = await admin
    .from("conversion_business_events")
    .select(
      "id, account_id, source_type, contact_id, conversation_id, deal_id, pipeline_id, stage_id, attempts",
    )
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(25);

  if (error || !rows || rows.length === 0) {
    return { processed: 0, dispatched: 0 };
  }

  let dispatched = 0;
  for (const row of rows) {
    try {
      if (!row.contact_id) {
        await admin
          .from("conversion_business_events")
          .update({
            status: "skipped",
            processed_at: now.toISOString(),
          })
          .eq("id", row.id);
        continue;
      }

      // Resolve milestone from org's Meta Ads stage_mapping or deal_won
      const { data: integration } = await admin
        .from("organization_integrations")
        .select("config")
        .eq("account_id", row.account_id)
        .eq("provider", "meta_ads")
        .maybeSingle();

      const cfg = normalizeMetaAdsConfig(
        integration?.config as Record<string, unknown> | undefined,
      );
      const mappedMilestone =
        row.stage_id && cfg.stage_mapping[row.stage_id]
          ? (cfg.stage_mapping[row.stage_id] as CrmMilestone)
          : row.source_type === "deal_won"
            ? "won_deal"
            : "qualified_lead";

      const res = await evaluateAndDispatchConversion({
        admin,
        accountId: row.account_id,
        sourceType: row.source_type as ConversionSourceType,
        milestone: mappedMilestone,
        contactId: row.contact_id,
        conversationId: row.conversation_id,
        dealId: row.deal_id,
        pipelineId: row.pipeline_id,
        stageId: row.stage_id,
        eventTime: now,
      });

      if (res.dispatched) dispatched += 1;
      await admin
        .from("conversion_business_events")
        .update({
          status: "processed",
          attempts: (row.attempts ?? 0) + 1,
          processed_at: now.toISOString(),
        })
        .eq("id", row.id);
    } catch (err) {
      await admin
        .from("conversion_business_events")
        .update({
          status: "failed",
          attempts: (row.attempts ?? 0) + 1,
          last_error:
            err instanceof Error ? err.message : "Business event failed",
          processed_at: now.toISOString(),
        })
        .eq("id", row.id);
    }
  }

  return { processed: rows.length, dispatched };
}

export function buildSanitizedMetaPreview(params: {
  milestone: CrmMilestone;
  wabaId: string;
  datasetId: string;
  testEventCode?: string;
}): {
  metaEventName: MetaMessagingEventName;
  optimizationEligible: boolean;
  payloadPreview: Record<string, unknown>;
} {
  const spec = CRM_MILESTONE_CATALOG[params.milestone];
  return {
    metaEventName: spec.metaEventName,
    optimizationEligible: spec.optimizationEligible,
    payloadPreview: {
      dataset_id: params.datasetId || "<dataset_id>",
      event_name: spec.metaEventName,
      action_source: "business_messaging",
      messaging_channel: "whatsapp",
      user_data: {
        whatsapp_business_account_id: params.wabaId || "<waba_id>",
        ctwa_clid: "<captured_ctwa_clid_unhashed>",
      },
      ...(spec.requiresVerifiedValue
        ? { custom_data: { currency: "<ISO_CURRENCY>", value: "<VERIFIED_AMOUNT>" } }
        : {}),
      ...(params.testEventCode ? { test_event_code: params.testEventCode } : {}),
    },
  };
}
