import type { SupabaseClient } from "@supabase/supabase-js";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";
import { syncRecordToGoogleSheet } from "@/lib/integrations/google-sheets/service";
import { deliverIntegrationWebhook } from "@/lib/integrations/custom-webhooks/service";
import { queueMatchingIntegrationAutomations } from "@/lib/integrations/core/automations";

export type IntegrationBusinessEventType =
  | "contact.created"
  | "contact.updated"
  | "lead.created"
  | "lead.updated"
  | "lead.qualified"
  | "pipeline.stage_changed"
  | "lead.temperature_changed"
  | "conversation.goal_completed"
  | "appointment.booked"
  | "appointment.rescheduled"
  | "appointment.cancelled"
  | "appointment.completed"
  | "payment.verified"
  | "deal.won"
  | "deal.lost";

export interface DispatchIntegrationEventInput {
  admin: SupabaseClient;
  accountId: string;
  eventType: IntegrationBusinessEventType;
  entityType: "deal" | "contact" | "appointment" | "payment";
  entityId: string;
  contactId?: string | null;
  conversationId?: string | null;
  dealId?: string | null;
  pipelineId?: string | null;
  stageId?: string | null;
  leadTemperature?: string | null;
  record: Record<string, unknown>;
  /**
   * Prevents infinite outbound webhook loops when an action originated
   * from an inbound webhook.
   */
  skipOutboundWebhooks?: boolean;
  /**
   * Optional idempotency suffix (e.g., timestamp or message/payment ID)
   * when the same entity legitimately emits multiple updates.
   */
  idempotencySuffix?: string;
}

const SHEET_SYNC_EVENTS = new Set<string>([
  "contact.created",
  "contact.updated",
  "lead.created",
  "lead.updated",
  "lead.qualified",
  "pipeline.stage_changed",
  "lead.temperature_changed",
  "appointment.booked",
  "appointment.completed",
  "payment.verified",
  "deal.won",
]);

/**
 * Provider-independent centralized integration event dispatcher.
 * Never depends on Meta Ads. Enforces organization lifecycle,
 * idempotency, and loop prevention, and records failures into
 * `integration_action_logs` for bounded durable retries.
 */
export async function dispatchIntegrationEvent(
  input: DispatchIntegrationEventInput,
): Promise<{
  sheetsSynced: boolean;
  webhooksDelivered: number;
  automationsQueued: number;
}> {
  const {
    admin,
    accountId,
    eventType,
    entityType,
    entityId,
    contactId = null,
    conversationId = null,
    dealId = null,
    pipelineId = null,
    stageId = null,
    leadTemperature = null,
    record,
    skipOutboundWebhooks = false,
    idempotencySuffix,
  } = input;

  try {
    const active = await isAccountActiveForBackground(accountId);
    if (!active) {
      return { sheetsSynced: false, webhooksDelivered: 0, automationsQueued: 0 };
    }

    const providersToCheck = skipOutboundWebhooks
      ? ["google_sheets"]
      : ["google_sheets", "custom_webhooks", "make"];

    const { data: activeIntegrations } = await admin
      .from("organization_integrations")
      .select("provider, status, event_sharing_enabled, config")
      .eq("account_id", accountId)
      .in("provider", providersToCheck)
      .eq("status", "connected")
      .eq("event_sharing_enabled", true);

    const enabledMap = new Map<string, Record<string, unknown>>();
    for (const row of activeIntegrations ?? []) {
      enabledMap.set(
        String(row.provider),
        (row.config ?? {}) as Record<string, unknown>,
      );
    }

    let sheetsSynced = false;
    let webhooksDelivered = 0;

    // 1. Google Sheets automatic sync (with durable retry log on transient failure)
    if (enabledMap.has("google_sheets") && SHEET_SYNC_EVENTS.has(eventType)) {
      const sheetEntityType: "deal" | "contact" =
        entityType === "deal" || dealId ? "deal" : "contact";
      const sheetEntityId = dealId || contactId || entityId;

      const sheetRes = await syncRecordToGoogleSheet({
        admin,
        accountId,
        entityType: sheetEntityType,
        entityId: sheetEntityId,
        record,
        triggerEvent: eventType,
      });

      if (sheetRes.ok) {
        sheetsSynced = sheetRes.action === "inserted" || sheetRes.action === "updated";
      } else if (sheetRes.error) {
        const suffix = idempotencySuffix ? `:${idempotencySuffix}` : `:${Date.now()}`;
        await admin.from("integration_action_logs").upsert(
          {
            account_id: accountId,
            provider: "google_sheets",
            event_type: eventType,
            action_type: "google_sheets_sync",
            entity_id: sheetEntityId,
            idempotency_key: `sheets:${eventType}:${sheetEntityId}${suffix}`,
            status: "retry_scheduled",
            attempts: 1,
            next_retry_at: new Date(Date.now() + 2 * 60_000).toISOString(),
            last_error: sheetRes.error.slice(0, 500),
            payload: {
              entityType: sheetEntityType,
              entityId: sheetEntityId,
              record,
              triggerEvent: eventType,
            },
            payload_summary: { event_type: eventType, entity_id: sheetEntityId },
          },
          { onConflict: "account_id,provider,idempotency_key", ignoreDuplicates: true },
        );
      }
    }

    // 2. Custom Webhooks & Make outbound delivery
    if (!skipOutboundWebhooks) {
      const webhookProviders: Array<"custom_webhooks" | "make"> = [
        "custom_webhooks",
        "make",
      ];
      for (const provider of webhookProviders) {
        if (!enabledMap.has(provider)) continue;
        const suffix = idempotencySuffix ? `:${idempotencySuffix}` : "";
        const res = await deliverIntegrationWebhook({
          admin,
          accountId,
          provider,
          eventType,
          entityId,
          idempotencyKey: `${provider}:${eventType}:${entityId}${suffix}`,
          payload: {
            event: eventType,
            entity_type: entityType,
            entity_id: entityId,
            contact_id: contactId,
            conversation_id: conversationId,
            deal_id: dealId,
            pipeline_id: pipelineId,
            stage_id: stageId,
            lead_temperature: leadTemperature,
            data: record,
            occurred_at: new Date().toISOString(),
          },
        });
        if (res.delivered) webhooksDelivered += 1;
      }
    }

    // 3. Integration Automation Builder rules
    const autoRes = await queueMatchingIntegrationAutomations({
      admin,
      accountId,
      triggerEvent: eventType,
      entityId,
      pipelineId,
      stageId,
      leadTemperature,
      idempotencySuffix,
      payload: {
        entityType: entityType === "deal" || dealId ? "deal" : "contact",
        entityId: dealId || contactId || entityId,
        contactId,
        conversationId,
        dealId,
        pipelineId,
        stageId,
        leadTemperature,
        record,
      },
    });

    return {
      sheetsSynced,
      webhooksDelivered,
      automationsQueued: autoRes.queued,
    };
  } catch (err) {
    console.warn("[integrations/event-dispatcher] failed (non-blocking):", err);
    return { sheetsSynced: false, webhooksDelivered: 0, automationsQueued: 0 };
  }
}
