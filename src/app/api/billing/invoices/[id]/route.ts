import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOrgBranding } from "@/lib/billing/branding";
import {
  calculateInvoiceTotals,
  computeInvoiceStatus,
} from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const patchInvoiceSchema = z.object({
  action: z.enum(["update_draft", "issue_draft", "cancel"]).default("update_draft"),
  cancellation_reason: z.string().max(300).optional(),
  customer_name: z.string().trim().min(1).max(160).optional(),
  customer_phone: z.string().max(40).nullable().optional(),
  customer_email: z.string().max(160).nullable().optional(),
  customer_address: z.string().max(500).nullable().optional(),
  customer_gstin: z.string().max(32).nullable().optional(),
  title: z.string().max(100).optional(),
  reference_number: z.string().max(80).nullable().optional(),
  payment_terms: z.string().max(120).nullable().optional(),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  currency: z.string().length(3).optional(),
  discount_type: z.enum(["fixed", "percent"]).optional(),
  discount_value: z.number().min(0).optional(),
  gst_mode: z.enum(["none", "cgst_sgst", "igst"]).optional(),
  apply_round_off: z.boolean().optional(),
  notes: z.string().max(1000).nullable().optional(),
  terms_and_conditions: z.string().max(1500).nullable().optional(),
  items: z
    .array(
      z.object({
        item_id: z.string().uuid().nullable().optional(),
        name: z.string().trim().min(1).max(200),
        description: z.string().max(500).nullable().optional(),
        hsn_sac: z.string().max(32).nullable().optional(),
        quantity: z.number().positive().max(1_000_000),
        unit_price: z.number().min(0).max(1_000_000_000),
        discount_amount: z.number().min(0).max(1_000_000_000).optional().default(0),
        tax_rate: z.number().min(0).max(100).optional().default(0),
      }),
    )
    .optional(),
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.view");
    const { id } = await context.params;
    const { data, error } = await adminDb
      .from("billing_invoices")
      .select("*, items:billing_invoice_items(*), payments:billing_payments(*)")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (error || !data) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    return NextResponse.json({ invoice: data });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.edit");
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = patchInvoiceSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
        { status: 400 },
      );
    }

    const { data: existing } = await adminDb
      .from("billing_invoices")
      .select("*, items:billing_invoice_items(*)")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }

    const nowIso = new Date().toISOString();
    if (parsed.data.action === "cancel") {
      if (existing.status === "cancelled") {
        return NextResponse.json({ invoice: existing });
      }
      const { data: cancelled, error: cErr } = await adminDb
        .from("billing_invoices")
        .update({
          status: "cancelled",
          cancelled_at: nowIso,
          cancellation_reason: parsed.data.cancellation_reason ?? "Voided by user",
          updated_by: ctx.userId,
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("account_id", ctx.accountId)
        .select("*")
        .single();

      if (cErr) return NextResponse.json({ error: cErr.message }, { status: 500 });

      await adminDb.from("billing_document_audit_logs").insert({
        account_id: ctx.accountId,
        domain: "billing",
        entity_type: "invoice",
        entity_id: id,
        action: "invoice.cancelled",
        actor_user_id: ctx.userId,
        details: { reason: cancelled.cancellation_reason },
      });
      return NextResponse.json({ invoice: cancelled });
    }

    if (existing.status !== "draft") {
      return NextResponse.json(
        { error: "Only draft invoices can be edited. Issued invoices are immutable." },
        { status: 400 },
      );
    }

    const nextItems = parsed.data.items ?? existing.items ?? [];
    const totals = calculateInvoiceTotals({
      items: nextItems,
      discount_type: parsed.data.discount_type ?? existing.discount_type,
      discount_value: parsed.data.discount_value ?? Number(existing.discount_value),
      gst_mode: parsed.data.gst_mode ?? existing.gst_mode,
      apply_round_off: parsed.data.apply_round_off ?? false,
    });

    const isIssuing = parsed.data.action === "issue_draft";
    const nextDue = parsed.data.due_date ?? existing.due_date;
    const nextStatus = isIssuing
      ? computeInvoiceStatus({
          currentStatus: "pending",
          grandTotal: totals.grand_total,
          amountPaid: 0,
          dueDate: nextDue,
        })
      : "draft";

    const org = await resolveOrgBranding(adminDb, ctx.accountId);

    const { data: updated, error: updErr } = await adminDb
      .from("billing_invoices")
      .update({
        customer_name: parsed.data.customer_name ?? existing.customer_name,
        customer_phone:
          parsed.data.customer_phone !== undefined
            ? parsed.data.customer_phone
            : existing.customer_phone,
        customer_email:
          parsed.data.customer_email !== undefined
            ? parsed.data.customer_email
            : existing.customer_email,
        customer_address:
          parsed.data.customer_address !== undefined
            ? parsed.data.customer_address
            : existing.customer_address,
        customer_gstin:
          parsed.data.customer_gstin !== undefined
            ? parsed.data.customer_gstin
            : existing.customer_gstin,
        title: parsed.data.title ?? existing.title,
        reference_number:
          parsed.data.reference_number !== undefined
            ? parsed.data.reference_number
            : existing.reference_number,
        payment_terms:
          parsed.data.payment_terms !== undefined
            ? parsed.data.payment_terms
            : existing.payment_terms,
        issue_date: parsed.data.issue_date ?? existing.issue_date,
        due_date: nextDue,
        currency: (parsed.data.currency ?? existing.currency).toUpperCase(),
        status: nextStatus,
        discount_type: parsed.data.discount_type ?? existing.discount_type,
        discount_value: parsed.data.discount_value ?? existing.discount_value,
        gst_mode: parsed.data.gst_mode ?? existing.gst_mode,
        subtotal: totals.subtotal,
        discount_amount: totals.discount_amount,
        tax_amount: totals.tax_amount,
        cgst_amount: totals.cgst_amount,
        sgst_amount: totals.sgst_amount,
        igst_amount: totals.igst_amount,
        round_off: totals.round_off,
        grand_total: totals.grand_total,
        balance_due: totals.grand_total,
        notes: parsed.data.notes !== undefined ? parsed.data.notes : existing.notes,
        terms_and_conditions:
          parsed.data.terms_and_conditions !== undefined
            ? parsed.data.terms_and_conditions
            : existing.terms_and_conditions,
        branding_snapshot: isIssuing ? org.snapshot : existing.branding_snapshot,
        issued_at: isIssuing ? nowIso : null,
        updated_by: ctx.userId,
        updated_at: nowIso,
      })
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .select("*")
      .single();

    if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

    if (parsed.data.items) {
      await adminDb.from("billing_invoice_items").delete().eq("invoice_id", id);
      await adminDb.from("billing_invoice_items").insert(
        totals.items.map((item, idx) => ({
          account_id: ctx.accountId,
          invoice_id: id,
          sort_order: idx,
          item_id: item.item_id ?? null,
          name: item.name,
          description: item.description ?? null,
          hsn_sac: item.hsn_sac ?? null,
          quantity: item.quantity,
          unit_price: item.unit_price,
          discount_amount: item.discount_amount ?? 0,
          tax_rate: item.tax_rate ?? 0,
          line_total: item.line_total,
        })),
      );
    }

    return NextResponse.json({ invoice: updated });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.edit");
    const { id } = await context.params;
    const { data: existing } = await adminDb
      .from("billing_invoices")
      .select("id, status, invoice_number")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    if (existing.status !== "draft") {
      return NextResponse.json(
        {
          error:
            "Issued or paid invoices cannot be permanently deleted. Use cancellation instead.",
        },
        { status: 403 },
      );
    }

    const { error } = await adminDb
      .from("billing_invoices")
      .delete()
      .eq("id", id)
      .eq("account_id", ctx.accountId);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "billing",
      entity_type: "invoice",
      entity_id: id,
      action: "invoice.draft_deleted",
      actor_user_id: ctx.userId,
      details: { invoice_number: existing.invoice_number },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
