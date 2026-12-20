import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt } from "@/lib/whatsapp/encryption";
import { evaluateAndDispatchConversion } from "@/lib/integrations/conversion-engine/engine";

const RAZORPAY_API = "https://api.razorpay.com/v1";

export interface RazorpayConfig {
  mode: "test" | "live";
  key_id: string;
  auto_mark_stage_id?: string;
  trigger_meta_purchase: boolean;
  trigger_google_ads_purchase: boolean;
  auto_confirm_admission: boolean; // Must remain false unless explicitly enabled
}

export function verifyRazorpayWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string;
  webhookSecret: string;
}): boolean {
  const { rawBody, signatureHeader, webhookSecret } = params;
  if (!rawBody || !signatureHeader || !webhookSecret) return false;
  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");
  const presented = signatureHeader.trim().toLowerCase();
  if (expected.length !== presented.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(presented));
}

export async function verifyRazorpayCredentials(params: {
  keyId: string;
  keySecret: string;
}): Promise<{ ok: boolean; error?: string }> {
  const auth = Buffer.from(`${params.keyId}:${params.keySecret}`).toString("base64");
  try {
    const res = await fetch(`${RAZORPAY_API}/payment_links?count=1`, {
      method: "GET",
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, error: `Razorpay authentication failed (HTTP ${res.status})` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Razorpay verification failed",
    };
  }
}

export async function createRazorpayPaymentLink(params: {
  admin: SupabaseClient;
  accountId: string;
  userId: string;
  amountMajor: number;
  currency: string;
  description: string;
  contactId?: string | null;
  dealId?: string | null;
  conversationId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  expireInHours?: number;
}): Promise<{
  ok: boolean;
  paymentLink?: { id: string; short_url: string; external_link_id: string };
  error?: string;
}> {
  const { data: integration } = await params.admin
    .from("organization_integrations")
    .select("status, encrypted_access_token, config")
    .eq("account_id", params.accountId)
    .eq("provider", "razorpay")
    .maybeSingle();

  if (!integration || integration.status !== "connected" || !integration.encrypted_access_token) {
    return { ok: false, error: "Razorpay integration is not connected." };
  }

  const cfg = (integration.config ?? {}) as Partial<RazorpayConfig>;
  if (!cfg.key_id) {
    return { ok: false, error: "Razorpay Key ID is missing." };
  }

  let keySecret: string;
  try {
    keySecret = decrypt(integration.encrypted_access_token);
  } catch {
    return { ok: false, error: "Stored Razorpay credentials could not be decrypted." };
  }

  const amountMinor = Math.round(params.amountMajor * 100);
  if (!Number.isFinite(amountMinor) || amountMinor < 100) {
    return { ok: false, error: "Amount must be at least 1.00." };
  }

  const expireByUnix = params.expireInHours
    ? Math.floor(Date.now() / 1000) + params.expireInHours * 3600
    : undefined;

  const auth = Buffer.from(`${cfg.key_id}:${keySecret}`).toString("base64");
  const res = await fetch(`${RAZORPAY_API}/payment_links`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: amountMinor,
      currency: params.currency.toUpperCase(),
      description: params.description.slice(0, 250),
      ...(expireByUnix ? { expire_by: expireByUnix } : {}),
      customer: {
        ...(params.customerName ? { name: params.customerName } : {}),
        ...(params.customerPhone ? { contact: params.customerPhone } : {}),
        ...(params.customerEmail ? { email: params.customerEmail } : {}),
      },
      notes: {
        account_id: params.accountId,
        ...(params.dealId ? { deal_id: params.dealId } : {}),
        ...(params.contactId ? { contact_id: params.contactId } : {}),
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });

  const json = (await res.json().catch(() => null)) as {
    id?: string;
    short_url?: string;
    error?: { description?: string };
  } | null;

  if (!res.ok || !json?.id || !json?.short_url) {
    return {
      ok: false,
      error: json?.error?.description || `Razorpay error (${res.status})`,
    };
  }

  const { data: saved, error: dbErr } = await params.admin
    .from("integration_payment_links")
    .insert({
      account_id: params.accountId,
      provider: "razorpay",
      contact_id: params.contactId ?? null,
      deal_id: params.dealId ?? null,
      conversation_id: params.conversationId ?? null,
      external_link_id: json.id,
      short_url: json.short_url,
      amount_minor: amountMinor,
      currency: params.currency.toUpperCase(),
      description: params.description.slice(0, 250),
      status: "created",
      mode: cfg.mode === "live" ? "live" : "test",
      expires_at: expireByUnix
        ? new Date(expireByUnix * 1000).toISOString()
        : null,
      created_by: params.userId,
    })
    .select("id, short_url, external_link_id")
    .single();

  if (dbErr) {
    return { ok: false, error: dbErr.message };
  }

  return { ok: true, paymentLink: saved };
}

/**
 * Processes a verified Razorpay webhook event idempotently.
 * Handles paid, partially_paid, failed, expired, and refunded states.
 */
export async function processVerifiedRazorpayEvent(params: {
  admin: SupabaseClient;
  accountId: string;
  event: string;
  payload: Record<string, unknown>;
}): Promise<{ ok: boolean; status?: string }> {
  const { admin, accountId, event, payload } = params;

  const plEntity = (
    payload.payment_link as { entity?: Record<string, unknown> } | undefined
  )?.entity;
  const payEntity = (
    payload.payment as { entity?: Record<string, unknown> } | undefined
  )?.entity;
  const refundEntity = (
    payload.refund as { entity?: Record<string, unknown> } | undefined
  )?.entity;

  const externalLinkId =
    (plEntity?.id as string | undefined) ||
    (payEntity?.notes as { payment_link_id?: string } | undefined)?.payment_link_id;
  const paymentId =
    (payEntity?.id as string | undefined) ||
    (refundEntity?.payment_id as string | undefined);

  if (!externalLinkId && !paymentId) {
    return { ok: true, status: "ignored_unlinked" };
  }

  const query = admin
    .from("integration_payment_links")
    .select("*")
    .eq("account_id", accountId);

  const { data: linkRow } = externalLinkId
    ? await query.eq("external_link_id", externalLinkId).maybeSingle()
    : await query.eq("external_payment_id", paymentId!).maybeSingle();

  if (!linkRow) {
    return { ok: true, status: "not_found_for_account" };
  }

  const nowIso = new Date().toISOString();
  if (event === "refund.created" || event === "refund.processed") {
    await admin
      .from("integration_payment_links")
      .update({ status: "refunded", updated_at: nowIso })
      .eq("id", linkRow.id);
    return { ok: true, status: "refunded" };
  }

  if (event === "payment_link.partially_paid") {
    const paidMinor = Number(plEntity?.amount_paid ?? payEntity?.amount ?? 0);
    await admin
      .from("integration_payment_links")
      .update({
        status: "partially_paid",
        paid_amount_minor: paidMinor,
        external_payment_id: paymentId ?? linkRow.external_payment_id,
        updated_at: nowIso,
      })
      .eq("id", linkRow.id);
    return { ok: true, status: "partially_paid" };
  }

  if (event === "payment_link.paid" || event === "payment.captured") {
    const paidMinor = Number(
      plEntity?.amount_paid ?? payEntity?.amount ?? linkRow.amount_minor,
    );
    const verifiedTxId = paymentId || `${externalLinkId}:paid`;
    const isAlreadyPaid = linkRow.status === "paid" && linkRow.verified_at;

    await admin
      .from("integration_payment_links")
      .update({
        status: "paid",
        paid_amount_minor: paidMinor,
        external_payment_id: verifiedTxId,
        verified_at: linkRow.verified_at ?? nowIso,
        updated_at: nowIso,
      })
      .eq("id", linkRow.id);

    if (!isAlreadyPaid && linkRow.contact_id) {
      await evaluateAndDispatchConversion({
        admin,
        accountId,
        sourceType: "verified_payment",
        milestone: "payment_received",
        contactId: linkRow.contact_id,
        conversationId: linkRow.conversation_id,
        dealId: linkRow.deal_id,
        verifiedPayment: {
          transactionId: verifiedTxId,
          amount: paidMinor / 100,
          currency: linkRow.currency,
          verifiedAt: nowIso,
        },
      });
    }

    return { ok: true, status: "paid" };
  }

  if (event === "payment_link.expired" || event === "payment_link.cancelled") {
    await admin
      .from("integration_payment_links")
      .update({
        status: event === "payment_link.expired" ? "expired" : "cancelled",
        updated_at: nowIso,
      })
      .eq("id", linkRow.id);
    return { ok: true, status: event };
  }

  return { ok: true, status: "processed" };
}
