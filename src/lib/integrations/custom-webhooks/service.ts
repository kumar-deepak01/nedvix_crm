import type { SupabaseClient } from "@supabase/supabase-js";
import { buildSignatureHeader } from "@/lib/webhooks/sign";
import { safeOutboundFetch } from "@/lib/integrations/core/safe-http";
import { decrypt } from "@/lib/whatsapp/encryption";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";

export const HUB_WEBHOOK_EVENTS = [
  "contact.created",
  "lead.created",
  "lead.updated",
  "lead.qualified",
  "pipeline.stage_changed",
  "lead.temperature_changed",
  "conversation.goal_completed",
  "appointment.booked",
  "appointment.completed",
  "payment.verified",
  "deal.won",
  "deal.lost",
  "ai_call.completed",
] as const;

export type HubWebhookEvent = (typeof HUB_WEBHOOK_EVENTS)[number];

export interface CustomWebhookConfig {
  name: string;
  destination_url: string;
  events: string[];
  allowed_fields: string[];
}

export function filterAllowedFields(
  payload: Record<string, unknown>,
  allowedFields: string[],
): Record<string, unknown> {
  if (!Array.isArray(allowedFields) || allowedFields.length === 0) {
    // Never expose raw conversation transcripts by default
    const safe = { ...payload };
    delete safe.messages;
    delete safe.transcript;
    delete safe.ai_prompt;
    return safe;
  }
  const out: Record<string, unknown> = {};
  for (const key of allowedFields) {
    if (key in payload && key !== "messages" && key !== "transcript") {
      out[key] = payload[key];
    }
  }
  return out;
}

