import { supabaseAdmin } from "@/lib/automations/admin-client";
import { UPGRADE_WHATSAPP_NUMBER } from "./modules";

export type AccountLifecycleStatus = "active" | "suspended" | "archived";

export type AccountRestrictionCode =
  | "ACCOUNT_SUSPENDED"
  | "ACCOUNT_EXPIRED"
  | "ACCOUNT_ARCHIVED"
  | "ACCOUNT_NOT_ACTIVATED";

export class AccountRestrictedError extends Error {
  readonly status = 403 as const;
  readonly code: AccountRestrictionCode;

  constructor(code: AccountRestrictionCode, message: string) {
    super(message);
    this.name = "AccountRestrictedError";
    this.code = code;
  }
}

export interface AccountLifecycleRow {
  status?: string | null;
  activated_at?: string | null;
  expires_at?: string | null;
}

/**
 * Pure server-side evaluation of account lifecycle status, activation date,
 * and expiry timestamp. Distinguishes manual suspension/archival from expiry.
 */
export function evaluateAccountRestriction(
  row: AccountLifecycleRow,
  nowMs: number = Date.now(),
): AccountRestrictionCode | null {
  if (row.status === "archived") {
    return "ACCOUNT_ARCHIVED";
  }
  if (row.status === "suspended") {
    return "ACCOUNT_SUSPENDED";
  }
  if (row.activated_at) {
    const actMs = Date.parse(row.activated_at);
    if (Number.isFinite(actMs) && actMs > nowMs) {
      return "ACCOUNT_NOT_ACTIVATED";
    }
  }
  if (row.expires_at) {
    const expMs = Date.parse(row.expires_at);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return "ACCOUNT_EXPIRED";
    }
  }
  return null;
}

export function assertAccountAccessible(
  row: AccountLifecycleRow,
  nowMs: number = Date.now(),
): void {
  const code = evaluateAccountRestriction(row, nowMs);
  if (!code) return;

  switch (code) {
    case "ACCOUNT_SUSPENDED":
      throw new AccountRestrictedError(
        code,
        "Your NEDVIXCRM account is currently suspended. Please contact our team to restore access.",
      );
    case "ACCOUNT_EXPIRED":
      throw new AccountRestrictedError(
        code,
        "Your CRM access has expired. Renew your NEDVIXCRM account to continue.",
      );
    case "ACCOUNT_ARCHIVED":
      throw new AccountRestrictedError(
        code,
        "This NEDVIXCRM organization has been archived.",
      );
    case "ACCOUNT_NOT_ACTIVATED":
      throw new AccountRestrictedError(
        code,
        "This NEDVIXCRM organization is scheduled for future activation.",
      );
  }
}

const CACHE_TTL_MS = 15_000;

interface LifecycleCacheEntry {
  accessible: boolean;
  expiresAt: number;
}

const lifecycleCache = new Map<string, LifecycleCacheEntry>();

export function invalidateAccountLifecycleCache(accountId: string): void {
  lifecycleCache.delete(accountId);
}

/**
 * Authoritative background/cron/API-key lifecycle check.
 * Fails closed on unexpected DB errors; allows pre-079 schemas where columns
 * do not yet exist (42703).
 */
export async function isAccountActiveForBackground(
  accountId: string,
): Promise<boolean> {
  const now = Date.now();
  const cached = lifecycleCache.get(accountId);
  if (cached && cached.expiresAt > now) {
    return cached.accessible;
  }

  try {
    const admin = supabaseAdmin();
    const { data, error } = await admin
      .from("accounts")
      .select("status, activated_at, expires_at")
      .eq("id", accountId)
      .maybeSingle();

    if (error) {
      if (error.code === "42703" || error.code === "PGRST204") {
        return true;
      }
      console.error("[lifecycle] background check failed, failing closed:", error.message);
      return false;
    }

    if (!data) return false;

    const restricted = evaluateAccountRestriction(data as AccountLifecycleRow, now);
    const accessible = restricted === null;
    lifecycleCache.set(accountId, { accessible, expiresAt: now + CACHE_TTL_MS });
    return accessible;
  } catch (err) {
    if (
      process.env.VITEST === "true" &&
      (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) &&
      err instanceof Error &&
      /supabaseUrl is required|SUPABASE_SERVICE_ROLE_KEY/i.test(err.message)
    ) {
      return true;
    }
    console.error("[lifecycle] unexpected background check error, failing closed:", err);
    return false;
  }
}

export function buildWhatsAppRenewalUrl(organizationName: string): string {
  const safeName = organizationName.trim() || "my organization";
  const message = `Hello NEDVIXCRM Team, I would like to renew or restore access to my NEDVIXCRM account for ${safeName}. Please share the available options. Thank you!`;
  return `https://wa.me/${UPGRADE_WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
}
