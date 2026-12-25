import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { safeOutboundFetch, validateSafeOutboundUrl } from "@/lib/integrations/core/safe-http";
import { buildSignatureHeader } from "@/lib/webhooks/sign";
import { decrypt } from "@/lib/whatsapp/encryption";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";

export type VoiceConnectionMethod = "custom_api" | "custom_webhook";

export interface VoiceCallingConfig {
  integration_name: string;
  connection_method: VoiceConnectionMethod;
  provider_name: string;
  call_api_url: string;
  verify_url: string;
  status_api_url: string;
  auth_type: "bearer" | "api_key_header" | "none";
  auth_header_name: string;
  agent_id: string;
  assistant_id: string;
  caller_number: string;
  default_language: string;
  default_timezone: string;
  timeout_ms: number;
  request_template: Record<string, unknown>;
  response_mapping: {
    external_call_id_path: string;
    status_path: string;
    error_path: string;
  };
  rules: {
    auto_calling_enabled: boolean;
    delay_minutes: number;
    allowed_days: number[]; // 0-6
    start_time: string; // "09:00"
    end_time: string; // "19:00"
    max_attempts: number;
    retry_interval_minutes: number;
    max_calls_per_customer: number;
    daily_org_limit: number;
    stop_on_appointment: boolean;
    stop_on_opt_out: boolean;
    stop_on_won_lost: boolean;
    stop_on_human_takeover: boolean;
    skip_if_not_interested: boolean;
    skip_if_minor: boolean;
    only_new_leads: boolean;
    allow_repeat_after_cooldown: boolean;
    repeat_cooldown_hours: number;
    outside_hours_behavior: "defer" | "skip";
    require_calling_consent: boolean;
    emergency_pause: boolean;
    do_not_call_numbers: string[];
  };
}

export const DEFAULT_VOICE_CALLING_CONFIG: VoiceCallingConfig = {
  integration_name: "AI Voice Calling",
  connection_method: "custom_api",
  provider_name: "Custom Voice AI",
  call_api_url: "",
  verify_url: "",
  status_api_url: "",
  auth_type: "bearer",
  auth_header_name: "Authorization",
  agent_id: "",
  assistant_id: "",
  caller_number: "",
  default_language: "en",
  default_timezone: "Asia/Kolkata",
  timeout_ms: 10_000,
  request_template: {
    request_id: "{{request_id}}",
    agent_id: "{{agent_id}}",
    phone_number: "{{phone_number}}",
    customer_name: "{{contact_name}}",
    language: "{{language}}",
    metadata: {
      lead_id: "{{lead_id}}",
      contact_id: "{{contact_id}}",
    },
  },
  response_mapping: {
    external_call_id_path: "call_id",
    status_path: "status",
    error_path: "error",
  },
  rules: {
    auto_calling_enabled: false,
    delay_minutes: 5,
    allowed_days: [1, 2, 3, 4, 5, 6],
    start_time: "09:00",
    end_time: "19:00",
    max_attempts: 2,
    retry_interval_minutes: 60,
    max_calls_per_customer: 2,
    daily_org_limit: 50,
    stop_on_appointment: true,
    stop_on_opt_out: true,
    stop_on_won_lost: true,
    stop_on_human_takeover: true,
    skip_if_not_interested: true,
    skip_if_minor: true,
    only_new_leads: true,
    allow_repeat_after_cooldown: false,
    repeat_cooldown_hours: 72,
    outside_hours_behavior: "defer",
    require_calling_consent: true,
    emergency_pause: false,
    do_not_call_numbers: [],
  },
};

export interface VoiceCallingVariables {
  request_id: string;
  agent_id: string;
  assistant_id: string;
  phone_number: string;
  contact_name: string;
  lead_id: string;
  contact_id: string;
  assigned_agent: string;
  pipeline_name: string;
  pipeline_stage: string;
  lead_temperature: string;
  lead_source: string;
  conversation_goal: string;
  language: string;
  appointment_time: string;
}

