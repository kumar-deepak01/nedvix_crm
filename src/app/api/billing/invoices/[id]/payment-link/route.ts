import { NextResponse } from "next/server";
import { z } from "zod";
import { requireModule } from "@/lib/auth/account";
import { checkConversationAccess } from "@/lib/auth/conversation-access";
import { formatMoney, roundMoney } from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";
import {
  createOrgRazorpayPaymentLink,
  getOrgRazorpayCredentials,
} from "@/lib/billing/razorpay";
import { sendMessageToConversation } from "@/lib/whatsapp/send-message";

const linkSchema = z.object({
  amount: z.number().positive().optional(),
  send_whatsapp: z.boolean().optional().default(false),
  confirmed: z.boolean().optional().default(false),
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
    const raw = await request.json().catch(() => ({}));
    const parsed = linkSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
        { status: 400 },
      );
    }

    const { data: invoice } = await adminDb
      .from("billing_invoices")
      .select("*")
      .eq("id", invoiceId)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!invoice) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    if (invoice.status === "draft" || invoice.status === "cancelled") {
      return NextResponse.json(
        { error: `Cannot generate payment link for a ${invoice.status} invoice.` },
        { status: 400 },
      );
    }

    const balanceDue = roundMoney(Number(invoice.balance_due ?? 0));
    const linkAmount = roundMoney(parsed.data.amount ?? balanceDue);
    if (linkAmount <= 0 || linkAmount > balanceDue + 0.01) {
      return NextResponse.json(
        { error: `Amount must be between 1 and ${balanceDue}.` },
        { status: 400 },
      );
    }

    const creds = await getOrgRazorpayCredentials(adminDb, ctx.accountId);
    if (!creds) {
      return NextResponse.json(
        {
          error:
            "Razorpay is not configured for this organization. Configure credentials in Billing Settings.",
        },
        { status: 400 },
      );
    }

    const rzp = await createOrgRazorpayPaymentLink({
      creds,
      accountId: ctx.accountId,
      invoiceId,
      invoiceNumber: invoice.invoice_number,
      amount: linkAmount,
      currency: invoice.currency,
      customerName: invoice.customer_name,
      customerPhone: invoice.customer_phone,
      customerEmail: invoice.customer_email,
      description: `Payment for Invoice ${invoice.invoice_number}`,
    });

    if (!rzp.ok) {
      return NextResponse.json({ error: rzp.error }, { status: 502 });
    }

    let whatsappSentAt: string | null = null;
    if (parsed.data.send_whatsapp) {
      if (!parsed.data.confirmed) {
        return NextResponse.json(
          { error: "Explicit confirmation is required to send payment link via WhatsApp." },
          { status: 400 },
        );
      }
      if (!invoice.contact_id) {
        return NextResponse.json(
          { error: "Link a CRM contact to this invoice before sending on WhatsApp." },
          { status: 400 },
        );
      }
      const inboxCtx = await requireModule("inbox", "agent");
      const { data: conv } = await adminDb
        .from("conversations")
        .select("id")
        .eq("account_id", ctx.accountId)
        .eq("contact_id", invoice.contact_id)
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();

      if (!conv?.id) {
        return NextResponse.json(
          { error: "No active WhatsApp conversation found for this contact." },
          { status: 404 },
        );
      }
      const access = await checkConversationAccess(inboxCtx, conv.id);
      if (!access.ok) {
        return NextResponse.json({ error: access.error }, { status: access.status });
      }

      await sendMessageToConversation(inboxCtx.supabase, ctx.accountId, {
        conversationId: conv.id,
        messageType: "text",
        contentText: `Hello ${invoice.customer_name}, please pay ${formatMoney(linkAmount, invoice.currency)} for invoice ${invoice.invoice_number} using this secure Razorpay link: ${rzp.shortUrl}`,
      });
      whatsappSentAt = new Date().toISOString();
    }

    const { data: savedLink, error: insErr } = await adminDb
      .from("billing_payment_links")
      .insert({
        account_id: ctx.accountId,
        invoice_id: invoiceId,
        external_link_id: rzp.externalLinkId,
        short_url: rzp.shortUrl,
        amount: linkAmount,
        currency: invoice.currency,
        status: "created",
        whatsapp_sent_at: whatsappSentAt,
        created_by: ctx.userId,
      })
      .select("*")
      .single();

    if (insErr) {
      return NextResponse.json({ error: insErr.message }, { status: 500 });
    }

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "billing",
      entity_type: "payment_link",
      entity_id: savedLink.id,
      action: "payment_link.created",
      actor_user_id: ctx.userId,
      details: {
        invoice_id: invoiceId,
        amount: linkAmount,
        whatsapp_sent: Boolean(whatsappSentAt),
      },
    });

    return NextResponse.json({ payment_link: savedLink }, { status: 201 });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
