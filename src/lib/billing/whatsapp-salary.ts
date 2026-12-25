import type { SupabaseClient } from "@supabase/supabase-js";
import {
  sendWhatsAppPdf,
  uploadWhatsAppPdf,
} from "@/lib/whatsapp/meta-api";
import {
  requireWorkspaceWhatsAppToken,
  type WorkspaceWhatsAppToken,
} from "@/lib/whatsapp/require-token";
import { resolveOrgBranding } from "./branding";
import {
  buildSalarySlipFilename,
  generateSalarySlipPdf,
  type PdfImageBytesCache,
} from "./pdf";
import type {
  PayrollSalarySlip,
  PayrollWhatsAppDeliveryStatus,
} from "./types";

export interface SalarySlipWhatsAppResult {
  ok: boolean;
  status: PayrollWhatsAppDeliveryStatus | "skipped";
  deduplicated?: boolean;
  providerMessageId?: string | null;
  error?: string;
}

const STATUS_RANK: Record<string, number> = {
  queued: 0,
  submitted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

function countTemplatePlaceholders(bodyText?: string | null): number {
  if (!bodyText) return 2;
  const matches = bodyText.match(/\{\{\d+\}\}/g);
  if (!matches) return 0;
  const maxIdx = matches.reduce((max, token) => {
    const n = Number(token.replace(/[^\d]/g, ""));
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return maxIdx;
}

/**
 * Sends a finalized salary slip PDF directly to the employee's verified
 * WhatsApp number via Meta Cloud API WITHOUT writing to shared CRM
 * `conversations` or `messages` tables (preventing agent/inbox/AI exposure).
 */
export async function deliverSalarySlipViaWhatsApp(params: {
  adminDb: SupabaseClient;
  accountId: string;
  slipId: string;
  actorUserId: string;
  isRetry?: boolean;
  forceResend?: boolean;
  org?: Awaited<ReturnType<typeof resolveOrgBranding>>;
  templateMeta?: { name: string; language: string; body_text: string } | null;
  waCreds?: WorkspaceWhatsAppToken | null;
  imageBytesCache?: PdfImageBytesCache;
}): Promise<SalarySlipWhatsAppResult> {
  const { adminDb, accountId, slipId, actorUserId, isRetry, forceResend } =
    params;

  const { data: slip } = await adminDb
    .from("payroll_salary_slips")
    .select("*, items:payroll_salary_slip_items(*)")
    .eq("id", slipId)
    .eq("account_id", accountId)
    .maybeSingle();

  if (!slip) {
    return { ok: false, status: "failed", error: "Salary slip not found." };
  }
  if (slip.status === "draft" || slip.status === "cancelled") {
    return {
      ok: false,
      status: "skipped",
      error: "Draft or cancelled salary slips are never sent automatically.",
    };
  }

  const { data: employee } = await adminDb
    .from("payroll_employees")
    .select(
      "id, full_name, whatsapp_country_code, whatsapp_number, whatsapp_consent, whatsapp_verified",
    )
    .eq("id", slip.employee_id)
    .eq("account_id", accountId)
    .maybeSingle();

  if (!employee) {
    return { ok: false, status: "failed", error: "Employee not found." };
  }
  if (!employee.whatsapp_consent || !employee.whatsapp_verified) {
    return {
      ok: false,
      status: "skipped",
      error:
        "Employee WhatsApp consent and verified recipient number are required.",
    };
  }

  const rawNum = `${employee.whatsapp_country_code || "+91"}${employee.whatsapp_number || ""}`;
  const recipientPhone = rawNum.replace(/[^\d]/g, "");
  if (recipientPhone.length < 8) {
    return {
      ok: false,
      status: "failed",
      error: "Invalid employee WhatsApp number.",
    };
  }

  const { data: existingDelivery } = await adminDb
    .from("payroll_whatsapp_deliveries")
    .select("id, status, provider_message_id, attempt_count")
    .eq("account_id", accountId)
    .eq("slip_id", slipId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  // Never resend if already confirmed delivered or read
  if (
    existingDelivery &&
    (existingDelivery.status === "delivered" ||
      existingDelivery.status === "read")
  ) {
    return {
      ok: true,
      status: existingDelivery.status as PayrollWhatsAppDeliveryStatus,
      deduplicated: true,
      providerMessageId: existingDelivery.provider_message_id,
    };
  }

  if (!isRetry && !forceResend) {
    if (
      existingDelivery &&
      ["queued", "submitted", "sent"].includes(existingDelivery.status)
    ) {
      return {
        ok: true,
        status: existingDelivery.status as PayrollWhatsAppDeliveryStatus,
        deduplicated: true,
        providerMessageId: existingDelivery.provider_message_id,
      };
    }
  }

  const org = params.org ?? (await resolveOrgBranding(adminDb, accountId));
  const templateName = org.settings.salary_slip_template_name?.trim() || null;

  if (
    (templateName === "salary_credit_confirmation" ||
      templateName === "salary_credited") &&
    slip.status !== "paid"
  ) {
    return {
      ok: false,
      status: "skipped",
      error:
        "Salary credit confirmation requires the salary slip to be marked Paid first.",
    };
  }

  let templateMeta: {
    name: string;
    language: string;
    body_text: string;
  } | null = params.templateMeta ?? null;
  if (templateName && params.templateMeta === undefined) {
    const { data: tplRow } = await adminDb
      .from("message_templates")
      .select("name, language, body_text")
      .eq("account_id", accountId)
      .eq("name", templateName)
      .eq("status", "APPROVED")
      .eq("header_type", "document")
      .maybeSingle();
    if (tplRow) {
      templateMeta = tplRow;
    }
  }

  const nextAttempt = (existingDelivery?.attempt_count ?? 0) + 1;
  const idempotencyKey =
    isRetry || forceResend
      ? `slip-wa:${slipId}:attempt:${nextAttempt}:${Date.now()}`
      : `slip-wa:${slipId}:initial`;

  // Insert queued delivery row first for idempotency & attempt history
  const { data: deliveryRow, error: delErr } = await adminDb
    .from("payroll_whatsapp_deliveries")
    .insert({
      account_id: accountId,
      slip_id: slipId,
      employee_id: employee.id,
      idempotency_key: idempotencyKey,
      recipient_phone: recipientPhone,
      template_name: templateName,
      status: "queued",
      attempt_count: nextAttempt,
      created_by: actorUserId,
    })
    .select("id")
    .single();

  if (delErr || !deliveryRow) {
    if (delErr?.code === "23505") {
      return { ok: true, status: "submitted", deduplicated: true };
    }
    return {
      ok: false,
      status: "failed",
      error: delErr?.message || "Failed to queue delivery.",
    };
  }

  try {
    const [waCreds, pdfBytes] = await Promise.all([
      params.waCreds !== undefined
        ? Promise.resolve(params.waCreds)
        : requireWorkspaceWhatsAppToken(accountId, adminDb),
      generateSalarySlipPdf(slip as unknown as PayrollSalarySlip, org.snapshot, {
        imageBytesCache: params.imageBytesCache,
      }),
    ]);
    if (!waCreds?.accessToken || !waCreds?.phoneNumberId) {
      throw new Error("Workspace WhatsApp integration is not configured.");
    }

    const filename = buildSalarySlipFilename(
      slip as {
        pay_month: number;
        pay_year: number;
        employee_snapshot?: Record<string, unknown>;
        slip_number: string;
      },
    );

    const sender = {
      phoneNumberId: waCreds.phoneNumberId,
      accessToken: waCreds.accessToken,
    };
    const mediaId = await uploadWhatsAppPdf(sender, pdfBytes, filename);
    const monthLabel = new Date(
      slip.pay_year,
      (slip.pay_month || 1) - 1,
      1,
    ).toLocaleString("en-US", { month: "long", year: "numeric" });

    const placeholderCount = templateMeta
      ? countTemplatePlaceholders(templateMeta.body_text)
      : 2;
    const candidateParams = [
      employee.full_name,
      monthLabel,
      org.accountName,
    ];
    const bodyParams = candidateParams.slice(0, placeholderCount);

    const { messageId: providerMessageId } = await sendWhatsAppPdf({
      ...sender,
      to: recipientPhone,
      mediaId,
      filename,
      template: templateName
        ? {
            name: templateName,
            language: templateMeta?.language || "en_US",
            bodyParams,
          }
        : undefined,
      caption: `Salary slip for ${monthLabel} (${slip.slip_number})`,
    });

    const nowIso = new Date().toISOString();
    await Promise.all([
      adminDb
        .from("payroll_whatsapp_deliveries")
        .update({
          status: "submitted",
          provider_message_id: providerMessageId,
          submitted_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", deliveryRow.id)
        .eq("account_id", accountId),
      adminDb
        .from("payroll_salary_slips")
        .update({
          whatsapp_delivery_status: "submitted",
          updated_at: nowIso,
        })
        .eq("id", slipId)
        .eq("account_id", accountId),
      adminDb.from("billing_document_audit_logs").insert({
        account_id: accountId,
        domain: "payroll",
        entity_type: "salary_slip",
        entity_id: slipId,
        action: "salary_slip.whatsapp_submitted",
        actor_user_id: actorUserId,
        details: {
          delivery_id: deliveryRow.id,
          provider_message_id: providerMessageId,
          template_name: templateName,
          attempt_count: nextAttempt,
        },
      }),
    ]);

    return { ok: true, status: "submitted", providerMessageId };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "WhatsApp delivery failed";
    const nowIso = new Date().toISOString();
    await Promise.all([
      adminDb
        .from("payroll_whatsapp_deliveries")
        .update({
          status: "failed",
          error_message: message.slice(0, 400),
          updated_at: nowIso,
        })
        .eq("id", deliveryRow.id)
        .eq("account_id", accountId),
      adminDb
        .from("payroll_salary_slips")
        .update({
          whatsapp_delivery_status: "failed",
          updated_at: nowIso,
        })
        .eq("id", slipId)
        .eq("account_id", accountId),
    ]);
    return { ok: false, status: "failed", error: message };
  }
}

/**
 * Applies Meta Cloud API status webhook events (`sent`, `delivered`, `read`, `failed`)
 * to `payroll_whatsapp_deliveries` and `payroll_salary_slips` with monotonic
 * status progression so duplicate or out-of-order webhooks never regress status.
 */
export async function applyPayrollWhatsAppStatus(
  adminDb: SupabaseClient,
  params: {
    wamid: string;
    status: string;
    occurredAt: string;
    accountId?: string | null;
    failure?: { code?: number; title?: string; details?: string | null } | null;
  },
): Promise<boolean> {
  const normalized = (params.status || "").toLowerCase();
  if (!["sent", "delivered", "read", "failed"].includes(normalized)) {
    return false;
  }

  let query = adminDb
    .from("payroll_whatsapp_deliveries")
    .select("id, account_id, slip_id, status")
    .eq("provider_message_id", params.wamid);

  if (params.accountId) {
    query = query.eq("account_id", params.accountId);
  }

  const { data: delivery } = await query.maybeSingle();
  if (!delivery) return false;

  const currentRank = STATUS_RANK[delivery.status] ?? -1;

  if (normalized === "failed") {
    if (currentRank >= STATUS_RANK.delivered) {
      return false;
    }
    const errMsg = params.failure
      ? `${params.failure.title || "Delivery failed"}${params.failure.details ? `: ${params.failure.details}` : ""}`
      : "Meta reported delivery failure";

    await Promise.all([
      adminDb
        .from("payroll_whatsapp_deliveries")
        .update({
          status: "failed",
          error_code: params.failure?.code != null ? String(params.failure.code) : null,
          error_message: errMsg.slice(0, 400),
          updated_at: params.occurredAt,
        })
        .eq("id", delivery.id)
        .eq("account_id", delivery.account_id),
      adminDb
        .from("payroll_salary_slips")
        .update({
          whatsapp_delivery_status: "failed",
          updated_at: params.occurredAt,
        })
        .eq("id", delivery.slip_id)
        .eq("account_id", delivery.account_id),
    ]);
    return true;
  }

  const nextRank = STATUS_RANK[normalized] ?? -1;
  if (nextRank <= currentRank) {
    return false;
  }

  const patch: Record<string, unknown> = {
    status: normalized,
    updated_at: params.occurredAt,
  };
  if (normalized === "sent") patch.sent_at = params.occurredAt;
  if (normalized === "delivered") patch.delivered_at = params.occurredAt;
  if (normalized === "read") patch.read_at = params.occurredAt;

  await Promise.all([
    adminDb
      .from("payroll_whatsapp_deliveries")
      .update(patch)
      .eq("id", delivery.id)
      .eq("account_id", delivery.account_id),
    adminDb
      .from("payroll_salary_slips")
      .update({
        whatsapp_delivery_status: normalized,
        updated_at: params.occurredAt,
      })
      .eq("id", delivery.slip_id)
      .eq("account_id", delivery.account_id),
  ]);

  return true;
}
