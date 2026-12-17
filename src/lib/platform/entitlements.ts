import { supabaseAdmin } from "@/lib/automations/admin-client";
import { CRM_MODULE_IDS, isCrmModuleId, type CrmModuleId } from "./modules";
import { isAccountActiveForBackground } from "./lifecycle";

const CACHE_TTL_MS = 15_000;

interface CacheEntry {
  lockedModules: Set<CrmModuleId>;
  expiresAt: number;
}

const entitlementCache = new Map<string, CacheEntry>();

export class FeatureLockedError extends Error {
  readonly status = 403 as const;
  readonly code = "FEATURE_LOCKED" as const;
  readonly module: CrmModuleId;

  constructor(moduleId: CrmModuleId) {
    super(`The ${moduleId} module is locked for this organization.`);
    this.name = "FeatureLockedError";
    this.module = moduleId;
  }
}

export function invalidateEntitlementCache(accountId: string): void {
  entitlementCache.delete(accountId);
}

/**
 * Fetch the set of locked modules for an organization (cached briefly
 * in-memory for hot webhook/cron paths and explicitly invalidated on
 * Super Admin entitlement mutations).
 */
export async function getAccountLockedModules(
  accountId: string,
): Promise<Set<CrmModuleId>> {
  const now = Date.now();
  const cached = entitlementCache.get(accountId);
  if (cached && cached.expiresAt > now) {
    return cached.lockedModules;
  }

  try {
    const admin = supabaseAdmin();
    const { data, error } = await admin
      .from("organization_entitlements")
      .select("locked_modules")
      .eq("account_id", accountId)
      .maybeSingle();

    if (error) {
      // Fail open only if migration 078 hasn't been applied yet (undefined table);
      // fail closed on unexpected DB errors so locked modules cannot be bypassed.
      if (error.code === "42P01" || error.code === "PGRST205") {
        return new Set();
      }
      console.error("[entitlements] lookup failed, failing closed:", error.message);
      return new Set(CRM_MODULE_IDS);
    }

    const raw = Array.isArray(data?.locked_modules) ? data.locked_modules : [];
    const set = new Set<CrmModuleId>(raw.filter(isCrmModuleId));
    entitlementCache.set(accountId, {
      lockedModules: set,
      expiresAt: now + CACHE_TTL_MS,
    });
    return set;
  } catch (err) {
    if (
      process.env.VITEST === "true" &&
      (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) &&
      err instanceof Error &&
      /supabaseUrl is required|SUPABASE_SERVICE_ROLE_KEY/i.test(err.message)
    ) {
      return new Set();
    }
    console.error("[entitlements] unexpected lookup error, failing closed:", err);
    return new Set(CRM_MODULE_IDS);
  }
}

export async function isAccountModuleEnabled(
  accountId: string,
  moduleId: CrmModuleId,
): Promise<boolean> {
  const [active, locked] = await Promise.all([
    isAccountActiveForBackground(accountId),
    getAccountLockedModules(accountId),
  ]);
  if (!active) return false;
  return !locked.has(moduleId);
}

export async function requireModuleEnabled(
  accountId: string,
  moduleId: CrmModuleId,
): Promise<void> {
  const enabled = await isAccountModuleEnabled(accountId, moduleId);
  if (!enabled) {
    throw new FeatureLockedError(moduleId);
  }
}
