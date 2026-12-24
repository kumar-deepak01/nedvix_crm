import { NextResponse } from "next/server";
import { z } from "zod";
import { requireModule, toErrorResponse } from "@/lib/auth/account";
import { checkConversationAccess } from "@/lib/auth/conversation-access";
import { formatMoney } from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";
import {
  sendMessageToConversation,
  SendMessageError,
} from "@/lib/whatsapp/send-message";

const shareSchema = z.object({
  confirmed: z.literal(true),
  contact_id: z.string().uuid().optional(),
  message_text: z.string().max(1500).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.view");
    const inboxCtx = await requireModule("inbox", "agent");
    const { id: invoiceId } = await context.params;

    const body = await request.json().catch(() => null);
    const parsed = shareSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Explicit confirmation is required before sharing via WhatsApp." },
        { status: 400 },
      );
    }

    const { data: invoice } = await adminDb
      .from("billing_invoices")
      .select("id, invoice_number, customer_name, contact_id, grand_total, balance_due, currency, due_date, status")
      .eq("id", invoiceId)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!invoice) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }

    const targetContactId = parsed.data.contact_id ?? invoice.contact_id;
    if (!targetContactId) {
      return NextResponse.json(
        { error: "Link a CRM contact to this invoice before sharing via WhatsApp." },
        { status: 400 },
      );
    }

    const { data: conv } = await adminDb
      .from("conversations")
      .select("id")
      .eq("account_id", ctx.accountId)
      .eq("contact_id", targetContactId)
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

    const text =
      parsed.data.message_text?.trim() ||
      `Hello ${invoice.customer_name}, here is your invoice ${invoice.invoice_number} for ${formatMoney(Number(invoice.grand_total), invoice.currency)} (Balance due: ${formatMoney(Number(invoice.balance_due), invoice.currency)}, Due date: ${invoice.due_date}).`;

    const result = await sendMessageToConversation(
      inboxCtx.supabase,
      ctx.accountId,
      {
        conversationId: conv.id,
        messageType: "text",
        contentText: text,
      },
    );

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "billing",
      entity_type: "invoice",
      entity_id: invoiceId,
      action: "invoice.shared_whatsapp",
      actor_user_id: ctx.userId,
      details: { conversation_id: conv.id, contact_id: targetContactId },
    });

    return NextResponse.json({ ok: true, messageId: result.messageId });
  } catch (err) {
    if (err instanceof SendMessageError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof Error && err.message.includes("Missing required permission")) {
      return billingErrorResponse(err);
    }
    return toErrorResponse(err);
  }
}