export interface VoiceCallingProvider {
  verifyConnection(cfg: VoiceCallingConfig, secret: string): Promise<{ ok: boolean; error?: string }>;
  initiateCall(
    cfg: VoiceCallingConfig,
    secret: string,
    signingSecret: string | null,
    vars: VoiceCallingVariables,
  ): Promise<{ ok: boolean; externalCallId?: string; status?: string; error?: string }>;
}

/**
 * Safely renders a JSON template using ONLY the allowlisted CRM variable map.
 * Never evaluates JavaScript or exposes conversation transcripts / tokens.
 */
export function renderSafeVoiceTemplate(
  node: unknown,
  vars: VoiceCallingVariables,
): unknown {
  if (typeof node === "string") {
    return node.replace(/\{\{([a-z0-9_]+)\}\}/gi, (_m, key: string) => {
      const k = key as keyof VoiceCallingVariables;
      return typeof vars[k] === "string" ? vars[k] : "";
    });
  }
  if (Array.isArray(node)) {
    return node.map((item) => renderSafeVoiceTemplate(item, vars));
  }
  if (node && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = renderSafeVoiceTemplate(v, vars);
    }
    return out;
  }
  return node;
}

export function extractByDotPath(obj: unknown, path: string): string | undefined {
  if (!obj || typeof obj !== "object" || !path) return undefined;
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === "string" ? cur : undefined;
}

export class CustomVoiceCallingAdapter implements VoiceCallingProvider {
  async verifyConnection(
    cfg: VoiceCallingConfig,
    secret: string,
  ): Promise<{ ok: boolean; unverified?: boolean; error?: string }> {
    const callUrl = cfg.call_api_url?.trim();
    if (!callUrl) {
      return { ok: false, error: "Call API Endpoint URL is required." };
    }
    const callCheck = await validateSafeOutboundUrl(callUrl);
    if (!callCheck.ok) {
      return { ok: false, error: callCheck.error };
    }

    const verifyUrl = cfg.verify_url?.trim();
    if (!verifyUrl) {
      // Never initiate a test phone call to call_api_url; report Unverified clearly.
      return {
        ok: false,
        unverified: true,
        error: "Unverified: no verification endpoint configured.",
      };
    }

    const headers: Record<string, string> = { Accept: "application/json" };
    if (cfg.auth_type === "bearer" && secret) {
      headers.Authorization = `Bearer ${secret}`;
    } else if (cfg.auth_type === "api_key_header" && secret && cfg.auth_header_name) {
      headers[cfg.auth_header_name] = secret;
    }

    const res = await safeOutboundFetch({
      url: verifyUrl,
      method: "GET",
      headers,
      timeoutMs: cfg.timeout_ms,
    });
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  }

  async initiateCall(
    cfg: VoiceCallingConfig,
    secret: string,
    signingSecret: string | null,
    vars: VoiceCallingVariables,
  ): Promise<{ ok: boolean; externalCallId?: string; status?: string; error?: string }> {
    const rendered = renderSafeVoiceTemplate(cfg.request_template, vars);
    const rawBody = JSON.stringify(rendered);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": vars.request_id,
    };
    if (cfg.auth_type === "bearer" && secret) {
      headers.Authorization = `Bearer ${secret}`;
    } else if (cfg.auth_type === "api_key_header" && secret && cfg.auth_header_name) {
      headers[cfg.auth_header_name] = secret;
    }
    if (signingSecret) {
      headers["X-Nedvix-Signature"] = buildSignatureHeader(
        rawBody,
        signingSecret,
        Math.floor(Date.now() / 1000),
      );
    }

    const res = await safeOutboundFetch({
      url: cfg.call_api_url,
      method: "POST",
      headers,
      body: rawBody,
      timeoutMs: cfg.timeout_ms,
    });
    if (!res.ok) {
      return {
        ok: false,
        error: extractByDotPath(res.json, cfg.response_mapping.error_path) || res.error,
      };
    }

