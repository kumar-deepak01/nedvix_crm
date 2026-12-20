import { NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { verifySignatureHeader } from "@/lib/webhooks/sign";
import { decrypt } from "@/lib/whatsapp/encryption";

const callbackSchema = z.object({
  request_id: z.string().min(3).max(120).optional(),
  call_id: z.string().min(1).max(120).optional(),
  status: z.enum([
    "queued",
    "initiated",
    "ringing",
    "answered",
    "completed",
    "busy",
    "no_answer",
    "failed",
    "cancelled",
  ]),
});

export async function POST(request: Request) {
  const rawBody = await request.text();
  if (!rawBody || Buffer.byteLength(rawBody, "utf8") > 128 * 1024) {
    return NextResponse.json({ error: "Invalid payload size" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = callbackSchema.safeParse(body);
  if (!parsed.success || (!parsed.data.request_id && !parsed.data.call_id)) {
    return NextResponse.json({ error: "Missing call identifier or invalid status" }, { status: 400 });
  }

  const admin = supabaseAdmin();
  // Match callback strictly to existing CRM call record; never trust
  // provider-supplied account_id.
  let callQuery = admin
    .from("ai_voice_calls")
    .select("id, account_id, status");

  if (parsed.data.request_id) {
    callQuery = callQuery.eq("request_id", parsed.data.request_id);
  } else {
    callQuery = callQuery.eq("external_call_id", parsed.data.call_id!);
  }

  const { data: callRow } = await callQuery.maybeSingle();
  if (!callRow) {
    return NextResponse.json({ error: "Call record not found" }, { status: 404 });
  }

  const { data: integration } = await admin
    .from("organization_integrations")
    .select("encrypted_secondary_secret")
    .eq("account_id", callRow.account_id)
    .eq("provider", "ai_voice_calling")
    .maybeSingle();

  if (integration?.encrypted_secondary_secret) {
    const sig = request.headers.get("x-nedvix-signature") || "";
    const secret = decrypt(integration.encrypted_secondary_secret);
    if (
      !sig ||
      !verifySignatureHeader(sig, rawBody, secret, Math.floor(Date.now() / 1000), 300)
    ) {
      return NextResponse.json({ error: "Invalid callback signature" }, { status: 401 });
    }
  }

  await admin
    .from("ai_voice_calls")
    .update({
      status: parsed.data.status,
      ...(parsed.data.call_id ? { external_call_id: parsed.data.call_id } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", callRow.id)
    .eq("account_id", callRow.account_id);

  return NextResponse.json({ ok: true });
}
