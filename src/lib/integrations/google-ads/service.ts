import type { SupabaseClient } from "@supabase/supabase-js";
import { getValidGoogleAccessToken } from "@/lib/integrations/core/google-oauth";
import { decrypt } from "@/lib/whatsapp/encryption";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";

const GOOGLE_ADS_API_VERSION =
  process.env.GOOGLE_ADS_API_VERSION?.trim() || "v26";

export interface GoogleAdsConfig {
  customer_id: string; // 10-digit without dashes
  login_customer_id?: string; // optional Manager (MCC) ID
  conversion_action_id: string;
  consent_confirmed: boolean;
  enabled_milestones: Record<string, boolean>;
}

/**
 * Captures legitimate Google Ads click identifiers (GCLID / GBRAID / WBRAID)
 * from website-to-CRM attribution. Never fabricates identifiers and never
 * assumes Meta WhatsApp referral metadata contains Google Ads IDs.
 */
export async function captureGoogleClickAttribution(params: {
  admin: SupabaseClient;
  accountId: string;
  contactId: string;
  dealId?: string | null;
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  landingPageUrl?: string | null;
}): Promise<{ captured: boolean }> {
  const gclid = params.gclid?.trim() || null;
  const gbraid = params.gbraid?.trim() || null;
  const wbraid = params.wbraid?.trim() || null;
  if (!gclid && !gbraid && !wbraid) {
    return { captured: false };
  }

  await params.admin.from("integration_click_attributions").insert({
    account_id: params.accountId,
    contact_id: params.contactId,
    deal_id: params.dealId ?? null,
    platform: "google_ads",
    gclid,
    gbraid,
    wbraid,
    landing_page_url: params.landingPageUrl?.trim().slice(0, 500) || null,
  });

  return { captured: true };
}

export async function verifyGoogleAdsConnection(params: {
  admin: SupabaseClient;
  accountId: string;
  customerId: string;
  developerToken: string;
  loginCustomerId?: string;
}): Promise<{ ok: boolean; descriptiveName?: string; error?: string }> {
  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_ads",
  );
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };

  const cleanCustomerId = params.customerId.replace(/-/g, "").trim();
  if (!/^\d{10}$/.test(cleanCustomerId)) {
    return { ok: false, error: "Google Ads Customer ID must be 10 digits." };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${tokenRes.accessToken}`,
    "developer-token": params.developerToken,
    "Content-Type": "application/json",
  };
  if (params.loginCustomerId?.trim()) {
    headers["login-customer-id"] = params.loginCustomerId.replace(/-/g, "").trim();
  }

  const res = await fetch(
    `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}/customers/${cleanCustomerId}/googleAds:search`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        query: "SELECT customer.id, customer.descriptive_name FROM customer LIMIT 1",
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  const json = (await res.json().catch(() => null)) as {
    results?: Array<{ customer?: { descriptiveName?: string } }>;
    error?: { message?: string };
  } | null;

  if (!res.ok) {
    return {
      ok: false,
      error: json?.error?.message || `Google Ads verification HTTP ${res.status}`,
    };
  }
  return {
    ok: true,
    descriptiveName: json?.results?.[0]?.customer?.descriptiveName ?? cleanCustomerId,
  };
}

function formatGoogleAdsDateTime(date: Date): string {
  // Format: yyyy-MM-dd HH:mm:ss+00:00
  const iso = date.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}+00:00`;
}

