import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt } from "@/lib/whatsapp/encryption";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";
import { findActiveAttributionForContact } from "./attribution";
import { buildMetaCapiPayload, sendMetaCapiEvent } from "./capi";
import {
  CRM_MILESTONE_CATALOG,
  normalizeMetaAdsConfig,
  type CrmMilestone,
  type MetaAdsConfig,
  type MetaMessagingEventName,
} from "./types";

const MAX_ATTEMPTS = 5;

export interface IntegrationRow {
  id: string;
  account_id: string;
  provider: string;
  status: string;
  event_sharing_enabled: boolean;
  encrypted_access_token: string | null;
  config: Record<string, unknown> | null;
}

export interface VerifiedPaymentEvidence {
  transactionId: string;
  amount: number;
  currency: string;
  verifiedAt?: string;
}

export interface RecordConversionInput {
  admin: SupabaseClient;
  accountId: string;
  milestone: CrmMilestone;
  contactId: string;
  conversationId?: string | null;
  dealId?: string | null;
  appointmentId?: string | null;
  dealValue?: number | null;
  currency?: string | null;
  verifiedPayment?: VerifiedPaymentEvidence | null;
  overrideEventName?: MetaMessagingEventName | null;
  eventTime?: Date;
}

export interface RecordConversionResult {
  queued: boolean;
  delivered: boolean;
  reason: string;
  eventId?: string;
}