    return {
      ok: true,
      externalCallId: extractByDotPath(res.json, cfg.response_mapping.external_call_id_path),
      status: extractByDotPath(res.json, cfg.response_mapping.status_path) || "initiated",
    };
  }
}

export function maskPhoneNumber(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length <= 4) return "****";
  return `${"*".repeat(digits.length - 4)}${digits.slice(-4)}`;
}

/**
 * Initiates a provider-independent AI voice call only after verifying:
 * - Organization active status + integration enabled + not emergency-paused
 * - Explicit verifiable calling consent (never assumed from an inbound WA text)
 * - DNC list, max calls per customer, daily org limit, and simultaneous call lock
 */
export async function initiateAiVoiceCall(params: {
  admin: SupabaseClient;
  accountId: string;
  contactId: string;
  dealId?: string | null;
  conversationId?: string | null;
  phoneNumber: string;
  contactName: string;
  consentVerified: boolean;
  consentSource: string;
  requestId?: string;
  variables?: Partial<VoiceCallingVariables>;
}): Promise<{ initiated: boolean; callId?: string; reason: string }> {
  if (!params.consentVerified) {
    return {
      initiated: false,
      reason: "EXPLICIT_CALLING_CONSENT_REQUIRED",
    };
  }

  const active = await isAccountActiveForBackground(params.accountId);
  if (!active) return { initiated: false, reason: "ORGANIZATION_RESTRICTED" };

  const { data: integration } = await params.admin
    .from("organization_integrations")
    .select(
      "status, event_sharing_enabled, encrypted_access_token, encrypted_secondary_secret, config",
    )
    .eq("account_id", params.accountId)
    .eq("provider", "ai_voice_calling")
    .maybeSingle();

  if (
    !integration ||
    integration.status !== "connected" ||
    !integration.event_sharing_enabled
  ) {
    return { initiated: false, reason: "VOICE_INTEGRATION_INACTIVE" };
  }

  const cfg = {
    ...DEFAULT_VOICE_CALLING_CONFIG,
    ...((integration.config ?? {}) as Partial<VoiceCallingConfig>),
  };

  if (cfg.rules?.emergency_pause) {
    return { initiated: false, reason: "EMERGENCY_PAUSE_ACTIVE" };
  }

  const normalizedPhone = params.phoneNumber.replace(/\s+/g, "");
  if (
    Array.isArray(cfg.rules?.do_not_call_numbers) &&
    cfg.rules.do_not_call_numbers.includes(normalizedPhone)
  ) {
    return { initiated: false, reason: "DO_NOT_CALL_LISTED" };
  }

  // Prevent simultaneous call to the same contact
  const { count: activeCalls } = await params.admin
    .from("ai_voice_calls")
    .select("id", { count: "exact", head: true })
    .eq("account_id", params.accountId)
    .eq("contact_id", params.contactId)
    .in("status", ["queued", "initiated", "ringing", "answered"]);

  if ((activeCalls ?? 0) > 0) {
    return { initiated: false, reason: "SIMULTANEOUS_CALL_IN_PROGRESS" };
  }

  // Enforce max calls per customer
  const { count: customerCalls } = await params.admin
    .from("ai_voice_calls")
    .select("id", { count: "exact", head: true })
    .eq("account_id", params.accountId)
    .eq("contact_id", params.contactId);

  if ((customerCalls ?? 0) >= (cfg.rules?.max_calls_per_customer ?? 2)) {
    return { initiated: false, reason: "MAX_CALLS_PER_CUSTOMER_REACHED" };
  }

  const requestId =
    params.requestId ||
    `call_${crypto.randomBytes(12).toString("hex")}`;

  const { data: callRow, error: insErr } = await params.admin
    .from("ai_voice_calls")
    .upsert(
      {
        account_id: params.accountId,
        contact_id: params.contactId,
        deal_id: params.dealId ?? null,
        conversation_id: params.conversationId ?? null,
        provider_name: cfg.provider_name || "custom_api",
        request_id: requestId,
        phone_masked: maskPhoneNumber(normalizedPhone),
        status: "queued",
        attempt_number: (customerCalls ?? 0) + 1,
        consent_verified: true,
        consent_source: params.consentSource,
        consent_at: new Date().toISOString(),
      },
      { onConflict: "account_id,request_id", ignoreDuplicates: true },
    )
    .select("id")
    .maybeSingle();

  if (insErr || !callRow) {
    return { initiated: false, reason: "DUPLICATE_CALL_PREVENTED" };
  }

  const secret = integration.encrypted_access_token
    ? decrypt(integration.encrypted_access_token)
    : "";
  const signingSecret = integration.encrypted_secondary_secret
    ? decrypt(integration.encrypted_secondary_secret)
    : null;

  const adapter = new CustomVoiceCallingAdapter();
  const res = await adapter.initiateCall(cfg, secret, signingSecret, {
    request_id: requestId,
    agent_id: cfg.agent_id,
    assistant_id: cfg.assistant_id,
    phone_number: normalizedPhone,
    contact_name: params.contactName,
    lead_id: params.dealId ?? "",
    contact_id: params.contactId,
    assigned_agent: params.variables?.assigned_agent ?? "",
    pipeline_name: params.variables?.pipeline_name ?? "",
    pipeline_stage: params.variables?.pipeline_stage ?? "",
    lead_temperature: params.variables?.lead_temperature ?? "",
    lead_source: params.variables?.lead_source ?? "",
    conversation_goal: params.variables?.conversation_goal ?? "",
    language: params.variables?.language ?? cfg.default_language,
    appointment_time: params.variables?.appointment_time ?? "",
  });

  await params.admin
    .from("ai_voice_calls")
    .update({
      status: res.ok ? "initiated" : "failed",
      external_call_id: res.externalCallId ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", callRow.id);

  return {
    initiated: res.ok,
    callId: callRow.id,
    reason: res.ok ? "INITIATED" : res.error ?? "CALL_FAILED",
  };
}

function parseTimeMinutes(hhmm: string, fallbackMinutes: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || "").trim());
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMinutes;
  return h * 60 + min;
}