export async function uploadGoogleAdsClickConversion(params: {
  admin: SupabaseClient;
  accountId: string;
  contactId: string;
  milestone: string;
  orderId: string;
  conversionValue?: number | null;
  currencyCode?: string | null;
  eventTime?: Date;
}): Promise<{ delivered: boolean; reason: string }> {
  const active = await isAccountActiveForBackground(params.accountId);
  if (!active) return { delivered: false, reason: "ORGANIZATION_RESTRICTED" };

  const { data: integration } = await params.admin
    .from("organization_integrations")
    .select("status, event_sharing_enabled, encrypted_secondary_secret, config")
    .eq("account_id", params.accountId)
    .eq("provider", "google_ads")
    .maybeSingle();

  if (
    !integration ||
    integration.status !== "connected" ||
    !integration.event_sharing_enabled ||
    !integration.encrypted_secondary_secret
  ) {
    return { delivered: false, reason: "INTEGRATION_INACTIVE" };
  }

  const cfg = (integration.config ?? {}) as Partial<GoogleAdsConfig>;
  if (!cfg.consent_confirmed || !cfg.customer_id || !cfg.conversion_action_id) {
    return { delivered: false, reason: "CONFIGURATION_INCOMPLETE" };
  }
  if (cfg.enabled_milestones && !cfg.enabled_milestones[params.milestone]) {
    return { delivered: false, reason: "MILESTONE_DISABLED" };
  }

  const { data: attr } = await params.admin
    .from("integration_click_attributions")
    .select("gclid, gbraid, wbraid, expires_at")
    .eq("account_id", params.accountId)
    .eq("contact_id", params.contactId)
    .eq("platform", "google_ads")
    .gte("expires_at", new Date().toISOString())
    .order("captured_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!attr || (!attr.gclid && !attr.gbraid && !attr.wbraid)) {
    return { delivered: false, reason: "NO_GOOGLE_CLICK_ID" };
  }

  const tokenRes = await getValidGoogleAccessToken(
    params.admin,
    params.accountId,
    "google_ads",
  );
  if (!tokenRes.ok) return { delivered: false, reason: tokenRes.error };

  const devToken = decrypt(integration.encrypted_secondary_secret);
  const cleanCustomerId = cfg.customer_id.replace(/-/g, "").trim();

  // Deduplicate via integration_action_logs
  const { data: inserted } = await params.admin
    .from("integration_action_logs")
    .upsert(
      {
        account_id: params.accountId,
        provider: "google_ads",
        event_type: params.milestone,
        entity_id: params.orderId,
        idempotency_key: `gads:${params.milestone}:${params.orderId}`,
        status: "pending",
      },
      {
        onConflict: "account_id,provider,idempotency_key",
        ignoreDuplicates: true,
      },
    )
    .select("id")
    .maybeSingle();

  if (!inserted) {
    return { delivered: false, reason: "DUPLICATE_PREVENTED" };
  }

  const conversionEntry: Record<string, unknown> = {
    conversionAction: `customers/${cleanCustomerId}/conversionActions/${cfg.conversion_action_id}`,
    conversionDateTime: formatGoogleAdsDateTime(params.eventTime ?? new Date()),
    orderId: params.orderId,
    consent: { adUserData: "GRANTED", adPersonalization: "GRANTED" },
    ...(attr.gclid ? { gclid: attr.gclid } : {}),
    ...(attr.gbraid ? { gbraid: attr.gbraid } : {}),
    ...(attr.wbraid ? { wbraid: attr.wbraid } : {}),
  };
  if (
    params.conversionValue &&
    params.conversionValue > 0 &&
    params.currencyCode
  ) {
    conversionEntry.conversionValue = params.conversionValue;
    conversionEntry.currencyCode = params.currencyCode.toUpperCase();
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${tokenRes.accessToken}`,
    "developer-token": devToken,
    "Content-Type": "application/json",
  };
  if (cfg.login_customer_id?.trim()) {
    headers["login-customer-id"] = cfg.login_customer_id.replace(/-/g, "").trim();
  }

  const res = await fetch(
    `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}/customers/${cleanCustomerId}:uploadClickConversions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        conversions: [conversionEntry],
        partialFailure: true,
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );

  const ok = res.ok;
  await params.admin
    .from("integration_action_logs")
    .update({
      status: ok ? "success" : "failed",
      attempts: 1,
      last_error: ok ? null : `Google Ads HTTP ${res.status}`,
      updated_at: new Date().toISOString(),
    })
    .eq("id", inserted.id);

  return { delivered: ok, reason: ok ? "DELIVERED" : `HTTP_${res.status}` };
}
