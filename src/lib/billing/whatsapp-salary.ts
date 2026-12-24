import type { SupabaseClient } from "@supabase/supabase-js";
import {
  sendMediaMessage,
  sendTemplateMessage,
} from "@/lib/whatsapp/meta-api";
import { requireWorkspaceWhatsAppToken } from "@/lib/whatsapp/require-token";
import { resolveOrgBranding } from "./branding";
import {
  buildSalarySlipFilename,
  generateSalarySlipPdf,
} from "./pdf";
import type { PayrollSalarySlip } from "./types";

export interface SalarySlipWhatsAppResult {
  ok: boolean;
  status: "sent" | "failed" | "skipped";
  deduplicated?: boolean;
  providerMessageId?: string | null;
  error?: string;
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
}): Promise<SalarySlipWhatsAppResult> {
  const { adminDb, accountId, slipId, actorUserId, isRetry } = params;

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

  const idempotencyKey = isRetry
    ? `slip-wa:${slipId}:retry:${Date.now()}`
    : `slip-wa:${slipId}:initial`;

  if (!isRetry) {
    const { data: existingDelivery } = await adminDb
      .from("payroll_whatsapp_deliveries")
      .select("id, status, provider_message_id")
      .eq("account_id", accountId)
      .eq("slip_id", slipId)
      .in("status", ["queued", "sent", "delivered"])
      .maybeSingle();

    if (existingDelivery) {
      return {
        ok: true,
        status: "sent",
        deduplicated: true,
        providerMessageId: existingDelivery.provider_message_id,
      };
    }
  }

  const org = await resolveOrgBranding(adminDb, accountId);
  const templateName = org.settings.salary_slip_template_name?.trim() || null;

  // Insert queued delivery row first for idempotency & auditability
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
      created_by: actorUserId,
    })
    .select("id")
    .single();

  if (delErr || !deliveryRow) {
    if (delErr?.code === "23505") {
      return { ok: true, status: "sent", deduplicated: true };
    }
    return {
      ok: false,
      status: "failed",
      error: delErr?.message || "Failed to queue delivery.",
    };
  }

  try {
    const waCreds = await requireWorkspaceWhatsAppToken(accountId, adminDb);
    if (!waCreds?.accessToken || !waCreds?.phoneNumberId) {
      throw new Error("Workspace WhatsApp integration is not configured.");
    }

    const pdfBytes = await generateSalarySlipPdf(
      slip as unknown as PayrollSalarySlip,
      org.snapshot,
    );
    const filename = buildSalarySlipFilename(
      slip as {
        pay_month: number;
        pay_year: number;
        employee_snapshot?: Record<string, unknown>;
        slip_number: string;
      },
    );

    const objectPath = `${accountId}/salary-slips/${slipId}.pdf`;
    const { error: upErr } = await adminDb.storage
      .from("billing-assets")
      .upload(objectPath, pdfBytes, {
        contentType: "application/pdf",
        upsert: true,
      });
    if (upErr) {
      throw new Error(upErr.message || "Failed to stage salary slip PDF.");
    }

    const { data: signed, error: signErr } = await adminDb.storage
      .from("billing-assets")
      .createSignedUrl(objectPath, 3600);
    if (signErr || !signed?.signedUrl) {
      throw new Error(signErr?.message || "Failed to sign salary slip PDF URL.");
    }

    const monthLabel = new Date(
      slip.pay_year,
      (slip.pay_month || 1) - 1,
      1,
    ).toLocaleString("en-US", { month: "long", year: "numeric" });

    let providerMessageId: string | null = null;

    if (templateName) {
      const tplRes = await sendTemplateMessage({
        phoneNumberId: waCreds.phoneNumberId,
        accessToken: waCreds.accessToken,
        to: recipientPhone,
        templateName,
        params: [employee.full_name, monthLabel],
      });
      providerMessageId = tplRes.messageId ?? null;
    } else {
      const docRes = await sendMediaMessage({
        phoneNumberId: waCreds.phoneNumberId,
        accessToken: waCreds.accessToken,
        to: recipientPhone,
        kind: "document",
        link: signed.signedUrl,
        caption: `Salary slip for ${monthLabel} (${slip.slip_number})`,
        filename,
      });
      providerMessageId = docRes.messageId ?? null;
    }

    const nowIso = new Date().toISOString();
    await Promise.all([
      adminDb
        .from("payroll_whatsapp_deliveries")
        .update({
          status: "sent",
          provider_message_id: providerMessageId,
          sent_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", deliveryRow.id)
        .eq("account_id", accountId),
      adminDb
        .from("payroll_salary_slips")
        .update({
          whatsapp_delivery_status: "sent",
          updated_at: nowIso,
        })
        .eq("id", slipId)
        .eq("account_id", accountId),
      adminDb.from("billing_document_audit_logs").insert({
        account_id: accountId,
        domain: "payroll",
        entity_type: "salary_slip",
        entity_id: slipId,
        action: "salary_slip.whatsapp_sent",
        actor_user_id: actorUserId,
        details: {
          delivery_id: deliveryRow.id,
          provider_message_id: providerMessageId,
          template_used: Boolean(templateName),
        },
      }),
    ]);

    return { ok: true, status: "sent", providerMessageId };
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