export async function deliverIntegrationWebhook(params: {
  admin: SupabaseClient;
  accountId: string;
  provider: "custom_webhooks" | "make";
  eventType: string;
  entityId: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
}): Promise<{ delivered: boolean; status: number; error?: string }> {
  const active = await isAccountActiveForBackground(params.accountId);
  if (!active) {
    return { delivered: false, status: 0, error: "Organization is restricted." };
  }

  const { data: integration } = await params.admin
    .from("organization_integrations")
    .select("id, status, event_sharing_enabled, encrypted_access_token, config")
    .eq("account_id", params.accountId)
    .eq("provider", params.provider)
    .maybeSingle();

  if (
    !integration ||
    integration.status !== "connected" ||
    !integration.event_sharing_enabled
  ) {
    return { delivered: false, status: 0, error: "Integration inactive." };
  }

  const cfg = (integration.config ?? {}) as Partial<CustomWebhookConfig>;
  if (!cfg.destination_url) {
    return { delivered: false, status: 0, error: "Destination URL not configured." };
  }
  if (
    params.eventType !== "webhook.test" &&
    Array.isArray(cfg.events) &&
    cfg.events.length > 0 &&
    !cfg.events.includes(params.eventType)
  ) {
    return { delivered: false, status: 0, error: "Event not subscribed." };
  }

  const idem =
    params.idempotencyKey || `${params.provider}:${params.eventType}:${params.entityId}`;
  const { data: logRow } = await params.admin
    .from("integration_action_logs")
    .upsert(
      {
        account_id: params.accountId,
        provider: params.provider,
        event_type: params.eventType,
        entity_id: params.entityId,
        idempotency_key: idem,
        status: "pending",
      },
      {
        onConflict: "account_id,provider,idempotency_key",
        ignoreDuplicates: true,
      },
    )
    .select("id")
    .maybeSingle();

  if (!logRow && params.eventType !== "webhook.test") {
    return { delivered: false, status: 0, error: "Duplicate delivery prevented." };
  }

  const safeData = filterAllowedFields(params.payload, cfg.allowed_fields ?? []);
  const rawBody = JSON.stringify({
    event: params.eventType,
    timestamp: new Date().toISOString(),
    data: safeData,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "NEDVIXCRM-Webhooks/1.0",
  };

  if (integration.encrypted_access_token) {
    try {
      const secret = decrypt(integration.encrypted_access_token);
      const ts = Math.floor(Date.now() / 1000);
      const sig = buildSignatureHeader(rawBody, secret, ts);
      headers["X-Wacrm-Signature"] = sig;
      headers["X-Nedvix-Signature"] = sig;
    } catch {
      // Ignore decrypt error; fail below if needed
    }
  }

  const res = await safeOutboundFetch({
    url: cfg.destination_url,
    method: "POST",
    headers,
    body: rawBody,
  });

  if (logRow) {
    await params.admin
      .from("integration_action_logs")
      .update({
        status: res.ok ? "success" : res.status >= 500 || res.status === 429 ? "retry_scheduled" : "failed",
        attempts: 1,
        last_error: res.ok ? null : res.error ?? `HTTP ${res.status}`,
        updated_at: new Date().toISOString(),
      })
      .eq("id", logRow.id);
  }

  if (res.ok) {
    await params.admin
      .from("organization_integrations")
      .update({
        last_successful_event_at: new Date().toISOString(),
        last_error: null,
      })
      .eq("id", integration.id);
  }

  return { delivered: res.ok, status: res.status, error: res.error };
}

export async function executeInboundWebhookAction(params: {
  admin: SupabaseClient;
  accountId: string;
  action:
    | "create_lead"
    | "update_contact"
    | "update_stage"
    | "create_followup"
    | "business_event";
  payload: Record<string, unknown>;
}): Promise<{ ok: boolean; result?: Record<string, unknown>; error?: string }> {
  const { admin, accountId, action, payload } = params;

  if (action === "update_contact") {
    const contactId = String(payload.contact_id ?? "");
    if (!contactId) return { ok: false, error: "contact_id is required." };
    const patch: Record<string, unknown> = {};
    if (typeof payload.name === "string") patch.name = payload.name.trim().slice(0, 120);
    if (typeof payload.email === "string") patch.email = payload.email.trim().slice(0, 160);
    if (Object.keys(patch).length === 0) {
      return { ok: false, error: "No permitted contact fields supplied." };
    }
    const { error } = await admin
      .from("contacts")
      .update(patch)
      .eq("id", contactId)
      .eq("account_id", accountId);
    if (error) return { ok: false, error: error.message };
    return { ok: true, result: { updated_contact_id: contactId } };
  }

  if (action === "update_stage") {
    const dealId = String(payload.deal_id ?? "");
    const stageId = String(payload.stage_id ?? "");
    if (!dealId || !stageId) {
      return { ok: false, error: "deal_id and stage_id are required." };
    }
    // Verify stage belongs to same organization
    const { data: stage } = await admin
      .from("pipeline_stages")
      .select("id, pipeline_id")
      .eq("id", stageId)
      .eq("account_id", accountId)
      .maybeSingle();
    if (!stage) return { ok: false, error: "Stage not found in organization." };

    const { error } = await admin
      .from("deals")
      .update({ stage_id: stageId, updated_at: new Date().toISOString() })
      .eq("id", dealId)
      .eq("account_id", accountId)
      .eq("pipeline_id", stage.pipeline_id);
    if (error) return { ok: false, error: error.message };
    return { ok: true, result: { deal_id: dealId, stage_id: stageId } };
  }

  if (action === "create_followup") {
    const dealId = String(payload.deal_id ?? "");
    const contactId = String(payload.contact_id ?? "");
    const title = String(payload.title ?? "Follow-up from Webhook").slice(0, 200);
    if (!dealId || !contactId) {
      return { ok: false, error: "deal_id and contact_id are required." };
    }
    const { data, error } = await admin
      .from("lead_followups")
      .insert({
        account_id: accountId,
        deal_id: dealId,
        contact_id: contactId,
        title,
        due_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        priority: "medium",
        status: "pending",
      })
      .select("id")
      .single();
    if (error) return { ok: false, error: error.message };
    return { ok: true, result: { followup_id: data.id } };
  }

  if (action === "create_lead") {
    const title = String(payload.title ?? "External Lead").slice(0, 160);
    const contactId = String(payload.contact_id ?? "");
    const pipelineId = String(payload.pipeline_id ?? "");
    const stageId = String(payload.stage_id ?? "");
    if (!contactId || !pipelineId || !stageId) {
      return { ok: false, error: "contact_id, pipeline_id, and stage_id are required." };
    }
    const { data: stage } = await admin
      .from("pipeline_stages")
      .select("id, user_id")
      .eq("id", stageId)
      .eq("pipeline_id", pipelineId)
      .eq("account_id", accountId)
      .maybeSingle();
    if (!stage) return { ok: false, error: "Invalid pipeline or stage for organization." };

    const { data, error } = await admin
      .from("deals")
      .insert({
        account_id: accountId,
        user_id: stage.user_id,
        contact_id: contactId,
        pipeline_id: pipelineId,
        stage_id: stageId,
        title,
        value: Number(payload.value) || 0,
        source: "webhook",
      })
      .select("id")
      .single();
    if (error) return { ok: false, error: error.message };
    return { ok: true, result: { deal_id: data.id } };
  }

  return { ok: true, result: { acknowledged: true } };
}