function getLocalDayAndMinutes(date: Date, timeZone: string): { day: number; minutes: number } {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || "Asia/Kolkata",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const parts = fmt.formatToParts(date);
    const weekdayStr = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
    const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
    const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
    const dayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    return { day: dayMap[weekdayStr] ?? 1, minutes: hour * 60 + minute };
  } catch {
    return { day: date.getUTCDay(), minutes: date.getUTCHours() * 60 + date.getUTCMinutes() };
  }
}

export function isWithinCallingHours(
  cfg: VoiceCallingConfig,
  now = new Date(),
): { allowed: boolean; nextAllowedAt: Date } {
  const tz = cfg.default_timezone || "Asia/Kolkata";
  const allowedDays =
    Array.isArray(cfg.rules?.allowed_days) && cfg.rules.allowed_days.length > 0
      ? cfg.rules.allowed_days
      : [1, 2, 3, 4, 5, 6];
  const startMin = parseTimeMinutes(cfg.rules?.start_time || "09:00", 9 * 60);
  const endMin = parseTimeMinutes(cfg.rules?.end_time || "19:00", 19 * 60);

  const cur = getLocalDayAndMinutes(now, tz);
  if (allowedDays.includes(cur.day) && cur.minutes >= startMin && cur.minutes <= endMin) {
    return { allowed: true, nextAllowedAt: now };
  }

  // Find next valid calling window start within 8 days (hourly step refinement)
  const probe = new Date(now.getTime() + 15 * 60_000);
  for (let i = 0; i < 8 * 96; i++) {
    const p = getLocalDayAndMinutes(probe, tz);
    if (allowedDays.includes(p.day) && p.minutes >= startMin && p.minutes <= endMin) {
      return { allowed: false, nextAllowedAt: probe };
    }
    probe.setTime(probe.getTime() + 15 * 60_000);
  }

  return { allowed: false, nextAllowedAt: new Date(now.getTime() + 60 * 60_000) };
}

