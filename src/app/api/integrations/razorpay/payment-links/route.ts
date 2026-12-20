import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { createRazorpayPaymentLink } from "@/lib/integrations/razorpay/service";

const createLinkSchema = z.object({
  amount: z.number().positive().max(10_000_000),
  currency: z.string().length(3).default("INR"),
  description: z.string().min(2).max(250),
  contact_id: z.string().uuid().nullable().optional(),
  deal_id: z.string().uuid().nullable().optional(),
  conversation_id: z.string().uuid().nullable().optional(),
  expire_in_hours: z.number().int().min(1).max(720).optional(),
});

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("agent");
    const raw = await request.json().catch(() => null);
    const parsed = createLinkSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payment link payload" },
        { status: 400 },
      );
    }

    const input = parsed.data;
    let customerName: string | null = null;
    let customerPhone: string | null = null;
    let customerEmail: string | null = null;

    if (input.contact_id) {
      const { data: contact } = await ctx.supabase
        .from("contacts")
        .select("name, phone, email")
        .eq("id", input.contact_id)
        .eq("account_id", ctx.accountId)
        .maybeSingle();
      if (!contact) {
        return NextResponse.json({ error: "Contact not found" }, { status: 404 });
      }
      customerName = contact.name;
      customerPhone = contact.phone;
      customerEmail = contact.email;
    }

    const res = await createRazorpayPaymentLink({
      admin: supabaseAdmin(),
      accountId: ctx.accountId,
      userId: ctx.userId,
      amountMajor: input.amount,
      currency: input.currency,
      description: input.description,
      contactId: input.contact_id,
      dealId: input.deal_id,
      conversationId: input.conversation_id,
      customerName,
      customerPhone,
      customerEmail,
      expireInHours: input.expire_in_hours,
    });

    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: 400 });
    }

    return NextResponse.json({ paymentLink: res.paymentLink }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
