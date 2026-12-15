import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccountContext } from "@/lib/auth/account";
import { hasMinRole } from "@/lib/auth/roles";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { requireWorkspaceWhatsAppToken } from "@/lib/whatsapp/require-token";
import { sendMessageToConversation, SendMessageError } from "@/lib/whatsapp/send-message";
import { resolveContactSendTarget } from "@/lib/whatsapp/wa-identity";
import { validateMeetingUrl } from "./validation";
import type { CalendarEvent } from "./types";

export const APPOINTMENT_NOTIFICATION_TRIGGERS = [
  "appointment.created",
  "appointment.rescheduled",
  "appointment.cancelled",
  "appointment.meeting_link_updated",
  "appointment.completed",
  "appointment.no_show",
] as const;

export type AppointmentNotificationTrigger =
  (typeof APPOINTMENT_NOTIFICATION_TRIGGERS)[number];

export type AppointmentNotificationStatus =
  | "pending"
  | "sending"
  | "accepted"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "blocked_window_closed"
  | "blocked_disconnected"
  | "blocked_missing_template"
  | "blocked_invalid_recipient"
  | "delivery_unknown"
  | "skipped_disabled";

export interface AppointmentMessageTemplate {
  id: string;
  account_id: string;
  name: string;
  description: string | null;
  trigger_type: AppointmentNotificationTrigger;
  event_type_id: string | null;
  body: string;
  is_active: boolean;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface AppointmentNotificationRule {
  id: string;
  account_id: string;
  trigger_type: AppointmentNotificationTrigger;
  is_enabled: boolean;
  default_send_on_schedule: boolean;
  template_id: string | null;
  fallback_meta_template_name: string | null;
  fallback_meta_template_language: string | null;
  auto_include_meeting_link?: boolean;
  updated_at: string;
}

export interface AppointmentNotificationLog {
  id: string;
  account_id: string;
  event_id: string;
  contact_id: string | null;
  conversation_id: string | null;
  trigger_type: string;
  template_id: string | null;
  idempotency_key: string;
  status: AppointmentNotificationStatus;
  whatsapp_message_id: string | null;
  message_record_id: string | null;
  rendered_body: string | null;
  attempt_count: number;
  error_code: string | null;
  error_message: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  created_at: string;
  updated_at: string;
}

export const ALLOWED_TEMPLATE_VARIABLES = [
  "contact.name",
  "contact.first_name",
  "contact.phone",
  "contact.email",
  "meeting.title",
  "meeting.type",
  "meeting.date",
  "meeting.time",
  "meeting.end_time",
  "meeting.duration",
  "meeting.timezone",
  "meeting.mode",
  "meeting.link",
  "meeting.link_label",
  "meeting.link_section",
  "meeting.location",
  "meeting.status",
  "meeting.previous_date",
  "meeting.previous_time",
  "counsellor.name",
  "agent.name",
  "organization.name",
  "organization.website",
  "organization.phone",
] as const;

const ALLOWED_VAR_SET = new Set<string>(ALLOWED_TEMPLATE_VARIABLES);

const MS_24_HOURS = 24 * 60 * 60 * 1000;

/**
 * Strictly checks the 24-hour customer service window using the last
 * eligible incoming customer message timestamp (`last_inbound_at`).
 */
export function isCustomerServiceWindowOpen(
  lastInboundAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!lastInboundAt) return false;
  const inboundMs = Date.parse(lastInboundAt);
  if (!Number.isFinite(inboundMs)) return false;
  const age = now.getTime() - inboundMs;
  return age >= 0 && age < MS_24_HOURS;
}

/**
 * Deterministic template variable substitution. Never leaves raw
 * unresolved `{{...}}` placeholders in customer-facing output.
 */
export function renderAppointmentTemplate(
  templateBody: string,
  variables: Record<string, string>,
): { rendered: string; unresolvedVars: string[] } {
  const unresolved: string[] = [];
  const rendered = templateBody.replace(
    /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g,
    (_full, key: string) => {
      if (!ALLOWED_VAR_SET.has(key)) {
        unresolved.push(key);
        return "";
      }
      const val = variables[key];
      if (val === undefined || val === null) {
        unresolved.push(key);
        return "";
      }
      return String(val);
    },
  );
  return { rendered: rendered.trim(), unresolvedVars: unresolved };
}