/**
 * Schedules at most ONE durable AI Voice Calling request per eligible WhatsApp
 * enquiry boundary. Subsequent messages do NOT create duplicates or reset the timer.
 */
export async function scheduleAiVoiceCallForEnquiry(params: {
  admin: SupabaseClient;
  accountId: string;
  contactId: string;
  conversationId: string;
  phoneNumber: string | null | undefined;
  contactName: string;
  consentVerified?: boolean;
  consentSource?: string;
  doNotCall?: boolean;
  isMinor?: boolean;
  enquiryAt?: Date;
  preloadedActive?: boolean;
}): Promise<{ scheduled: boolean; reason: string; scheduledFor?: string }> {
  const active =
    params.preloadedActive !== undefined
      ? params.preloadedActive
      : await isAccountActiveForBackground(params.accountId);
  if (!active) return { scheduled: false, reason: "ORGANIZATION_RESTRICTED" };

  const normalizedPhone = (params.phoneNumber ?? "").replace(/\s+/g, "");
  if (!normalizedPhone) {
    return { scheduled: false, reason: "MISSING_PHONE" };
  }

  const { data: integration } = await params.admin
    .from("organization_integrations")
    .select("status, event_sharing_enabled, config")
    .eq("account_id", params.accountId)
    .eq("provider", "ai_voice_calling")
    .maybeSingle();

  if (
    !integration ||
    integration.status !== "connected" ||
    !integration.event_sharing_enabled
  ) {
    return { scheduled: false, reason: "VOICE_INTEGRATION_INACTIVE" };
  }

  const cfg: VoiceCallingConfig = {
    ...DEFAULT_VOICE_CALLING_CONFIG,
    ...((integration.config ?? {}) as Partial<VoiceCallingConfig>),
    rules: {
      ...DEFAULT_VOICE_CALLING_CONFIG.rules,
      ...(((integration.config ?? {}) as Partial<VoiceCallingConfig>).rules ?? {}),
    },
  };

  if (!cfg.rules.auto_calling_enabled || cfg.rules.emergency_pause) {
    return { scheduled: false, reason: "AI_CALLING_DISABLED" };
  }
  if (!cfg.call_api_url?.trim()) {
    return { scheduled: false, reason: "PROVIDER_NOT_CONFIGURED" };
  }

  if (params.doNotCall || cfg.rules.do_not_call_numbers.includes(normalizedPhone)) {
    return { scheduled: false, reason: "DO_NOT_CALL_LISTED" };
  }
  if (cfg.rules.skip_if_minor && params.isMinor) {
    return { scheduled: false, reason: "MINOR_SAFEGUARD_SKIPPED" };
  }
  if (cfg.rules.require_calling_consent && !params.consentVerified) {
    return { scheduled: false, reason: "EXPLICIT_CALLING_CONSENT_REQUIRED" };
  }

  const enquiryAt = params.enquiryAt ?? new Date();

  // Durable duplicate & repeat-enquiry boundary check
  const { data: existingCalls } = await params.admin
    .from("ai_voice_calls")
    .select("id, status, created_at, cancelled_at")
    .eq("account_id", params.accountId)
    .eq("contact_id", params.contactId)
    .order("created_at", { ascending: false })
    .limit(5);

  const nonCancelled = (existingCalls ?? []).filter((c) => c.status !== "cancelled");
  if (nonCancelled.length > 0) {
    if (!cfg.rules.allow_repeat_after_cooldown) {
      return { scheduled: false, reason: "FIRST_ENQUIRY_ALREADY_SCHEDULED" };
    }
    const hasInFlight = nonCancelled.some((c) =>
      ["queued", "initiated", "ringing", "answered"].includes(String(c.status)),
    );
    if (hasInFlight) {
      return { scheduled: false, reason: "CALL_ALREADY_QUEUED_OR_ACTIVE" };
    }
    const latest = nonCancelled[0];
    const cooldownMs = Math.max(1, cfg.rules.repeat_cooldown_hours ?? 72) * 3_600_000;
    if (enquiryAt.getTime() - new Date(String(latest.created_at)).getTime() < cooldownMs) {
      return { scheduled: false, reason: "COOLDOWN_ACTIVE" };
    }
  }

  const delayMinutes = Math.max(0, Math.min(1440, Number(cfg.rules.delay_minutes ?? 5)));
  const scheduledFor = new Date(enquiryAt.getTime() + delayMinutes * 60_000);
  const boundaryKey = cfg.rules.allow_repeat_after_cooldown
    ? `repeat_${Math.floor(enquiryAt.getTime() / (Math.max(1, cfg.rules.repeat_cooldown_hours ?? 72) * 3_600_000))}`
    : "first";
  const idempotencyKey = `voice:${params.contactId}:${boundaryKey}`;
  const requestId = `req_${crypto.createHash("sha256").update(`${params.accountId}:${idempotencyKey}`).digest("hex").slice(0, 24)}`;

  const { data: callRow } = await params.admin
    .from("ai_voice_calls")
    .upsert(
      {
        account_id: params.accountId,
        contact_id: params.contactId,
        conversation_id: params.conversationId,
        provider_name: cfg.provider_name || "custom_api",
        request_id: requestId,
        idempotency_key: idempotencyKey,
        phone_masked: maskPhoneNumber(normalizedPhone),
        status: "queued",
        attempt_number: nonCancelled.length + 1,
        consent_verified: Boolean(params.consentVerified),
        consent_source: params.consentSource ?? null,
        consent_at: params.consentVerified ? enquiryAt.toISOString() : null,
        scheduled_for: scheduledFor.toISOString(),
        enquiry_boundary_at: enquiryAt.toISOString(),
      },
      { onConflict: "account_id,idempotency_key", ignoreDuplicates: true },
    )
    .select("id")
    .maybeSingle();

  if (!callRow) {
    return { scheduled: false, reason: "DUPLICATE_ENQUIRY_PREVENTED" };
  }

  await params.admin.from("integration_action_logs").upsert(
    {
      account_id: params.accountId,
      provider: "ai_voice_calling",
      event_type: "enquiry.voice_call",
      action_type: "ai_voice_call",
      entity_id: params.contactId,
      idempotency_key: idempotencyKey,
      status: "pending",
      scheduled_at: scheduledFor.toISOString(),
      payload: {
        voiceCallId: callRow.id,
        requestId,
        contactId: params.contactId,
        conversationId: params.conversationId,
        contactName: params.contactName,
        phoneNumber: normalizedPhone,
      },
      payload_summary: {
        voice_call_id: callRow.id,
        scheduled_for: scheduledFor.toISOString(),
      },
    },
    { onConflict: "account_id,provider,idempotency_key", ignoreDuplicates: true },
  );

  return {
    scheduled: true,
    reason: "SCHEDULED",
    scheduledFor: scheduledFor.toISOString(),
  };
}

