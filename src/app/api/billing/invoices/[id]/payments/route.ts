import { NextResponse } from "next/server";
import { z } from "zod";
import { roundMoney } from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const recordPaymentSchema = z.object({
  idempotency_key: z.string().max(120).optional(),
  amount: z.number().positive().max(1_000_000_000),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payment_method: z.enum([
    "cash",
    "upi",
    "bank_transfer",
    "card",
    "cheque",
    "other",
  ]),
  reference: z.string().max(120).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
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
    const body = await request.json().catch(() => null);
    const parsed = recordPaymentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payment payload" },
        { status: 400 },
      );
    }

    const input = parsed.data;
    const payAmount = roundMoney(input.amount);

    const { data, error } = await adminDb.rpc(
      "record_billing_invoice_payment",
      {
        p_account_id: ctx.accountId,
        p_invoice_id: invoiceId,
        p_actor_user_id: ctx.userId,
        p_amount: payAmount,
        p_payment_date: input.payment_date,
        p_payment_method: input.payment_method,
        p_reference: input.reference ?? null,
        p_notes: input.notes ?? null,
        p_idempotency_key: input.idempotency_key ?? null,
      },
    );

    if (error) {
      const msg = error.message || "Failed to record payment";
      if (error.code === "P0002" || msg.toLowerCase().includes("not found")) {
        return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
      }
      if (error.code === "22023") {
        return NextResponse.json({ error: msg }, { status: 400 });
      }
      return NextResponse.json({ error: msg }, { status: 500 });
    }

    const result = data as {
      payment?: unknown;
      invoice?: unknown;
      deduplicated?: boolean;
    };

    return NextResponse.json(
      {
        payment: result?.payment,
        invoice: result?.invoice,
        deduplicated: Boolean(result?.deduplicated),
      },
      { status: result?.deduplicated ? 200 : 201 },
    );
  } catch (err) {
    return billingErrorResponse(err);
  }
}
