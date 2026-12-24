import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt } from "@/lib/whatsapp/encryption";
import { roundMoney } from "./calculations";

export interface OrgRazorpayCredentials {
  keyId: string;
  keySecret: string;
  webhookSecret: string | null;
}

export interface OrgRazorpayXCredentials {
  accountNumber: string;
  keyId: string;
  keySecret: string;
  webhookSecret: string | null;
}

export async function getOrgRazorpayCredentials(
  adminDb: SupabaseClient,
  accountId: string,
): Promise<OrgRazorpayCredentials | null> {
  const { data } = await adminDb
    .from("billing_razorpay_configs")
    .select("is_active, key_id, encrypted_key_secret, encrypted_webhook_secret")
    .eq("account_id", accountId)
    .maybeSingle();

  if (!data?.is_active || !data.key_id || !data.encrypted_key_secret) {
    return null;
  }

  return {
    keyId: data.key_id,
    keySecret: decrypt(data.encrypted_key_secret),
    webhookSecret: data.encrypted_webhook_secret
      ? decrypt(data.encrypted_webhook_secret)
      : null,
  };
}

export async function getOrgRazorpayXCredentials(
  adminDb: SupabaseClient,
  accountId: string,
): Promise<OrgRazorpayXCredentials | null> {
  const { data } = await adminDb
    .from("billing_razorpay_configs")
    .select(
      "razorpayx_enabled, razorpayx_account_number, razorpayx_key_id, encrypted_razorpayx_key_secret, encrypted_razorpayx_webhook_secret",
    )
    .eq("account_id", accountId)
    .maybeSingle();

  if (
    !data?.razorpayx_enabled ||
    !data.razorpayx_account_number ||
    !data.razorpayx_key_id ||
    !data.encrypted_razorpayx_key_secret
  ) {
    return null;
  }

  return {
    accountNumber: data.razorpayx_account_number,
    keyId: data.razorpayx_key_id,
    keySecret: decrypt(data.encrypted_razorpayx_key_secret),
    webhookSecret: data.encrypted_razorpayx_webhook_secret
      ? decrypt(data.encrypted_razorpayx_webhook_secret)
      : null,
  };
}

export function verifyRazorpayHmacSignature(params: {
  rawBody: string;
  signatureHeader: string;
  webhookSecret: string;
}): boolean {
  if (!params.signatureHeader || !params.webhookSecret) return false;
  const expected = crypto
    .createHmac("sha256", params.webhookSecret)
    .update(params.rawBody)
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(params.signatureHeader.trim(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function createOrgRazorpayPaymentLink(params: {
  creds: OrgRazorpayCredentials;
  accountId: string;
  invoiceId: string;
  invoiceNumber: string;
  amount: number;
  currency: string;
  customerName: string;
  customerPhone?: string | null;
  customerEmail?: string | null;
  description: string;
}): Promise<
  | { ok: true; externalLinkId: string; shortUrl: string }
  | { ok: false; error: string }
> {
  const authHeader = Buffer.from(
    `${params.creds.keyId}:${params.creds.keySecret}`,
  ).toString("base64");

  const payload = {
    amount: Math.round(roundMoney(params.amount) * 100),
    currency: (params.currency || "INR").toUpperCase(),
    accept_partial: true,
    description: params.description.slice(0, 200),
    reference_id: `${params.invoiceNumber}-${Date.now()}`.slice(0, 40),
    customer: {
      name: params.customerName.slice(0, 80),
      ...(params.customerPhone
        ? { contact: params.customerPhone.replace(/[^\d+]/g, "").slice(0, 20) }
        : {}),
      ...(params.customerEmail ? { email: params.customerEmail } : {}),
    },
    notify: { sms: false, email: false },
    notes: {
      account_id: params.accountId,
      invoice_id: params.invoiceId,
      invoice_number: params.invoiceNumber,
    },
  };

  try {
    const res = await fetch("https://api.razorpay.com/v1/payment_links", {
      method: "POST",
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => null)) as {
      id?: string;
      short_url?: string;
      error?: { description?: string };
    } | null;

    if (!res.ok || !json?.id || !json.short_url) {
      return {
        ok: false,
        error:
          json?.error?.description ||
          `Razorpay API returned HTTP ${res.status}`,
      };
    }

    return { ok: true, externalLinkId: json.id, shortUrl: json.short_url };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : "Razorpay request failed",
    };
  }
}

export async function executeRazorpayXPayout(params: {
  creds: OrgRazorpayXCredentials;
  accountId: string;
  payoutId: string;
  slipId: string;
  amount: number;
  currency: string;
  mode: "IMPS" | "NEFT" | "RTGS" | "UPI";
  beneficiaryName: string;
  bankAccountNumber?: string;
  ifscCode?: string;
  upiId?: string;
  idempotencyKey: string;
}): Promise<
  | { ok: true; externalPayoutId: string; status: string }
  | { ok: false; error: string }
> {
  const authHeader = Buffer.from(
    `${params.creds.keyId}:${params.creds.keySecret}`,
  ).toString("base64");

  const fundAccount =
    params.mode === "UPI"
      ? {
          account_type: "vpa",
          vpa: { address: params.upiId },
        }
      : {
          account_type: "bank_account",
          bank_account: {
            name: params.beneficiaryName.slice(0, 80),
            ifsc: params.ifscCode,
            account_number: params.bankAccountNumber,
          },
        };

  const payload = {
    account_number: params.creds.accountNumber,
    amount: Math.round(roundMoney(params.amount) * 100),
    currency: (params.currency || "INR").toUpperCase(),
    mode: params.mode,
    purpose: "salary",
    queue_if_low_balance: false,
    reference_id: params.payoutId.slice(0, 40),
    narration: "Salary Payout",
    fund_account: {
      ...fundAccount,
      contact: {
        name: params.beneficiaryName.slice(0, 80),
        type: "employee",
      },
    },
    notes: {
      account_id: params.accountId,
      slip_id: params.slipId,
      payout_id: params.payoutId,
    },
  };

  try {
    const res = await fetch("https://api.razorpay.com/v1/payouts", {
      method: "POST",
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/json",
        "X-Payout-Idempotency": params.idempotencyKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12_000),
    });

    const json = (await res.json().catch(() => null)) as {
      id?: string;
      status?: string;
      error?: { description?: string };
    } | null;

    if (!res.ok || !json?.id) {
      return {
        ok: false,
        error:
          json?.error?.description ||
          `RazorpayX API returned HTTP ${res.status}`,
      };
    }

    return {
      ok: true,
      externalPayoutId: json.id,
      status: json.status || "processing",
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : "RazorpayX payout request failed",
    };
  }
}