export function buildMeetingLinkLabel(eventTypeName: string): string {
  const clean = eventTypeName?.trim() || "Appointment";
  return /link$/i.test(clean) ? clean : `${clean} Link`;
}

export function buildMeetingLinkSection(args: {
  eventTypeName: string;
  meetingMode: string;
  meetingLink: string | null | undefined;
}): string {
  if (args.meetingMode !== "online") return "";
  const urlCheck = validateMeetingUrl(args.meetingLink);
  if (!urlCheck.ok || !urlCheck.url) return "";
  const label = buildMeetingLinkLabel(args.eventTypeName);
  return `🔗 *${label}:*\n${urlCheck.url}\n\nPlease join using the above link at the scheduled time.`;
}

/**
 * Shared deterministic renderer used by BOTH live previews and outbound
 * WhatsApp delivery. Prevents unresolved placeholders and optionally
 * appends `meeting.link_section` when `autoIncludeMeetingLink` is enabled
 * and the template does not already include a meeting link variable.
 */
export function renderAppointmentNotificationMessage(args: {
  templateBody: string;
  variables: Record<string, string>;
  autoIncludeMeetingLink?: boolean;
}): { rendered: string; unresolvedVars: string[] } {
  const base = renderAppointmentTemplate(args.templateBody, args.variables);
  const linkSection = args.variables["meeting.link_section"]?.trim() ?? "";
  const linkUrl = args.variables["meeting.link"]?.trim() ?? "";
  const alreadyHasLinkVar =
    /\{\{\s*meeting\.(link|link_section)\s*\}\}/.test(args.templateBody) ||
    (linkUrl.length > 0 && base.rendered.includes(linkUrl));

  let finalBody = base.rendered;
  if (args.autoIncludeMeetingLink && linkSection && !alreadyHasLinkVar) {
    finalBody = `${finalBody}\n\n${linkSection}`.trim();
  }
  // Collapse 3+ consecutive newlines (e.g. when optional link_section is empty)
  finalBody = finalBody.replace(/\n{3,}/g, "\n\n").trim();

  return { rendered: finalBody, unresolvedVars: base.unresolvedVars };
}

function formatDateTimeInTz(
  iso: string,
  timeZone: string,
  mode: "date" | "time",
): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  try {
    if (mode === "date") {
      return new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      }).format(date);
    }
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export function buildAppointmentTemplateVariables(args: {
  event: CalendarEvent;
  organizationName: string;
  previousStartAt?: string | null;
}): Record<string, string> {
  const { event, organizationName, previousStartAt } = args;
  const tz = event.timezone || "UTC";
  const eventTypeName =
    event.event_type?.name ||
    event.event_type_slug
      .replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  const contactName = event.contact?.name?.trim() || event.contact?.phone || "Customer";
  const firstName = contactName.split(/\s+/)[0] || contactName;
  const durationMins = Math.max(
    1,
    Math.round(
      (Date.parse(event.end_at) - Date.parse(event.start_at)) / 60000,
    ),
  );
  const agentName =
    event.assigned_user?.full_name?.trim() ||
    event.assigned_user?.email ||
    "Our Team";
  const urlCheck = validateMeetingUrl(event.meeting_link);
  const safeLink = event.meeting_mode === "online" && urlCheck.ok && urlCheck.url ? urlCheck.url : "";

  return {
    "contact.name": contactName,
    "contact.first_name": firstName,
    "contact.phone": event.contact?.phone || "",
    "contact.email": event.contact?.email || "",
    "meeting.title": event.title,
    "meeting.type": eventTypeName,
    "meeting.date": formatDateTimeInTz(event.start_at, tz, "date"),
    "meeting.time": event.all_day
      ? "All day"
      : formatDateTimeInTz(event.start_at, tz, "time"),
    "meeting.end_time": event.all_day
      ? "All day"
      : formatDateTimeInTz(event.end_at, tz, "time"),
    "meeting.duration": `${durationMins} min`,
    "meeting.timezone": tz,
    "meeting.mode": event.meeting_mode,
    "meeting.link": safeLink,
    "meeting.link_label": buildMeetingLinkLabel(eventTypeName),
    "meeting.link_section": buildMeetingLinkSection({
      eventTypeName,
      meetingMode: event.meeting_mode,
      meetingLink: safeLink,
    }),
    "meeting.location": event.location || "",
    "meeting.status": event.status.replace("_", " "),
    "meeting.previous_date": previousStartAt
      ? formatDateTimeInTz(previousStartAt, tz, "date")
      : "",
    "meeting.previous_time": previousStartAt
      ? formatDateTimeInTz(previousStartAt, tz, "time")
      : "",
    "counsellor.name": agentName,
    "agent.name": agentName,
    "organization.name": organizationName || "Our Team",
    "organization.website": "",
    "organization.phone": "",
  };
}

