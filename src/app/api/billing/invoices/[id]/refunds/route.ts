import { NextResponse } from "next/server";
import { z } from "zod";
import { computeInvoiceStatus, roundMoney } from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const refundSchema = z.object({
  payment_id: z.string().uuid(),
  refund_amount: z.number().positive(),
  reason: z.string().max(300).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission(
      "billing.record_payment",
    );
    const { id: invoiceId } = await context.params;
    const raw = await request.json().catch(() => null);
    const parsed = refundSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid refund payload" },
        { status: 400 },
      );
    }

    const { data: payment } = await adminDb
      .from("billing_payments")
      .select("*")
      .eq("id", parsed.data.payment_id)
      .eq("invoice_id", invoiceId)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!payment) {
      return NextResponse.json({ error: "Payment not found" }, { status: 404 });
    }

    const alreadyRefunded = roundMoney(Number(payment.refund_amount ?? 0));
    const maxRefundable = roundMoney(Number(payment.amount) - alreadyRefunded);
    const reqAmount = roundMoney(parsed.data.refund_amount);

    if (reqAmount > maxRefundable + 0.01) {
      return NextResponse.json(
        {
          error: `Refund amount (${reqAmount}) exceeds refundable balance (${maxRefundable}).`,
        },
        { status: 400 },
      );
    }

    const nextRefundTotal = roundMoney(alreadyRefunded + reqAmount);
    const refundStatus =
      nextRefundTotal >= roundMoney(Number(payment.amount)) ? "full" : "partial";
    const nowIso = new Date().toISOString();

    await adminDb
      .from("billing_payments")
      .update({
        refund_amount: nextRefundTotal,
        refund_status: refundStatus,
        refunded_at: nowIso,
      })
      .eq("id", payment.id)
      .eq("account_id", ctx.accountId);

    const { data: allPayments } = await adminDb
      .from("billing_payments")
      .select("amount, refund_amount, is_reversal")
      .eq("account_id", ctx.accountId)
      .eq("invoice_id", invoiceId);

    const { data: invoice } = await adminDb
      .from("billing_invoices")
      .select("id, status, grand_total, due_date")
      .eq("id", invoiceId)
      .eq("account_id", ctx.accountId)
      .single();

    if (!invoice) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }

    const netPaid = roundMoney(
      (allPayments ?? []).reduce(
        (sum, p) =>
          sum +
          (p.is_reversal
            ? -Number(p.amount)
            : Number(p.amount) - Number(p.refund_amount ?? 0)),
        0,
      ),
    );
    const grandTotal = roundMoney(Number(invoice.grand_total));
    const balanceDue = roundMoney(Math.max(0, grandTotal - netPaid));
    const nextStatus = computeInvoiceStatus({
      currentStatus: invoice.status,
      grandTotal,
      amountPaid: netPaid,
      dueDate: invoice.due_date,
    });

    await adminDb
      .from("billing_invoices")
      .update({
        amount_paid: netPaid,
        balance_due: balanceDue,
        status: nextStatus,
        updated_by: ctx.userId,
        updated_at: nowIso,
      })
      .eq("id", invoiceId)
      .eq("account_id", ctx.accountId);

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "billing",
      entity_type: "payment",
      entity_id: payment.id,
      action: "payment.refunded",
      actor_user_id: ctx.userId,
      details: {
        invoice_id: invoiceId,
        refund_amount: reqAmount,
        refund_status: refundStatus,
        reason: parsed.data.reason ?? null,
      },
    });

    return NextResponse.json({
      ok: true,
      refund_status: refundStatus,
      refund_amount: nextRefundTotal,
      invoice_status: nextStatus,
    });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
