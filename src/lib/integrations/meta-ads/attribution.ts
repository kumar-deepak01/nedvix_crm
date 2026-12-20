import type { SupabaseClient } from "@supabase/supabase-js";

export interface WhatsAppReferralPayload {
  source_url?: string;
  source_id?: string;
  source_type?: string;
  headline?: string;
  body?: string;
  ctwa_clid?: string;
}

export interface WhatsAppAdAttributionRow {
  id: string;
  account_id: string;
  contact_id: string;
  conversation_id: string | null;
  deal_id: string | null;
  ctwa_clid: string | null;
  source_id: string | null;
  source_type: string | null;
  referral_at: string;
  expires_at: string;
}

const DEFAULT_ATTRIBUTION_WINDOW_DAYS = 7;

/**
 * Captures genuine Click-to-WhatsApp ad referral metadata from an inbound
 * WhatsApp webhook message.
 * - Organic messages (no `referral` or no `ctwa_clid`/`source_id`) are ignored.
 * - Preserves `ctwa_clid` verbatim (unhashed).
 * - Idempotent on `(account_id, whatsapp_message_id)` so webhook retries never duplicate.
 * - Never overwrites valid existing attribution on ordinary follow-up messages.
 */
export async function captureWhatsAppAdAttribution(params: {
  admin: SupabaseClient;
  accountId: string;
  contactId: string;
  conversationId: string;
  whatsappMessageId: string;
  referral: WhatsAppReferralPayload | undefined;
  receivedAt: Date;
  attributionWindowDays?: number;
}): Promise<{ captured: boolean; reason?: string }> {
  const {
    admin,
    accountId,
    contactId,
    conversationId,
    whatsappMessageId,
    referral,
    receivedAt,
    attributionWindowDays = DEFAULT_ATTRIBUTION_WINDOW_DAYS,
  } = params;

  if (!referral) {
    return { captured: false, reason: "NO_REFERRAL" };
  }

  const ctwaClid =
    typeof referral.ctwa_clid === "string" && referral.ctwa_clid.trim().length > 0
      ? referral.ctwa_clid.trim()
      : null;
  const sourceId =
    typeof referral.source_id === "string" && referral.source_id.trim().length > 0
      ? referral.source_id.trim()
      : null;

  if (!ctwaClid && !sourceId) {
    return { captured: false, reason: "EMPTY_REFERRAL" };
  }

  const windowDays = Math.min(
    28,
    Math.max(1, Math.round(attributionWindowDays)),
  );
  const expiresAt = new Date(
    receivedAt.getTime() + windowDays * 24 * 60 * 60 * 1000,
  );

  const { error } = await admin.from("whatsapp_ad_attributions").upsert(
    {
      account_id: accountId,
      contact_id: contactId,
      conversation_id: conversationId,
      ctwa_clid: ctwaClid,
      source_id: sourceId,
      source_type:
        typeof referral.source_type === "string"
          ? referral.source_type.trim().slice(0, 64)
          : null,
      source_url:
        typeof referral.source_url === "string"
          ? referral.source_url.trim().slice(0, 500)
          : null,
      headline:
        typeof referral.headline === "string"
          ? referral.headline.trim().slice(0, 300)
          : null,
      referral_body:
        typeof referral.body === "string"
          ? referral.body.trim().slice(0, 500)
          : null,
      whatsapp_message_id: whatsappMessageId,
      referral_at: receivedAt.toISOString(),
      expires_at: expiresAt.toISOString(),
    },
    {
      onConflict: "account_id,whatsapp_message_id",
      ignoreDuplicates: true,
    },
  );

  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") {
      return { captured: false, reason: "TABLE_NOT_MIGRATED" };
    }
    console.warn("[meta-ads] attribution capture failed:", error.message);
    return { captured: false, reason: error.message };
  }

  return { captured: true };
}

/**
 * Returns the latest unexpired WhatsApp ad attribution for a contact
 * that carries a valid `ctwa_clid` within the configured attribution window.
 */
export async function findActiveAttributionForContact(params: {
  admin: SupabaseClient;
  accountId: string;
  contactId: string;
  asOf: Date;
  attributionWindowDays?: number;
}): Promise<WhatsAppAdAttributionRow | null> {
  const {
    admin,
    accountId,
    contactId,
    asOf,
    attributionWindowDays = DEFAULT_ATTRIBUTION_WINDOW_DAYS,
  } = params;

  const minReferralAt = new Date(
    asOf.getTime() -
      Math.min(28, Math.max(1, Math.round(attributionWindowDays))) *
        24 *
        60 *
        60 *
        1000,
  ).toISOString();

  const { data, error } = await admin
    .from("whatsapp_ad_attributions")
    .select(
      "id, account_id, contact_id, conversation_id, deal_id, ctwa_clid, source_id, source_type, referral_at, expires_at",
    )
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .not("ctwa_clid", "is", null)
    .gte("expires_at", asOf.toISOString())
    .gte("referral_at", minReferralAt)
    .order("referral_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data || !data.ctwa_clid) {
    return null;
  }

  return data as WhatsAppAdAttributionRow;
}
