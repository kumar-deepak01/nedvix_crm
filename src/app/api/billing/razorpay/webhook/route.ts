import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  getOrgRazorpayCredentials,
  getOrgRazorpayXCredentials,
  verifyRazorpayHmacSignature,
} from "@/lib/billing/razorpay";
import { roundMoney } from "@/lib/billing/calculations";

export async function POST(request: Request) {
  const rawBody = await request.text();
  if (!rawBody || Buffer.byteLength(rawBody, "utf8") > 512 * 1024) {
    return NextResponse.json({ error: "Invalid payload size" }, { status: 400 });
  }

  const signature = request.headers.get("x-razorpay-signature") || "";
  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 401 });
  }

  let body: {
    event?: string;
    payload?: {
      payment_link?: {
        entity?: {
          id?: string;
          status?: string;
          notes?: { account_id?: string; invoice_id?: string };
        };
      };
      payment?: {
        entity?: {
          id?: string;
          order_id?: string;
          amount?: number;
          notes?: { account_id?: string; invoice_id?: string };
        };
      };
      refund?: {
        entity?: {
          id?: string;
          payment_id?: string;
          amount?: number;
        };
      };
      payout?: {
        entity?: {
          id?: string;
          status?: string;
          failure_reason?: string;
          notes?: { account_id?: string; slip_id?: string; payout_id?: string };
        };
      };
    };
  };

  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const event = body.event || "";
  const adminDb = supabaseAdmin();
  const isPayoutEvent = event.startsWith("payout.");

  let accountId: string | null =
    body.payload?.payment_link?.entity?.notes?.account_id ??
    body.payload?.payment?.entity?.notes?.account_id ??
    body.payload?.payout?.entity?.notes?.account_id ??
    null;

  if (!accountId && body.payload?.payment_link?.entity?.id) {
    const { data: link } = await adminDb
      .from("billing_payment_links")
      .select("account_id")
      .eq("external_link_id", body.payload.payment_link.entity.id)
      .maybeSingle();
    accountId = link?.account_id ?? null;
  }

  if (!accountId && body.payload?.payout?.entity?.id) {
    const { data: po } = await adminDb
      .from("payroll_payouts")
      .select("account_id")
      .eq("external_payout_id", body.payload.payout.entity.id)
      .maybeSingle();
    accountId = po?.account_id ?? null;
  }

  if (!accountId) {
    return NextResponse.json({ error: "Account not resolved" }, { status: 404 });
  }

  const webhookSecret = isPayoutEvent
    ? (await getOrgRazorpayXCredentials(adminDb, accountId))?.webhookSecret
    : (await getOrgRazorpayCredentials(adminDb, accountId))?.webhookSecret;

  if (!webhookSecret) {
    return NextResponse.json(
      { error: "Webhook secret not configured" },
      { status: 401 },
    );
  }

  if (
    !verifyRazorpayHmacSignature({
      rawBody,
      signatureHeader: signature,
      webhookSecret,
    })
  ) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  // Handle RazorpayX Payout Webhooks
  if (isPayoutEvent && body.payload?.payout?.entity?.id) {
    const pEntity = body.payload.payout.entity;
    const { data: payout } = await adminDb
      .from("payroll_payouts")
      .select("*")
      .eq("account_id", accountId)
      .eq("external_payout_id", pEntity.id)
      .maybeSingle();

    if (!payout) {
      return NextResponse.json({ ok: true, ignored: "payout_not_found" });
    }

    const nowIso = new Date().toISOString();
    if (event === "payout.processed" || pEntity.status === "processed") {
      await Promise.all([
        adminDb
          .from("payroll_payouts")
          .update({ status: "processed", settled_at: nowIso, updated_at: nowIso })
          .eq("id", payout.id)
          .eq("account_id", accountId),
        adminDb
          .from("payroll_salary_slips")
          .update({
            status: "paid",
            paid_at: nowIso,
            payment_date: nowIso.slice(0, 10),
            payment_reference: pEntity.id,
            updated_at: nowIso,
          })
          .eq("id", payout.slip_id)
          .eq("account_id", accountId),
      ]);
    } else if (
      event === "payout.failed" ||
      event === "payout.reversed" ||
      event === "payout.rejected"
    ) {
      const nextStatus = event === "payout.reversed" ? "reversed" : "failed";
      await adminDb
        .from("payroll_payouts")
        .update({
          status: nextStatus,
          failure_reason: pEntity.failure_reason ?? event,
          updated_at: nowIso,
        })
        .eq("id", payout.id)
        .eq("account_id", accountId);
    }

    return NextResponse.json({ ok: true, event });
  }

  // Handle Razorpay Payment Link / Payment Captured Webhooks
  if (event === "payment_link.paid" || event === "payment_link.partially_paid" || event === "payment.captured") {
    const payEntity = body.payload?.payment?.entity;
    const linkEntity = body.payload?.payment_link?.entity;
    const invoiceId =
      payEntity?.notes?.invoice_id ?? linkEntity?.notes?.invoice_id ?? null;

    if (linkEntity?.id) {
      await adminDb
        .from("billing_payment_links")
        .update({
          status: linkEntity.status === "partially_paid" ? "partially_paid" : "paid",
          updated_at: new Date().toISOString(),
        })
        .eq("account_id", accountId)
        .eq("external_link_id", linkEntity.id);
    }

    if (invoiceId && payEntity?.id && payEntity.amount) {
      const amountMajor = roundMoney(Number(payEntity.amount) / 100);
      const { error: rpcErr } = await adminDb.rpc(
        "record_billing_invoice_payment",
        {
          p_account_id: accountId,
          p_invoice_id: invoiceId,
          p_actor_user_id: null,
          p_amount: amountMajor,
          p_payment_date: new Date().toISOString().slice(0, 10),
          p_payment_method: "upi",
          p_reference: payEntity.id,
          p_notes: "Recorded automatically via Razorpay webhook",
          p_idempotency_key: `rzp:${payEntity.id}`,
        },
      );
      if (rpcErr) {
        return NextResponse.json({ ok: true, warning: rpcErr.message });
      }
      await adminDb
        .from("billing_payments")
        .update({
          razorpay_payment_id: payEntity.id,
          razorpay_order_id: payEntity.order_id ?? null,
        })
        .eq("account_id", accountId)
        .eq("idempotency_key", `rzp:${payEntity.id}`);
    }
  }

  return NextResponse.json({ ok: true, event });
}