function buildCanonicalEventId(
  accountId: string,
  idempotencyKey: string,
): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${accountId}:${idempotencyKey}`)
    .digest("hex")
    .slice(0, 24);
  return `nedvix_${hash}`;
}

/**
 * Canonical business-outcome deduplication key:
 * - Qualification / lead-stage milestones share one canonical key per
 *   (attribution, deal/contact) so AI goals, rules, manual Drag-and-Drop,
 *   and calendar confirmations cannot emit duplicate qualification events.
 * - Verified purchases use their independent verified transactionId so
 *   separate legitimate purchases remain independent.
 */
function buildIdempotencyKey(params: {
  milestone: CrmMilestone;
  metaEventName: MetaMessagingEventName;
  attributionId: string;
  contactId: string;
  dealId?: string | null;
  verifiedPayment?: VerifiedPaymentEvidence | null;
}): string {
  const {
    metaEventName,
    attributionId,
    contactId,
    dealId,
    verifiedPayment,
  } = params;
  if (metaEventName === "Purchase" && verifiedPayment?.transactionId) {
    return `purchase:${verifiedPayment.transactionId.trim()}`;
  }
  return `qualification:${attributionId}:${dealId ?? contactId}`;
}

function computeNextRetryAt(attempts: number, now: Date): string {
  const backoffSeconds = Math.min(3600, Math.pow(2, attempts) * 60);
  return new Date(now.getTime() + backoffSeconds * 1000).toISOString();
}

async function loadActiveMetaIntegration(
  admin: SupabaseClient,
  accountId: string,
): Promise<{
  row: IntegrationRow;
  config: MetaAdsConfig;
  accessToken: string;
} | null> {
  const { data, error } = await admin
    .from("organization_integrations")
    .select(
      "id, account_id, provider, status, event_sharing_enabled, encrypted_access_token, config",
    )
    .eq("account_id", accountId)
    .eq("provider", "meta_ads")
    .maybeSingle();

  if (error || !data) return null;
  const row = data as IntegrationRow;
  if (row.status !== "connected" || !row.event_sharing_enabled) return null;
  if (!row.encrypted_access_token) return null;

  const config = normalizeMetaAdsConfig(row.config);
  if (!config.consent_confirmed || !config.waba_id || !config.dataset_id) {
    return null;
  }

  try {
    const accessToken = decrypt(row.encrypted_access_token);
    if (!accessToken) return null;
    return { row, config, accessToken };
  } catch {
    await admin
      .from("organization_integrations")
      .update({
        status: "action_required",
        last_error: "Stored Meta credentials could not be decrypted.",
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id);
    return null;
  }
}

/**
 * Safely records and delivers a Meta Business Messaging conversion event.
 * Never throws; never blocks CRM operations when Meta or DB fails.
 */
export async function recordAndDeliverMetaConversion(
  input: RecordConversionInput,
): Promise<RecordConversionResult> {
  const {
    admin,
    accountId,
    milestone,
    contactId,
    conversationId = null,
    dealId = null,
    appointmentId = null,
    verifiedPayment = null,
    overrideEventName = null,
    eventTime = new Date(),
  } = input;

  try {
    const integration = await loadActiveMetaIntegration(admin, accountId);
    if (!integration) {
      return {
        queued: false,
        delivered: false,
        reason: "INTEGRATION_INACTIVE_OR_DISABLED",
      };
    }

    const { row, config, accessToken } = integration;
    if (!config.enabled_milestones[milestone]) {
      return { queued: false, delivered: false, reason: "MILESTONE_DISABLED" };
    }

    const activeOrg = await isAccountActiveForBackground(accountId);
    if (!activeOrg) {
      return { queued: false, delivered: false, reason: "ORGANIZATION_RESTRICTED" };
    }

    const attribution = await findActiveAttributionForContact({
      admin,
      accountId,
      contactId,
      asOf: eventTime,
      attributionWindowDays: config.attribution_window_days,
    });

    if (!attribution || !attribution.ctwa_clid) {
      return {
        queued: false,
        delivered: false,
        reason: "NO_ACTIVE_CTWA_ATTRIBUTION",
      };
    }

    const spec = CRM_MILESTONE_CATALOG[milestone];
    const metaEventName: MetaMessagingEventName =
      overrideEventName ?? spec.metaEventName;
    let customData: { currency: string; value: string } | undefined;

    if (metaEventName === "Purchase" || spec.requiresVerifiedValue) {
      const txId = verifiedPayment?.transactionId?.trim() ?? "";
      const numericVal = Number(verifiedPayment?.amount);
      const cleanCurrency =
        typeof verifiedPayment?.currency === "string"
          ? verifiedPayment.currency.trim().toUpperCase()
          : "";
      const hasVerifiedPayment =
        txId.length > 0 &&
        Number.isFinite(numericVal) &&
        numericVal > 0 &&
        /^[A-Z]{3}$/.test(cleanCurrency);

      if (!hasVerifiedPayment) {
        // Never use deals.value alone as proof of payment, and never
        // automatically downgrade an invalid Purchase into QualifiedLead.
        return {
          queued: false,
          delivered: false,
          reason: "VERIFIED_PAYMENT_REQUIRED",
        };
      }

      customData = {
        currency: cleanCurrency,
        value: numericVal.toFixed(2),
      };
    }

    const idempotencyKey = buildIdempotencyKey({
      milestone,
      metaEventName,
      attributionId: attribution.id,
      contactId,
      dealId,
      verifiedPayment,
    });
    const eventId = buildCanonicalEventId(accountId, idempotencyKey);

    const { data: inserted, error: insertErr } = await admin
      .from("integration_conversion_events")
      .upsert(
        {
          account_id: accountId,
          provider: "meta_ads",
          attribution_id: attribution.id,
          contact_id: contactId,
          conversation_id: conversationId ?? attribution.conversation_id,
          deal_id: dealId ?? attribution.deal_id,
          appointment_id: appointmentId,
          crm_milestone: milestone,
          meta_event_name: metaEventName,
          event_id: eventId,
          idempotency_key: idempotencyKey,
          event_time: eventTime.toISOString(),
          status: "pending",
          payload_summary: {
            source_id: attribution.source_id,
            has_custom_value: Boolean(customData),
          },
        },
        {
          onConflict: "account_id,provider,idempotency_key",
          ignoreDuplicates: true,
        },
      )
      .select("id")
      .maybeSingle();

    if (insertErr) {
      return {
        queued: false,
        delivered: false,
        reason: insertErr.message,
      };
    }

    if (!inserted) {
      return {
        queued: false,
        delivered: false,
        reason: "DUPLICATE_PREVENTED",
        eventId,
      };
    }

    const payload = buildMetaCapiPayload({
      wabaId: config.waba_id,
      ctwaClid: attribution.ctwa_clid,
      eventName: metaEventName,
      eventTimeUnix: Math.floor(eventTime.getTime() / 1000),
      eventId,
      testEventCode: config.test_event_code || undefined,
      customData,
    });

    const result = await sendMetaCapiEvent({
      accessToken,
      datasetId: config.dataset_id,
      payload,
    });

    const nowIso = new Date().toISOString();
    if (result.ok) {
      await Promise.all([
        admin
          .from("integration_conversion_events")
          .update({
            status:
              (result.eventsReceived ?? 0) > 0 ? "accepted" : "sent",
            attempts: 1,
            sent_at: nowIso,
            meta_events_received: result.eventsReceived ?? null,
            meta_fbtrace_id: result.fbtraceId ?? null,
            last_error: null,
            updated_at: nowIso,
          })
          .eq("id", inserted.id),
        admin
          .from("organization_integrations")
          .update({
            last_successful_event_at: nowIso,
            last_error: null,
            updated_at: nowIso,
          })
          .eq("id", row.id),
      ]);
      return { queued: true, delivered: true, reason: "DELIVERED", eventId };
    }

    const nextStatus = result.retryable ? "retry_scheduled" : "failed";
    await admin
      .from("integration_conversion_events")
      .update({
        status: nextStatus,
        attempts: 1,
        next_retry_at: result.retryable
          ? computeNextRetryAt(1, new Date())
          : null,
        last_error: result.error ?? "Meta delivery failed",
        updated_at: nowIso,
      })
      .eq("id", inserted.id);

    if (result.authInvalid) {
      await admin
        .from("organization_integrations")
        .update({
          status: "action_required",
          last_error: result.error ?? "Meta token expired or missing permissions",
          updated_at: nowIso,
        })
        .eq("id", row.id);
    }

    return {
      queued: true,
      delivered: false,
      reason: result.error ?? "DELIVERY_FAILED",
      eventId,
    };
  } catch (err) {
    console.warn("[meta-ads] recordAndDeliverMetaConversion failed:", err);
    return {
      queued: false,
      delivered: false,
      reason: err instanceof Error ? err.message : "UNEXPECTED_ERROR",
    };
  }
}

/**
 * Delivers a specific queued/failed conversion event row by ID (used by cron
 * retries and manual admin retry from the Conversion Activity Log).
 */
export async function deliverQueuedMetaEventById(
  admin: SupabaseClient,
  eventRowId: string,
  now = new Date(),
): Promise<{ delivered: boolean; status: string; error?: string }> {
  const { data: ev, error: evErr } = await admin
    .from("integration_conversion_events")
    .select(
      "id, account_id, attribution_id, deal_id, crm_milestone, meta_event_name, event_id, event_time, attempts, status",
    )
    .eq("id", eventRowId)
    .maybeSingle();

  if (evErr || !ev) {
    return { delivered: false, status: "not_found", error: "Event not found" };
  }

  const integration = await loadActiveMetaIntegration(admin, ev.account_id);
  if (!integration) {
    await admin
      .from("integration_conversion_events")
      .update({
        status: "skipped",
        last_error: "Integration disconnected or event sharing disabled.",
        updated_at: now.toISOString(),
      })
      .eq("id", ev.id);
    return { delivered: false, status: "skipped" };
  }

  const activeOrg = await isAccountActiveForBackground(ev.account_id);
  if (!activeOrg) {
    return { delivered: false, status: "skipped" };
  }

  const { data: attr } = ev.attribution_id
    ? await admin
        .from("whatsapp_ad_attributions")
        .select("ctwa_clid, expires_at")
        .eq("id", ev.attribution_id)
        .eq("account_id", ev.account_id)
        .maybeSingle()
    : { data: null };

  if (!attr?.ctwa_clid || new Date(attr.expires_at) < now) {
    await admin
      .from("integration_conversion_events")
      .update({
        status: "skipped",
        last_error: "Attribution expired or missing ctwa_clid.",
        updated_at: now.toISOString(),
      })
      .eq("id", ev.id);
    return { delivered: false, status: "skipped" };
  }

  let customData: { currency: string; value: string } | undefined;
  if (ev.meta_event_name === "Purchase" && ev.deal_id) {
    const { data: deal } = await admin
      .from("deals")
      .select("value, currency")
      .eq("id", ev.deal_id)
      .eq("account_id", ev.account_id)
      .maybeSingle();
    if (
      deal &&
      Number(deal.value) > 0 &&
      typeof deal.currency === "string" &&
      /^[A-Z]{3}$/.test(deal.currency.trim().toUpperCase())
    ) {
      customData = {
        currency: deal.currency.trim().toUpperCase(),
        value: Number(deal.value).toFixed(2),
      };
    }
  }

  const payload = buildMetaCapiPayload({
    wabaId: integration.config.waba_id,
    ctwaClid: attr.ctwa_clid,
    eventName: ev.meta_event_name as MetaMessagingEventName,
    eventTimeUnix: Math.floor(new Date(ev.event_time).getTime() / 1000),
    eventId: ev.event_id,
    testEventCode: integration.config.test_event_code || undefined,
    customData,
  });

  const nextAttempts = (ev.attempts ?? 0) + 1;
  const result = await sendMetaCapiEvent({
    accessToken: integration.accessToken,
    datasetId: integration.config.dataset_id,
    payload,
  });

  const nowIso = now.toISOString();
  if (result.ok) {
    const nextStatus = (result.eventsReceived ?? 0) > 0 ? "accepted" : "sent";
    await Promise.all([
      admin
        .from("integration_conversion_events")
        .update({
          status: nextStatus,
          attempts: nextAttempts,
          sent_at: nowIso,
          next_retry_at: null,
          meta_events_received: result.eventsReceived ?? null,
          meta_fbtrace_id: result.fbtraceId ?? null,
          last_error: null,
          updated_at: nowIso,
        })
        .eq("id", ev.id),
      admin
        .from("organization_integrations")
        .update({
          last_successful_event_at: nowIso,
          last_error: null,
          updated_at: nowIso,
        })
        .eq("id", integration.row.id),
    ]);
    return { delivered: true, status: nextStatus };
  }

  const canRetry = result.retryable && nextAttempts < MAX_ATTEMPTS;
  const finalStatus = canRetry ? "retry_scheduled" : "failed";
  await admin
    .from("integration_conversion_events")
    .update({
      status: finalStatus,
      attempts: nextAttempts,
      next_retry_at: canRetry ? computeNextRetryAt(nextAttempts, now) : null,
      last_error: result.error ?? "Meta delivery failed",
      updated_at: nowIso,
    })
    .eq("id", ev.id);

  if (result.authInvalid) {
    await admin
      .from("organization_integrations")
      .update({
        status: "action_required",
        last_error: result.error ?? "Meta token expired or missing permissions",
        updated_at: nowIso,
      })
      .eq("id", integration.row.id);
  }

  return { delivered: false, status: finalStatus, error: result.error };
}

/**
 * Bounded sweep for pending/retryable Meta conversion events.
 * Reused by existing scheduled cron without adding continuous polling.
 */
export async function processPendingMetaConversionEvents(
  admin: SupabaseClient,
  now = new Date(),
): Promise<{ processed: number; delivered: number }> {
  const { data, error } = await admin
    .from("integration_conversion_events")
    .select("id")
    .eq("provider", "meta_ads")
    .in("status", ["pending", "retry_scheduled"])
    .or(`next_retry_at.is.null,next_retry_at.lte.${now.toISOString()}`)
    .order("created_at", { ascending: true })
    .limit(25);

  if (error || !data || data.length === 0) {
    return { processed: 0, delivered: 0 };
  }

  let delivered = 0;
  for (const row of data) {
    const res = await deliverQueuedMetaEventById(admin, row.id, now);
    if (res.delivered) delivered += 1;
  }

  return { processed: data.length, delivered };
}