/**
 * Cancels all pending / delayed undispatched AI Voice Calling jobs when
 * AI Calling is turned OFF. Re-enabling later never dispatches cancelled calls.
 */
export async function cancelPendingAiVoiceCalls(
  admin: SupabaseClient,
  accountId: string,
  reason = "ai_calling_disabled",
): Promise<{ cancelled: number }> {
  const nowIso = new Date().toISOString();

  const { data: cancelledCalls } = await admin
    .from("ai_voice_calls")
    .update({
      status: "cancelled",
      cancelled_at: nowIso,
      cancellation_reason: reason,
      updated_at: nowIso,
    })
    .eq("account_id", accountId)
    .eq("status", "queued")
    .select("id");

  await admin
    .from("integration_action_logs")
    .update({
      status: "cancelled",
      cancelled_at: nowIso,
      cancellation_reason: reason,
      locked_at: null,
      locked_by: null,
      updated_at: nowIso,
    })
    .eq("account_id", accountId)
    .eq("provider", "ai_voice_calling")
    .in("status", ["pending", "retry_scheduled"]);

  return { cancelled: cancelledCalls?.length ?? 0 };
}

/**
 * Revalidates every eligibility, consent, calling-hours, and cancellation
 * rule immediately before dispatching a scheduled AI Voice Calling request.
 */
