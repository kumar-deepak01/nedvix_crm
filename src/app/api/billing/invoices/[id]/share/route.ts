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

import { buildInvoiceFilename, generateInvoicePdf } from "@/lib/billing/pdf";
import type { BillingInvoice } from "@/lib/billing/types";

const shareSchema = z.object({
  confirmed: z.literal(true),
  attach_pdf: z.boolean().default(false),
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
      .select("*, items:billing_invoice_items(*)")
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

    const attach = parsed.data.attach_pdf;
    if (attach && (invoice.contact_id !== targetContactId ||
        invoice.status === "draft" || invoice.status === "cancelled" ||
        inboxCtx.accountId !== ctx.accountId || text.length > 1024)) {
      return NextResponse.json(
        { error: "Use a finalized invoice, its linked contact and a caption up to 1024 characters." },
        { status: 400 },
      );
    }
    const result = await sendMessageToConversation(
      inboxCtx.supabase,
      ctx.accountId,
      {
        conversationId: conv.id,
        messageType: attach ? "document" : "text",
        contentText: text,
      },
      attach ? {
        bytes: await generateInvoicePdf(invoice as unknown as BillingInvoice),
        filename: buildInvoiceFilename(invoice),
        contactId: targetContactId,
      } : undefined,
    );

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "billing",
      entity_type: "invoice",
      entity_id: invoiceId,
      action: "invoice.shared_whatsapp",
      actor_user_id: ctx.userId,
      details: { attach_pdf: attach, conversation_id: conv.id, contact_id: targetContactId },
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
