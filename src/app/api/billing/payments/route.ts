import { NextResponse } from "next/server";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

export async function GET() {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.view");
    const [paymentsRes, linksRes] = await Promise.all([
      adminDb
        .from("billing_payments")
        .select(
          "id, invoice_id, amount, payment_date, payment_method, reference, notes, is_reversal, razorpay_payment_id, refund_amount, refund_status, refunded_at, created_at, invoice:billing_invoices(invoice_number, customer_name, currency)",
        )
        .eq("account_id", ctx.accountId)
        .order("payment_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(100),
      adminDb
        .from("billing_payment_links")
        .select(
          "id, invoice_id, short_url, amount, currency, status, whatsapp_sent_at, created_at, invoice:billing_invoices(invoice_number, customer_name)",
        )
        .eq("account_id", ctx.accountId)
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

    if (paymentsRes.error) {
      return NextResponse.json(
        { error: paymentsRes.error.message },
        { status: 500 },
      );
    }

    return NextResponse.json({
      payments: paymentsRes.data ?? [],
      payment_links: linksRes.data ?? [],
    });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
