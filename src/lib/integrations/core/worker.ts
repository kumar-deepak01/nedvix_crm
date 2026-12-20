import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";
import { syncRecordToGoogleSheet } from "@/lib/integrations/google-sheets/service";
import { deliverIntegrationWebhook } from "@/lib/integrations/custom-webhooks/service";
import { uploadGoogleAdsClickConversion } from "@/lib/integrations/google-ads/service";
import { dispatchScheduledAiVoiceCall } from "@/lib/integrations/ai-voice/service";

const MAX_ATTEMPTS = 5;

export interface IntegrationActionLogRow {
  id: string;
  account_id: string;
  provider: string;
  event_type: string;
  action_type: string;
  entity_id: string | null;
  idempotency_key: string;
  status: string;
  attempts: number;
  scheduled_at: string | null;
  next_retry_at: string | null;
  locked_by?: string | null;
  payload: Record<string, unknown> | null;
}

function isPermanentIntegrationError(err: string | undefined): boolean {
  if (!err) return false;
  const upper = err.toUpperCase();
  if (
    upper.includes("HTTP 400") ||
    upper.includes("HTTP 401") ||
    upper.includes("HTTP 403") ||
    upper.includes("HTTP 404") ||
    upper.includes("HTTP 422") ||
    upper.includes("ORGANIZATION_RESTRICTED") ||
    upper.includes("INTEGRATION INACTIVE") ||
    upper.includes("NOT CONFIGURED") ||
    upper.includes("INCOMPLETE") ||
    upper.includes("CONSENT") ||
    upper.includes("DO_NOT_CALL") ||
    upper.includes("UNSAFE") ||
    upper.includes("SSRF")
  ) {
    return true;
  }
  return false;
}

