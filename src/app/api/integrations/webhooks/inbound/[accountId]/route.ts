import { NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { verifySignatureHeader } from "@/lib/webhooks/sign";
import { decrypt } from "@/lib/whatsapp/encryption";
import { executeInboundWebhookAction } from "@/lib/integrations/custom-webhooks/service";

const inboundSchema = z.object({
  provider: z.enum(["custom_webhooks", "make"]).default("custom_webhooks"),
  action: z.enum([
    "create_lead",
    "update_contact",
    "update_stage",
    "create_followup",
    "business_event",
  ]),
  payload: z.record(z.string(), z.unknown()),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ accountId: string }> },
) {
  const { accountId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) {
    return NextResponse.json({ error: "Invalid accountId" }, { status: 400 });
  }

  const rawBody = await request.text();
  if (!rawBody || Buffer.byteLength(rawBody, "utf8") > 256 * 1024) {
    return NextResponse.json({ error: "Payload size invalid" }, { status: 400 });
  }

  const sigHeader =
    request.headers.get("x-nedvix-signature") ||
    request.headers.get("x-wacrm-signature") ||
    "";
  if (!sigHeader) {
    return NextResponse.json({ error: "Missing signature" }, { status: 401 });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = inboundSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
      { status: 400 },
    );
  }

  const admin = supabaseAdmin();
  const { data: integration } = await admin
    .from("organization_integrations")
    .select("status, event_sharing_enabled, encrypted_access_token")
    .eq("account_id", accountId)
    .eq("provider", parsed.data.provider)
    .maybeSingle();

  if (
    !integration ||
    integration.status !== "connected" ||
    !integration.event_sharing_enabled ||
    !integration.encrypted_access_token
  ) {
    return NextResponse.json({ error: "Integration inactive" }, { status: 403 });
  }

  let secret: string;
  try {
    secret = decrypt(integration.encrypted_access_token);
  } catch {
    return NextResponse.json({ error: "Credential error" }, { status: 500 });
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!verifySignatureHeader(sigHeader, rawBody, secret, nowSeconds, 300)) {
    return NextResponse.json(
      { error: "Invalid or expired signature" },
      { status: 401 },
    );
  }

  const res = await executeInboundWebhookAction({
    admin,
    accountId,
    action: parsed.data.action,
    payload: parsed.data.payload,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: 400 });
  }
  return NextResponse.json(res);
}
