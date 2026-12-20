import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { checkConversationAccess } from "@/lib/auth/conversation-access";
import { supabaseAdmin } from "@/lib/automations/admin-client";

const consentSchema = z.object({
  calling_consent: z.boolean(),
  consent_source: z.string().trim().min(2).max(80).optional(),
  do_not_call: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole("agent");
    const { id: contactId } = await context.params;
    if (!/^[0-9a-f-]{36}$/i.test(contactId)) {
      return NextResponse.json({ error: "Invalid contact id" }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    const parsed = consentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
        { status: 400 },
      );
    }

    const admin = supabaseAdmin();
    const { data: contact } = await admin
      .from("contacts")
      .select("id, account_id")
      .eq("id", contactId)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!contact) {
      return NextResponse.json({ error: "Contact not found" }, { status: 404 });
    }

    // Respect Chat Lock for agents: if the contact's conversation is locked to another agent, deny
    if (ctx.role === "agent") {
      const { data: conv } = await admin
        .from("conversations")
        .select("id")
        .eq("account_id", ctx.accountId)
        .eq("contact_id", contactId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (conv?.id) {
        const access = await checkConversationAccess(ctx, conv.id);
        if (!access.ok) {
          return NextResponse.json({ error: access.error }, { status: access.status });
        }
      }
    }

    const nowIso = new Date().toISOString();
    const doNotCall = Boolean(parsed.data.do_not_call);
    const consentGranted = !doNotCall && parsed.data.calling_consent;

    const { error: updErr } = await admin
      .from("contacts")
      .update({
        calling_consent: consentGranted,
        calling_consent_source: consentGranted
          ? parsed.data.consent_source ?? "manual_staff_verified"
          : null,
        calling_consent_at: consentGranted ? nowIso : null,
        do_not_call: doNotCall,
      })
      .eq("id", contactId)
      .eq("account_id", ctx.accountId);

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 });
    }

    if (doNotCall || !consentGranted) {
      await admin
        .from("ai_voice_calls")
        .update({
          status: "cancelled",
          cancelled_at: nowIso,
          cancellation_reason: doNotCall ? "do_not_call" : "consent_revoked",
          updated_at: nowIso,
        })
        .eq("account_id", ctx.accountId)
        .eq("contact_id", contactId)
        .eq("status", "queued");
    }

    return NextResponse.json({
      ok: true,
      calling_consent: consentGranted,
      do_not_call: doNotCall,
      calling_consent_at: consentGranted ? nowIso : null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
