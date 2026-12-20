import type { SupabaseClient } from "@supabase/supabase-js";
import { evaluateAndDispatchConversion } from "@/lib/integrations/conversion-engine/engine";
import { normalizeMetaAdsConfig, type CrmMilestone } from "./types";

/**
 * Resolves whether a deal stage change or won transition maps to an
 * enabled Meta Ads CRM milestone and dispatches the conversion safely.
 */
export async function dispatchDealMilestoneConversion(params: {
  admin: SupabaseClient;
  accountId: string;
  contactId: string | null | undefined;
  conversationId?: string | null;
  dealId: string;
  stageId?: string | null;
  dealStatus?: string | null;
  dealValue?: number | null;
  currency?: string | null;
  eventTime?: Date;
}): Promise<void> {
  try {
    const {
      admin,
      accountId,
      contactId,
      conversationId,
      dealId,
      stageId,
      dealStatus,
      dealValue,
      currency,
      eventTime,
    } = params;

    if (!contactId) return;

    const { data: integration } = await admin
      .from("organization_integrations")
      .select("status, event_sharing_enabled, config")
      .eq("account_id", accountId)
      .eq("provider", "meta_ads")
      .maybeSingle();

    if (
      !integration ||
      integration.status !== "connected" ||
      !integration.event_sharing_enabled
    ) {
      return;
    }

    const config = normalizeMetaAdsConfig(
      integration.config as Record<string, unknown> | undefined,
    );

    const milestonesToTrigger: CrmMilestone[] = [];
    if (stageId && config.stage_mapping[stageId]) {
      milestonesToTrigger.push(config.stage_mapping[stageId] as CrmMilestone);
    }
    if (dealStatus === "won" && !milestonesToTrigger.includes("won_deal")) {
      milestonesToTrigger.push("won_deal");
    }

    for (const milestone of milestonesToTrigger) {
      if (!config.enabled_milestones[milestone]) continue;
      await evaluateAndDispatchConversion({
        admin,
        accountId,
        sourceType: dealStatus === "won" ? "deal_won" : "pipeline_stage",
        milestone,
        contactId,
        conversationId: conversationId ?? null,
        dealId,
        stageId: stageId ?? null,
        dealValue: dealValue ?? null,
        currency: currency ?? null,
        eventTime,
      });
    }
  } catch (err) {
    console.warn("[meta-ads] dispatchDealMilestoneConversion failed:", err);
  }
}

export async function dispatchAppointmentMilestoneConversion(params: {
  admin: SupabaseClient;
  accountId: string;
  contactId: string | null | undefined;
  conversationId?: string | null;
  dealId?: string | null;
  appointmentId: string;
  milestone: "demo_booked" | "demo_attended";
  eventTime?: Date;
}): Promise<void> {
  try {
    if (!params.contactId) return;
    await evaluateAndDispatchConversion({
      admin: params.admin,
      accountId: params.accountId,
      sourceType:
        params.milestone === "demo_attended"
          ? "appointment_completed"
          : "appointment_confirmed",
      milestone: params.milestone,
      contactId: params.contactId,
      conversationId: params.conversationId ?? null,
      dealId: params.dealId ?? null,
      appointmentId: params.appointmentId,
      eventTime: params.eventTime,
    });
  } catch (err) {
    console.warn(
      "[meta-ads] dispatchAppointmentMilestoneConversion failed:",
      err,
    );
  }
}