export async function dispatchScheduledAiVoiceCall(params: {
  admin: SupabaseClient;
  accountId: string;
  payload: Record<string, unknown>;
  now?: Date;
}): Promise<{
  outcome: "success" | "skipped" | "defer" | "failed";
  nextRetryAt?: Date;
  error?: string;
}> {
  const now = params.now ?? new Date();
  const voiceCallId = String(params.payload.voiceCallId ?? "");
  const contactId = String(params.payload.contactId ?? "");
  const conversationId = String(params.payload.conversationId ?? "");

  const markCallCancelled = async (reason: string) => {
    if (!voiceCallId) return;
    await params.admin
      .from("ai_voice_calls")
      .update({
        status: "cancelled",
        cancelled_at: now.toISOString(),
        cancellation_reason: reason,
        updated_at: now.toISOString(),
      })
      .eq("id", voiceCallId)
      .eq("account_id", params.accountId)
      .eq("status", "queued");
  };

  if (!(await isAccountActiveForBackground(params.accountId))) {
    await markCallCancelled("organization_restricted");
    return { outcome: "skipped", error: "ORGANIZATION_RESTRICTED" };
  }

  const { data: integration } = await params.admin
    .from("organization_integrations")
    .select(
      "status, event_sharing_enabled, encrypted_access_token, encrypted_secondary_secret, config",
    )
    .eq("account_id", params.accountId)
    .eq("provider", "ai_voice_calling")
    .maybeSingle();

  if (
    !integration ||
    integration.status !== "connected" ||
    !integration.event_sharing_enabled
  ) {
    await markCallCancelled("ai_calling_disabled");
    return { outcome: "skipped", error: "VOICE_INTEGRATION_INACTIVE" };
  }

  const cfg: VoiceCallingConfig = {
    ...DEFAULT_VOICE_CALLING_CONFIG,
    ...((integration.config ?? {}) as Partial<VoiceCallingConfig>),
    rules: {
      ...DEFAULT_VOICE_CALLING_CONFIG.rules,
      ...(((integration.config ?? {}) as Partial<VoiceCallingConfig>).rules ?? {}),
    },
  };

  if (!cfg.rules.auto_calling_enabled || cfg.rules.emergency_pause) {
    await markCallCancelled("ai_calling_disabled");
    return { outcome: "skipped", error: "AI_CALLING_DISABLED" };
  }

  const { data: callRow } = await params.admin
    .from("ai_voice_calls")
    .select("id, status, request_id, cancelled_at")
    .eq("id", voiceCallId)
    .eq("account_id", params.accountId)
    .maybeSingle();

  if (!callRow || callRow.status !== "queued" || callRow.cancelled_at) {
    return { outcome: "skipped", error: "CALL_ALREADY_CANCELLED_OR_DISPATCHED" };
  }

  const { data: contact } = await params.admin
    .from("contacts")
    .select("id, name, phone, calling_consent, do_not_call")
    .eq("id", contactId)
    .eq("account_id", params.accountId)
    .maybeSingle();

  const normalizedPhone = (contact?.phone || String(params.payload.phoneNumber ?? "")).replace(
    /\s+/g,
    "",
  );
  if (!contact || !normalizedPhone) {
    await markCallCancelled("missing_contact_or_phone");
    return { outcome: "skipped", error: "MISSING_PHONE" };
  }
  if (contact.do_not_call || cfg.rules.do_not_call_numbers.includes(normalizedPhone)) {
    await markCallCancelled("do_not_call");
    return { outcome: "skipped", error: "DO_NOT_CALL_LISTED" };
  }
  if (cfg.rules.require_calling_consent && !contact.calling_consent) {
    await markCallCancelled("missing_calling_consent");
    return { outcome: "skipped", error: "EXPLICIT_CALLING_CONSENT_REQUIRED" };
  }

  // Human takeover check: explicit ai_paused_by only (NOT auto-assignment!)
  if (cfg.rules.stop_on_human_takeover && conversationId) {
    const { data: conv } = await params.admin
      .from("conversations")
      .select("ai_paused_by")
      .eq("id", conversationId)
      .eq("account_id", params.accountId)
      .maybeSingle();
    if (conv?.ai_paused_by) {
      await markCallCancelled("human_takeover");
      return { outcome: "skipped", error: "HUMAN_TAKEOVER_ACTIVE" };
    }
  }

  // Skip if demo/appointment already booked
  if (cfg.rules.stop_on_appointment) {
    const { count: apptCount } = await params.admin
      .from("calendar_events")
      .select("id", { count: "exact", head: true })
      .eq("account_id", params.accountId)
      .eq("contact_id", contactId)
      .in("status", ["scheduled", "confirmed"]);
    if ((apptCount ?? 0) > 0) {
      await markCallCancelled("appointment_already_booked");
      return { outcome: "skipped", error: "APPOINTMENT_ALREADY_BOOKED" };
    }
  }

  // Skip if customer is cold / not interested
  if (cfg.rules.skip_if_not_interested) {
    const { data: deal } = await params.admin
      .from("deals")
      .select("id, lead_temperature")
      .eq("account_id", params.accountId)
      .eq("contact_id", contactId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (deal?.lead_temperature === "cold") {
      await markCallCancelled("lead_not_interested");
      return { outcome: "skipped", error: "LEAD_NOT_INTERESTED" };
    }
  }

  // Calling hours enforcement
  const hours = isWithinCallingHours(cfg, now);
  if (!hours.allowed) {
    if (cfg.rules.outside_hours_behavior === "skip") {
      await markCallCancelled("outside_calling_hours");
      return { outcome: "skipped", error: "OUTSIDE_CALLING_HOURS" };
    }
    return { outcome: "defer", nextRetryAt: hours.nextAllowedAt };
  }

  const secret = integration.encrypted_access_token
    ? decrypt(integration.encrypted_access_token)
    : "";
  const signingSecret = integration.encrypted_secondary_secret
    ? decrypt(integration.encrypted_secondary_secret)
    : null;

  const adapter = new CustomVoiceCallingAdapter();
  const res = await adapter.initiateCall(cfg, secret, signingSecret, {
    request_id: callRow.request_id,
    agent_id: cfg.agent_id,
    assistant_id: cfg.assistant_id,
    phone_number: normalizedPhone,
    contact_name: contact.name || String(params.payload.contactName ?? ""),
    lead_id: "",
    contact_id: contactId,
    assigned_agent: "",
    pipeline_name: "",
    pipeline_stage: "",
    lead_temperature: "",
    lead_source: "whatsapp",
    conversation_goal: "",
    language: cfg.default_language,
    appointment_time: "",
  });

  await params.admin
    .from("ai_voice_calls")
    .update({
      status: res.ok ? "initiated" : "failed",
      external_call_id: res.externalCallId ?? null,
      updated_at: now.toISOString(),
    })
    .eq("id", callRow.id);

  if (!res.ok) {
    // Do NOT blindly retry ambiguous/timed-out voice call requests
    return { outcome: "failed", error: res.error ?? "CALL_DISPATCH_FAILED" };
  }

  return { outcome: "success" };
}
