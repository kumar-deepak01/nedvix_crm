import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { decrypt } from "@/lib/whatsapp/encryption";
import {
  processVerifiedRazorpayEvent,
  verifyRazorpayWebhookSignature,
} from "@/lib/integrations/razorpay/service";

export async function POST(request: Request) {
  const rawBody = await request.text();
  if (!rawBody || Buffer.byteLength(rawBody, "utf8") > 512 * 1024) {
    return NextResponse.json({ error: "Invalid payload size" }, { status: 400 });
  }

  const signature = request.headers.get("x-razorpay-signature") || "";
  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 401 });
  }

  let body: { event?: string; payload?: Record<string, unknown> };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const plNotes = (
    body.payload?.payment_link as { entity?: { notes?: { account_id?: string }; id?: string } } | undefined
  )?.entity;
  const payNotes = (
    body.payload?.payment as { entity?: { notes?: { account_id?: string } } } | undefined
  )?.entity;

  const admin = supabaseAdmin();
  let accountId = plNotes?.notes?.account_id || payNotes?.notes?.account_id || null;

  if (!accountId && plNotes?.id) {
    const { data: link } = await admin
      .from("integration_payment_links")
      .select("account_id")
      .eq("external_link_id", plNotes.id)
      .maybeSingle();
    accountId = link?.account_id ?? null;
  }

  if (!accountId) {
    return NextResponse.json({ error: "Account not resolved" }, { status: 404 });
  }

  const { data: integration } = await admin
    .from("organization_integrations")
    .select("encrypted_secondary_secret")
    .eq("account_id", accountId)
    .eq("provider", "razorpay")
    .maybeSingle();

  if (!integration?.encrypted_secondary_secret) {
    return NextResponse.json({ error: "Webhook secret not configured" }, { status: 401 });
  }

  let webhookSecret: string;
  try {
    webhookSecret = decrypt(integration.encrypted_secondary_secret);
  } catch {
    return NextResponse.json({ error: "Invalid webhook secret" }, { status: 500 });
  }

  if (
    !verifyRazorpayWebhookSignature({
      rawBody,
      signatureHeader: signature,
      webhookSecret,
    })
  ) {
    return NextResponse.json({ error: "Invalid Razorpay signature" }, { status: 401 });
  }

  const res = await processVerifiedRazorpayEvent({
    admin,
    accountId,
    event: body.event || "",
    payload: body.payload ?? {},
  });

  return NextResponse.json(res);
}