export async function listAppointmentTemplatesAndRules(ctx: AccountContext): Promise<{
  templates: AppointmentMessageTemplate[];
  rules: AppointmentNotificationRule[];
}> {
  const [tplRes, ruleRes] = await Promise.all([
    ctx.supabase
      .from("appointment_message_templates")
      .select(
        "id, account_id, name, description, trigger_type, event_type_id, body, is_active, is_default, created_at, updated_at",
      )
      .eq("account_id", ctx.accountId)
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: true }),
    ctx.supabase
      .from("appointment_notification_rules")
      .select(
        "id, account_id, trigger_type, is_enabled, default_send_on_schedule, template_id, auto_include_meeting_link, fallback_meta_template_name, fallback_meta_template_language, updated_at",
      )
      .eq("account_id", ctx.accountId)
      .order("trigger_type", { ascending: true }),
  ]);

  let templates = (tplRes.data ?? []) as AppointmentMessageTemplate[];
  let rules = (ruleRes.data ?? []) as AppointmentNotificationRule[];

  if (templates.length === 0 || rules.length === 0) {
    await ctx.supabase.rpc("seed_default_appointment_notifications", {
      p_account_id: ctx.accountId,
    });
    const [tplSeed, ruleSeed] = await Promise.all([
      ctx.supabase
        .from("appointment_message_templates")
        .select(
          "id, account_id, name, description, trigger_type, event_type_id, body, is_active, is_default, created_at, updated_at",
        )
        .eq("account_id", ctx.accountId)
        .order("is_default", { ascending: false })
        .order("created_at", { ascending: true }),
      ctx.supabase
        .from("appointment_notification_rules")
        .select(
          "id, account_id, trigger_type, is_enabled, default_send_on_schedule, template_id, auto_include_meeting_link, fallback_meta_template_name, fallback_meta_template_language, updated_at",
        )
        .eq("account_id", ctx.accountId)
        .order("trigger_type", { ascending: true }),
    ]);
    templates = (tplSeed.data ?? []) as AppointmentMessageTemplate[];
    rules = (ruleSeed.data ?? []) as AppointmentNotificationRule[];
  }

  return { templates, rules };
}

export interface NotificationDispatchOutcome {
  status: AppointmentNotificationStatus;
  log_id?: string;
  whatsapp_message_id?: string | null;
  message: string;
}

function getAdminOrCallerDb(ctx: AccountContext): SupabaseClient {
  try {
    return supabaseAdmin();
  } catch {
    return ctx.supabase;
  }
}

function selectTemplateForEvent(
  templates: AppointmentMessageTemplate[],
  triggerType: AppointmentNotificationTrigger,
  eventTypeId: string | null,
  ruleTemplateId: string | null,
  overrideId?: string | null,
): AppointmentMessageTemplate | null {
  const active = templates.filter(
    (t) => t.is_active && t.trigger_type === triggerType,
  );
  if (overrideId) {
    const exact = active.find((t) => t.id === overrideId);
    if (exact) return exact;
  }
  if (eventTypeId) {
    const byType = active.find((t) => t.event_type_id === eventTypeId);
    if (byType) return byType;
  }
  if (ruleTemplateId) {
    const byRule = active.find((t) => t.id === ruleTemplateId);
    if (byRule) return byRule;
  }
  return active.find((t) => t.is_default) ?? active[0] ?? null;
}

