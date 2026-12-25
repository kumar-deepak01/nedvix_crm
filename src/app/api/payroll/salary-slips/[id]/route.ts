import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOrgBranding } from "@/lib/billing/branding";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";
import { deliverSalarySlipViaWhatsApp } from "@/lib/billing/whatsapp-salary";

const patchSlipSchema = z.object({
  action: z.enum(["mark_paid", "issue_draft", "cancel", "set_coverage"]),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  payment_reference: z.string().max(120).optional(),
  cancellation_reason: z.string().max(300).optional(),
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.generate");
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = patchSlipSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
        { status: 400 },
      );
    }

    const { data: existing } = await adminDb
      .from("payroll_salary_slips")
      .select("*")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: "Salary slip not found" }, { status: 404 });
    }

    const nowIso = new Date().toISOString();
    const patch: Record<string, unknown> = {
      updated_by: ctx.userId,
      updated_at: nowIso,
    };

    if (parsed.data.action === "mark_paid") {
      if (existing.status === "cancelled") {
        return NextResponse.json(
          { error: "Cannot mark a cancelled salary slip as paid." },
          { status: 400 },
        );
      }
      patch.status = "paid";
      patch.paid_at = nowIso;
      patch.payment_date =
        parsed.data.payment_date ?? nowIso.slice(0, 10);
      if (parsed.data.payment_reference) {
        patch.payment_reference = parsed.data.payment_reference;
      }
    } else if (parsed.data.action === "issue_draft") {
      if (existing.status !== "draft") {
        return NextResponse.json(
          { error: "Only draft salary slips can be issued." },
          { status: 400 },
        );
      }
      patch.status = "issued";
      patch.issued_at = nowIso;
    } else if (parsed.data.action === "cancel") {
      patch.status = "cancelled";
      patch.cancelled_at = nowIso;
      patch.cancellation_reason =
        parsed.data.cancellation_reason ?? "Cancelled by user";
    } else if (parsed.data.action === "set_coverage") {
      if (!parsed.data.period_start || !parsed.data.period_end) {
        return NextResponse.json(
          { error: "Both period_start and period_end are required." },
          { status: 400 },
        );
      }
      if (parsed.data.period_start > parsed.data.period_end) {
        return NextResponse.json(
          { error: "period_start cannot be after period_end." },
          { status: 400 },
        );
      }
      patch.period_start = parsed.data.period_start;
      patch.period_end = parsed.data.period_end;
    }

    const { data: updated, error } = await adminDb
      .from("payroll_salary_slips")
      .update(patch)
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .select("*")
      .single();

    if (error) {
      const msg =
        error.code === "23505"
          ? "An issued or paid salary slip already exists for this employee and pay period."
          : error.message;
      return NextResponse.json(
        { error: msg },
        { status: error.code === "23505" ? 409 : 500 },
      );
    }

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "payroll",
      entity_type: "salary_slip",
      entity_id: id,
      action: `salary_slip.${parsed.data.action}`,
      actor_user_id: ctx.userId,
      details: {
        slip_number: updated.slip_number,
        reason: parsed.data.cancellation_reason ?? null,
      },
    });

    let whatsappResult = null;
    if (parsed.data.action === "issue_draft") {
      const org = await resolveOrgBranding(adminDb, ctx.accountId);
      if (org.settings.auto_send_salary_slip_whatsapp) {
        whatsappResult = await deliverSalarySlipViaWhatsApp({
          org,
          adminDb,
          accountId: ctx.accountId,
          slipId: id,
          actorUserId: ctx.userId,
        });
      }
    }

    return NextResponse.json({
      salary_slip: updated,
      whatsapp_delivery: whatsappResult,
    });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.generate");
    const { id } = await context.params;
    const { data: existing } = await adminDb
      .from("payroll_salary_slips")
      .select("id, status, slip_number")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: "Salary slip not found" }, { status: 404 });
    }
    if (existing.status !== "draft") {
      return NextResponse.json(
        {
          error:
            "Issued or paid salary slips cannot be permanently deleted. Use cancellation instead.",
        },
        { status: 403 },
      );
    }

    const { error } = await adminDb
      .from("payroll_salary_slips")
      .delete()
      .eq("id", id)
      .eq("account_id", ctx.accountId);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "payroll",
      entity_type: "salary_slip",
      entity_id: id,
      action: "salary_slip.draft_deleted",
      actor_user_id: ctx.userId,
      details: { slip_number: existing.slip_number },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