export async function executeIntegrationActionLog(
  admin: SupabaseClient,
  row: IntegrationActionLogRow,
  now = new Date(),
): Promise<"success" | "retry_scheduled" | "skipped" | "failed"> {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const attempts = (row.attempts ?? 0) + 1;
  const nowIso = now.toISOString();

  const finish = async (
    status: "success" | "retry_scheduled" | "skipped" | "failed",
    extra?: { nextRetryAt?: Date; error?: string },
  ) => {
    let q = admin
      .from("integration_action_logs")
      .update({
        status,
        attempts,
        locked_at: null,
        locked_by: null,
        next_retry_at: extra?.nextRetryAt ? extra.nextRetryAt.toISOString() : null,
        last_error: extra?.error ? extra.error.slice(0, 500) : null,
        updated_at: nowIso,
      })
      .eq("id", row.id)
      .eq("status", "processing");
    if (row.locked_by) {
      q = q.eq("locked_by", row.locked_by);
    }
    await q;
    return status;
  };

  if (!(await isAccountActiveForBackground(row.account_id))) {
    return finish("skipped", { error: "ORGANIZATION_RESTRICTED" });
  }

  try {
    if (row.action_type === "ai_voice_call") {
      const res = await dispatchScheduledAiVoiceCall({
        admin,
        accountId: row.account_id,
        payload,
        now,
      });
      if (res.outcome === "success") return finish("success");
      if (res.outcome === "skipped") return finish("skipped", { error: res.error });
      if (res.outcome === "defer" && res.nextRetryAt) {
        let deferQuery = admin
          .from("integration_action_logs")
          .update({
            status: "retry_scheduled",
            locked_at: null,
            locked_by: null,
            next_retry_at: res.nextRetryAt.toISOString(),
            last_error: "Deferred outside calling hours",
            updated_at: nowIso,
          })
          .eq("id", row.id)
          .eq("status", "processing");
        if (row.locked_by) {
          deferQuery = deferQuery.eq("locked_by", row.locked_by);
        }
        await deferQuery;
        return "retry_scheduled";
      }
      // Never blindly retry non-idempotent/timed-out voice calls
      return finish("failed", { error: res.error ?? "CALL_FAILED" });
    }

    if (row.action_type === "google_sheets_sync") {
      const res = await syncRecordToGoogleSheet({
        admin,
        accountId: row.account_id,
        entityType: payload.entityType === "deal" ? "deal" : "contact",
        entityId: String(payload.entityId ?? row.entity_id ?? ""),
        record: (payload.record ?? {}) as Record<string, unknown>,
        triggerEvent: String(payload.triggerEvent ?? row.event_type),
      });
      if (res.ok) return finish(res.action === "skipped" ? "skipped" : "success");
      if (attempts >= MAX_ATTEMPTS || isPermanentIntegrationError(res.error)) {
        return finish("failed", { error: res.error });
      }
      const backoffMs = Math.min(60, 2 ** attempts) * 60_000;
      return finish("retry_scheduled", {
        nextRetryAt: new Date(now.getTime() + backoffMs),
        error: res.error,
      });
    }

    if (row.action_type === "outbound_webhook") {
      const provider = row.provider === "make" ? "make" : "custom_webhooks";
      const res = await deliverIntegrationWebhook({
        admin,
        accountId: row.account_id,
        provider,
        eventType: row.event_type,
        entityId: String(row.entity_id ?? ""),
        idempotencyKey: row.idempotency_key,
        payload,
      });
      if (res.delivered) return finish("success");
      if (
        attempts >= MAX_ATTEMPTS ||
        (res.status >= 400 && res.status < 500 && res.status !== 429) ||
        isPermanentIntegrationError(res.error)
      ) {
        return finish("failed", { error: res.error ?? `HTTP ${res.status}` });
      }
      const backoffMs = Math.min(60, 2 ** attempts) * 60_000;
      return finish("retry_scheduled", {
        nextRetryAt: new Date(now.getTime() + backoffMs),
        error: res.error ?? `HTTP ${res.status}`,
      });
    }

    if (row.action_type === "google_ads_conversion") {
      const res = await uploadGoogleAdsClickConversion({
        admin,
        accountId: row.account_id,
        contactId: String(payload.contactId ?? row.entity_id ?? ""),
        milestone: String(payload.milestone ?? row.event_type),
        conversionValue:
          typeof payload.conversionValue === "number" ? payload.conversionValue : undefined,
        currencyCode:
          typeof payload.currencyCode === "string" ? payload.currencyCode : undefined,
        orderId:
          typeof payload.orderId === "string"
            ? payload.orderId
            : String(row.entity_id ?? row.id),
        eventTime: payload.eventTime ? new Date(String(payload.eventTime)) : now,
      });
      if (res.delivered) return finish("success");
      if (
        res.reason === "INTEGRATION_INACTIVE" ||
        res.reason === "NO_GOOGLE_ATTRIBUTION" ||
        res.reason === "CONVERSION_ACTION_NOT_MAPPED"
      ) {
        return finish("skipped", { error: res.reason });
      }
      if (attempts >= MAX_ATTEMPTS || isPermanentIntegrationError(res.reason)) {
        return finish("failed", { error: res.reason });
      }
      const backoffMs = Math.min(60, 2 ** attempts) * 60_000;
      return finish("retry_scheduled", {
        nextRetryAt: new Date(now.getTime() + backoffMs),
        error: res.reason,
      });
    }

    if (row.action_type === "integration_automation") {
      if (row.provider === "google_sheets") {
        const res = await syncRecordToGoogleSheet({
          admin,
          accountId: row.account_id,
          entityType: payload.entityType === "deal" ? "deal" : "contact",
          entityId: String(payload.entityId ?? row.entity_id ?? ""),
          record: (payload.record ?? {}) as Record<string, unknown>,
          triggerEvent: row.event_type,
        });
        if (res.ok) return finish(res.action === "skipped" ? "skipped" : "success");
        if (attempts >= MAX_ATTEMPTS || isPermanentIntegrationError(res.error)) {
          return finish("failed", { error: res.error });
        }
        return finish("retry_scheduled", {
          nextRetryAt: new Date(now.getTime() + Math.min(60, 2 ** attempts) * 60_000),
          error: res.error,
        });
      }

      if (row.provider === "custom_webhooks" || row.provider === "make") {
        const res = await deliverIntegrationWebhook({
          admin,
          accountId: row.account_id,
          provider: row.provider,
          eventType: row.event_type,
          entityId: String(row.entity_id ?? ""),
          idempotencyKey: `${row.idempotency_key}:exec`,
          payload: {
            event: row.event_type,
            automation_rule: payload.rule_name ?? null,
            action: payload.action ?? null,
            data: (payload.record ?? {}) as Record<string, unknown>,
          },
        });
        if (res.delivered) return finish("success");
        if (attempts >= MAX_ATTEMPTS || isPermanentIntegrationError(res.error)) {
          return finish("failed", { error: res.error });
        }
        return finish("retry_scheduled", {
          nextRetryAt: new Date(now.getTime() + Math.min(60, 2 ** attempts) * 60_000),
          error: res.error,
        });
      }

      if (row.provider === "google_ads") {
        const res = await uploadGoogleAdsClickConversion({
          admin,
          accountId: row.account_id,
          contactId: String(payload.contactId ?? row.entity_id ?? ""),
          milestone: String(payload.action ?? row.event_type),
          orderId: String(row.entity_id ?? row.id),
          eventTime: now,
        });
        return finish(res.delivered ? "success" : "skipped", { error: res.reason });
      }

      return finish("skipped", { error: `UNSUPPORTED_AUTOMATION_PROVIDER_${row.provider}` });
    }

    return finish("skipped", { error: `UNKNOWN_ACTION_TYPE_${row.action_type}` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "WORKER_EXCEPTION";
    if (attempts >= MAX_ATTEMPTS || row.action_type === "ai_voice_call") {
      return finish("failed", { error: msg });
    }
    return finish("retry_scheduled", {
      nextRetryAt: new Date(now.getTime() + Math.min(60, 2 ** attempts) * 60_000),
      error: msg,
    });
  }
}

/**
 * Atomically claims due `integration_action_logs` jobs and processes them
 * with bounded concurrency and stale-lease recovery.
 */
export async function processIntegrationActionLogs(
  admin: SupabaseClient,
  now = new Date(),
  limit = 25,
): Promise<{
  claimed: number;
  succeeded: number;
  retried: number;
  skipped: number;
  failed: number;
}> {
  const workerId = `cron-${crypto.randomBytes(4).toString("hex")}`;
  const { data: rows, error } = await admin.rpc("claim_integration_action_logs", {
    p_limit: limit,
    p_lock_seconds: 120,
    p_worker_id: workerId,
  });

  if (error || !Array.isArray(rows) || rows.length === 0) {
    return { claimed: 0, succeeded: 0, retried: 0, skipped: 0, failed: 0 };
  }

  let succeeded = 0;
  let retried = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of rows as IntegrationActionLogRow[]) {
    const outcome = await executeIntegrationActionLog(admin, row, now);
    if (outcome === "success") succeeded += 1;
    else if (outcome === "retry_scheduled") retried += 1;
    else if (outcome === "skipped") skipped += 1;
    else failed += 1;
  }

  return {
    claimed: rows.length,
    succeeded,
    retried,
    skipped,
    failed,
  };
}