export async function dispatchAppointmentNotification(args: {
  ctx: AccountContext;
  event: CalendarEvent;
  triggerType: AppointmentNotificationTrigger;
  sendNotification?: boolean;
  templateIdOverride?: string | null;
  previousStartAt?: string | null;
  idempotencySalt?: string;
}): Promise<NotificationDispatchOutcome> {
  const {
    ctx,
    event,
    triggerType,
    sendNotification,
    templateIdOverride,
    previousStartAt,
    idempotencySalt,
  } = args;

  const { templates, rules } = await listAppointmentTemplatesAndRules(ctx);
  const rule = rules.find((r) => r.trigger_type === triggerType);

  const shouldSend =
    sendNotification !== undefined
      ? sendNotification
      : Boolean(rule?.is_enabled && rule?.default_send_on_schedule);

  if (!shouldSend || (rule && !rule.is_enabled && sendNotification !== true)) {
    return {
      status: "skipped_disabled",
      message: "Appointment scheduled — WhatsApp confirmation disabled.",
    };
  }

  const template = selectTemplateForEvent(
    templates,
    triggerType,
    event.event_type_id,
    rule?.template_id ?? null,
    templateIdOverride,
  );

  const db = getAdminOrCallerDb(ctx);
  const idempotencyKey = `${event.id}:${triggerType}:${idempotencySalt ?? event.updated_at}`;

  const recordTerminalLog = async (
    status: AppointmentNotificationStatus,
    extra: Partial<AppointmentNotificationLog> = {},
  ): Promise<AppointmentNotificationLog | null> => {
    const { data } = await db
      .from("appointment_notification_logs")
      .upsert(
        {
          account_id: ctx.accountId,
          event_id: event.id,
          contact_id: event.contact_id,
          conversation_id: extra.conversation_id ?? event.conversation_id,
          trigger_type: triggerType,
          template_id: template?.id ?? null,
          idempotency_key: idempotencyKey,
          status,
          attempt_count: extra.attempt_count ?? 1,
          rendered_body: extra.rendered_body ?? null,
          whatsapp_message_id: extra.whatsapp_message_id ?? null,
          message_record_id: extra.message_record_id ?? null,
          error_code: extra.error_code ?? null,
          error_message: extra.error_message ?? null,
          sent_at: extra.sent_at ?? null,
          created_by: ctx.userId,
        },
        { onConflict: "account_id,idempotency_key" },
      )
      .select("id, status, whatsapp_message_id")
      .maybeSingle();
    return (data as AppointmentNotificationLog | null) ?? null;
  };

  if (!template) {
    const log = await recordTerminalLog("blocked_missing_template", {
      error_code: "missing_template",
      error_message: "No active confirmation template configured for this trigger.",
    });
    return {
      status: "blocked_missing_template",
      log_id: log?.id,
      message: "Appointment scheduled — no active confirmation template.",
    };
  }

  if (!event.contact_id || !event.contact) {
    const log = await recordTerminalLog("blocked_invalid_recipient", {
      error_code: "missing_contact",
      error_message: "No contact linked to this appointment.",
    });
    return {
      status: "blocked_invalid_recipient",
      log_id: log?.id,
      message: "Appointment scheduled — no WhatsApp contact linked.",
    };
  }

  const sendTarget = resolveContactSendTarget({
    phone: event.contact.phone,
    wa_user_id: null,
  });
  if (!sendTarget) {
    const log = await recordTerminalLog("blocked_invalid_recipient", {
      error_code: "invalid_phone",
      error_message: "Contact does not have a valid WhatsApp phone number.",
    });
    return {
      status: "blocked_invalid_recipient",
      log_id: log?.id,
      message: "Appointment scheduled — contact has no valid WhatsApp number.",
    };
  }

  // Resolve existing conversation (prefer linked conversation_id, else latest for contact).
  let conversation: { id: string; last_inbound_at: string | null } | null = null;
  if (event.conversation_id) {
    const { data } = await db
      .from("conversations")
      .select("id, last_inbound_at")
      .eq("id", event.conversation_id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();
    conversation = (data as typeof conversation) ?? null;
  } else {
    const { data } = await db
      .from("conversations")
      .select("id, last_inbound_at")
      .eq("account_id", ctx.accountId)
      .eq("contact_id", event.contact_id)
      .order("last_message_at", { ascending: false })
      .limit(1);
    const rows = (data ?? []) as Array<{ id: string; last_inbound_at: string | null }>;
    conversation = rows[0] ?? null;
  }

  // Verify existing WhatsApp connection.
  const creds = await requireWorkspaceWhatsAppToken(ctx.accountId, db, {
    requirePhoneNumberId: true,
  });
  if (!creds) {
    const log = await recordTerminalLog("blocked_disconnected", {
      conversation_id: conversation?.id ?? null,
      error_code: "whatsapp_disconnected",
      error_message: "WhatsApp sending connection is not configured.",
    });
    return {
      status: "blocked_disconnected",
      log_id: log?.id,
      message: "Appointment scheduled — WhatsApp connection unavailable.",
    };
  }

  const variables = buildAppointmentTemplateVariables({
    event,
    organizationName: ctx.account.name,
    previousStartAt,
  });
  const autoIncludeLink = rule?.auto_include_meeting_link ?? true;
  const { rendered } = renderAppointmentNotificationMessage({
    templateBody: template.body,
    variables,
    autoIncludeMeetingLink: autoIncludeLink,
  });

  const windowOpen = isCustomerServiceWindowOpen(conversation?.last_inbound_at);
  if (!windowOpen || !conversation) {
    // Only use an approved Meta template fallback if explicitly configured.
    if (conversation && rule?.fallback_meta_template_name) {
      try {
        const res = await sendMessageToConversation(db, ctx.accountId, {
          conversationId: conversation.id,
          messageType: "template",
          templateName: rule.fallback_meta_template_name,
          templateLanguage: rule.fallback_meta_template_language || "en_US",
          senderId: null,
          senderType: "bot",
          skipFlowPause: true,
        });
        const log = await recordTerminalLog("accepted", {
          conversation_id: conversation.id,
          rendered_body: rendered,
          whatsapp_message_id: res.whatsappMessageId,
          message_record_id: res.messageId,
          sent_at: new Date().toISOString(),
        });
        return {
          status: "accepted",
          log_id: log?.id,
          whatsapp_message_id: res.whatsappMessageId,
          message: "Appointment scheduled — WhatsApp template message accepted.",
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Template send failed";
        const log = await recordTerminalLog("failed", {
          conversation_id: conversation.id,
          rendered_body: rendered,
          error_code: "meta_template_failed",
          error_message: msg,
        });
        return {
          status: "failed",
          log_id: log?.id,
          message: `Appointment scheduled, but WhatsApp confirmation failed: ${msg}`,
        };
      }
    }

    const log = await recordTerminalLog("blocked_window_closed", {
      conversation_id: conversation?.id ?? null,
      rendered_body: rendered,
      error_code: "window_closed",
      error_message:
        "Customer has no open 24-hour WhatsApp messaging window.",
    });
    return {
      status: "blocked_window_closed",
      log_id: log?.id,
      message:
        "Appointment scheduled successfully. WhatsApp confirmation was not sent because the customer's messaging window is closed.",
    };
  }

  // Claim idempotency row before calling Meta to prevent concurrent duplicate sends.
  const { data: claimed, error: claimErr } = await db
    .from("appointment_notification_logs")
    .insert({
      account_id: ctx.accountId,
      event_id: event.id,
      contact_id: event.contact_id,
      conversation_id: conversation.id,
      trigger_type: triggerType,
      template_id: template.id,
      idempotency_key: idempotencyKey,
      status: "sending",
      rendered_body: rendered,
      attempt_count: 1,
      created_by: ctx.userId,
    })
    .select("id")
    .single();

  if (claimErr) {
    if (claimErr.code === "23505") {
      const { data: existingLog } = await db
        .from("appointment_notification_logs")
        .select("id, status, whatsapp_message_id")
        .eq("account_id", ctx.accountId)
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      const row = existingLog as {
        id: string;
        status: AppointmentNotificationStatus;
        whatsapp_message_id: string | null;
      } | null;
      return {
        status: row?.status ?? "accepted",
        log_id: row?.id,
        whatsapp_message_id: row?.whatsapp_message_id ?? null,
        message: "Appointment scheduled — confirmation already processed.",
      };
    }
    throw new Error(`Failed to claim notification log: ${claimErr.message}`);
  }

  const logId = (claimed as { id: string }).id;

  try {
    const sendRes = await sendMessageToConversation(db, ctx.accountId, {
      conversationId: conversation.id,
      messageType: "text",
      contentText: rendered,
      senderId: null,
      senderType: "bot",
      skipFlowPause: true,
    });

    await db
      .from("appointment_notification_logs")
      .update({
        status: "accepted",
        whatsapp_message_id: sendRes.whatsappMessageId,
        message_record_id: sendRes.messageId,
        sent_at: new Date().toISOString(),
      })
      .eq("id", logId);

    return {
      status: "accepted",
      log_id: logId,
      whatsapp_message_id: sendRes.whatsappMessageId,
      message: "Appointment scheduled — WhatsApp message accepted.",
    };
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "AbortError" || /timeout|ETIMEDOUT/i.test(err.message));
    const status: AppointmentNotificationStatus = isTimeout
      ? "delivery_unknown"
      : "failed";
    const errCode =
      err instanceof SendMessageError ? err.code : isTimeout ? "timeout" : "send_failed";
    const errMsg =
      err instanceof Error ? err.message.slice(0, 300) : "Unknown send error";

    await db
      .from("appointment_notification_logs")
      .update({
        status,
        error_code: errCode,
        error_message: errMsg,
      })
      .eq("id", logId);

    return {
      status,
      log_id: logId,
      message:
        status === "delivery_unknown"
          ? "Appointment scheduled — WhatsApp delivery outcome unknown."
          : `Appointment scheduled, but WhatsApp confirmation failed: ${errMsg}`,
    };
  }
}

/**
 * Formats active upcoming appointments for a contact to inject into
 * AI Agent reply context (C3 AI Appointment Awareness).
 */
export async function formatContactAppointmentsForAi(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<string | null> {
  const nowIso = new Date().toISOString();
  const { data, error } = await db
    .from("calendar_events")
    .select("title, event_type_slug, start_at, end_at, timezone, status, meeting_mode, meeting_link, location")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .not("status", "in", '("cancelled","no_show","completed")')
    .gte("end_at", nowIso)
    .order("start_at", { ascending: true })
    .limit(5);

  if (error || !data || data.length === 0) return null;

  const lines = (data as Array<{
    title: string;
    event_type_slug: string;
    start_at: string;
    end_at: string;
    timezone: string;
    status: string;
    meeting_mode: string;
    meeting_link: string | null;
    location: string | null;
  }>).map((ev) => {
    const dateStr = formatDateTimeInTz(ev.start_at, ev.timezone || "UTC", "date");
    const timeStr = formatDateTimeInTz(ev.start_at, ev.timezone || "UTC", "time");
    const detail =
      ev.meeting_mode === "online" && ev.meeting_link
        ? `Link: ${ev.meeting_link}`
        : ev.meeting_mode === "offline" && ev.location
          ? `Location: ${ev.location}`
          : `Mode: ${ev.meeting_mode}`;
    return `- ${ev.title} (${ev.event_type_slug}, status: ${ev.status}) on ${dateStr} at ${timeStr} (${ev.timezone || "UTC"}), ${detail}`;
  });

  return `Active scheduled appointments for this contact (do NOT ask them to book again or resend booking links unless they explicitly ask to reschedule):\n${lines.join("\n")}`;
}

export async function retryAppointmentNotification(
  ctx: AccountContext,
  logId: string,
  getEventFn: (ctx: AccountContext, eventId: string) => Promise<{ event: CalendarEvent }>,
): Promise<NotificationDispatchOutcome> {
  if (!hasMinRole(ctx.role, "agent")) {
    throw new Error("Viewers cannot retry notifications.");
  }

  const { data: logRow, error } = await ctx.supabase
    .from("appointment_notification_logs")
    .select("id, event_id, trigger_type, template_id, status")
    .eq("id", logId)
    .eq("account_id", ctx.accountId)
    .maybeSingle();

  if (error || !logRow) {
    throw new Error("Notification log not found.");
  }

  const row = logRow as {
    id: string;
    event_id: string;
    trigger_type: AppointmentNotificationTrigger;
    template_id: string | null;
    status: AppointmentNotificationStatus;
  };

  if (
    row.status === "accepted" ||
    row.status === "sent" ||
    row.status === "delivered" ||
    row.status === "read" ||
    row.status === "delivery_unknown"
  ) {
    return {
      status: row.status,
      log_id: row.id,
      message: `Notification is already in "${row.status}" state and cannot be blindly retried.`,
    };
  }

  const { event } = await getEventFn(ctx, row.event_id);
  return dispatchAppointmentNotification({
    ctx,
    event,
    triggerType: row.trigger_type,
    sendNotification: true,
    templateIdOverride: row.template_id,
    idempotencySalt: `retry:${Date.now()}`,
  });
}
