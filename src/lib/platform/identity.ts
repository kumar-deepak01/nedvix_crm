import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { isServerPerfEnabled } from "@/lib/performance/server-metrics";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { isAccountRole, type AccountRole } from "@/lib/auth/roles";
import { safeNextPath } from "@/lib/auth/callback";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import type { InitialAuthHydration } from "@/hooks/use-auth";
import {
  CRM_MODULE_IDS,
  isCrmModuleId,
  type CrmModuleId,
} from "./modules";
import { isPlatformRole, type PlatformRole } from "./admin-auth";
import {
  evaluateAccountRestriction,
  type AccountLifecycleRow,
  type AccountRestrictionCode,
} from "./lifecycle";

export type ResolvedIdentityKind =
  | "unauthenticated"
  | "platform_only_admin"
  | "dual_admin_and_org"
  | "organization_user"
  | "organization_restricted"
  | "inactive_platform_admin"
  | "no_access"
  | "temporary_error";

export interface ResolvedIdentity {
  kind: ResolvedIdentityKind;
  userId: string | null;
  email: string | null;
  emailVerified: boolean;
  platformAdmin: {
    role: PlatformRole;
    isActive: boolean;
  } | null;
  organization: {
    accountId: string;
    accountRole: AccountRole;
    restrictionCode: AccountRestrictionCode | null;
  } | null;
  defaultHomePath: string;
  errorMessage?: string;
  hydration?: InitialAuthHydration | null;
}

export function resolveDestinationForIdentity(
  identity: Pick<
    ResolvedIdentity,
    "kind" | "defaultHomePath"
  >,
  requestedPath?: string | null,
): string {
  const safeRequested = requestedPath
    ? safeNextPath(requestedPath, "")
    : "";

  switch (identity.kind) {
    case "unauthenticated":
      if (safeRequested.startsWith("/super-admin")) {
        return "/super-admin/login";
      }
      return "/login";
    case "platform_only_admin":
      if (safeRequested.startsWith("/super-admin")) {
        return safeRequested;
      }
      return "/super-admin";
    case "dual_admin_and_org":
      if (safeRequested) {
        return safeRequested;
      }
      return "/dashboard";
    case "organization_user":
    case "organization_restricted":
      if (safeRequested && !safeRequested.startsWith("/super-admin")) {
        return safeRequested;
      }
      return "/dashboard";
    case "inactive_platform_admin":
    case "no_access":
      return "/access-denied";
    case "temporary_error":
    default:
      return identity.defaultHomePath;
  }
}

/**
 * Authoritative server-side identity resolver (deduplicated per-request
 * via React.cache; never cached across requests or users).
 * Distinguishes platform-only admins, org users, dual-access users,
 * suspended/expired orgs, inactive admins, and unlinked users without
 * ever trusting client-side roles or creating dummy profiles.
 */
export const resolveServerIdentity = cache(
  async (): Promise<ResolvedIdentity> => {
  const perfEnabled = isServerPerfEnabled();
  const idStartMs = perfEnabled ? performance.now() : 0;
  const supabase = await createClient();
  const authStartMs = perfEnabled ? performance.now() : 0;
  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();
  if (perfEnabled) {
    console.debug("[perf:server]", {
      op: "resolveServerIdentity.getUser",
      durMs: Math.round((performance.now() - authStartMs) * 10) / 10,
      totalBeforeDbMs: Math.round((performance.now() - idStartMs) * 10) / 10,
    });
  }

  if (userErr || !user) {
    return {
      kind: "unauthenticated",
      userId: null,
      email: null,
      emailVerified: false,
      platformAdmin: null,
      organization: null,
      defaultHomePath: "/login",
    };
  }

  const emailVerified = Boolean(user.email && user.email_confirmed_at);

  try {
    const admin = supabaseAdmin();
    const [platformRes, profileRes] = await Promise.all([
      admin
        .from("platform_admins")
        .select("role, is_active")
        .eq("user_id", user.id)
        .maybeSingle(),
      admin
        .from("profiles")
        .select(
          "id, full_name, email, avatar_url, role, beta_features, account_id, account_role",
        )
        .eq("user_id", user.id)
        .maybeSingle(),
    ]);

    if (
      platformRes.error &&
      platformRes.error.code !== "42P01" &&
      platformRes.error.code !== "PGRST205"
    ) {
      return {
        kind: "temporary_error",
        userId: user.id,
        email: user.email ?? null,
        emailVerified,
        platformAdmin: null,
        organization: null,
        defaultHomePath: "/dashboard",
        errorMessage: platformRes.error.message,
      };
    }

    if (profileRes.error) {
      return {
        kind: "temporary_error",
        userId: user.id,
        email: user.email ?? null,
        emailVerified,
        platformAdmin: null,
        organization: null,
        defaultHomePath: "/dashboard",
        errorMessage: profileRes.error.message,
      };
    }

    const rawAdmin = platformRes.data;
    const hasAdminRow =
      Boolean(rawAdmin) && isPlatformRole(rawAdmin?.role);
    const activePlatformAdmin =
      hasAdminRow && rawAdmin?.is_active === true && emailVerified
        ? { role: rawAdmin.role as PlatformRole, isActive: true }
        : null;

    const rawProfile = profileRes.data as {
      id?: string;
      full_name?: string | null;
      email?: string | null;
      avatar_url?: string | null;
      role?: string | null;
      beta_features?: string[] | null;
      account_id: string | null;
      account_role: string | null;
    } | null;
    let orgInfo: ResolvedIdentity["organization"] = null;
    let hydration: InitialAuthHydration | null = null;
    if (
      rawProfile?.account_id &&
      isAccountRole(rawProfile.account_role)
    ) {
      const fetchEntitlements = async (): Promise<CrmModuleId[]> => {
        try {
          const { data: entData, error: entErr } = await admin
            .from("organization_entitlements")
            .select("locked_modules")
            .eq("account_id", rawProfile.account_id)
            .maybeSingle();

          if (entErr) {
            if (entErr.code === "42P01" || entErr.code === "PGRST205") {
              return [];
            }
            console.error(
              "[resolveServerIdentity] entitlements lookup failed, failing closed:",
              entErr.message,
            );
            return [...CRM_MODULE_IDS];
          }

          const raw = Array.isArray(entData?.locked_modules)
            ? entData.locked_modules
            : [];
          return raw.filter(isCrmModuleId);
        } catch {
          return [...CRM_MODULE_IDS];
        }
      };

      const [{ data: acc, error: accErr }, lockedModules] = await Promise.all([
        admin
          .from("accounts")
          .select("id, name, default_currency, status, activated_at, expires_at")
          .eq("id", rawProfile.account_id)
          .maybeSingle(),
        fetchEntitlements(),
      ]);

      if (accErr) {
        return {
          kind: "temporary_error",
          userId: user.id,
          email: user.email ?? null,
          emailVerified,
          platformAdmin: activePlatformAdmin,
          organization: null,
          defaultHomePath: "/dashboard",
          errorMessage: accErr.message,
        };
      }

      if (acc) {
        const accRow = acc as AccountLifecycleRow & {
          id?: string;
          name?: string | null;
          default_currency?: string | null;
        };
        const restrictionCode = evaluateAccountRestriction(accRow);
        orgInfo = {
          accountId: rawProfile.account_id as string,
          accountRole: rawProfile.account_role,
          restrictionCode,
        };
        hydration = {
          user: {
            id: user.id,
            email: user.email ?? null,
            created_at: user.created_at,
          },
          profile: {
            id: rawProfile.id ?? user.id,
            full_name: rawProfile.full_name ?? null,
            email: rawProfile.email ?? user.email ?? "",
            avatar_url: rawProfile.avatar_url ?? null,
            role: rawProfile.role ?? null,
            beta_features: Array.isArray(rawProfile.beta_features)
              ? rawProfile.beta_features
              : [],
            account_id: rawProfile.account_id,
            account_role: rawProfile.account_role,
          },
          account: {
            id: accRow.id ?? rawProfile.account_id,
            name: accRow.name ?? "",
            default_currency: accRow.default_currency ?? DEFAULT_CURRENCY,
            status: accRow.status ?? "active",
            activated_at: accRow.activated_at ?? null,
            expires_at: accRow.expires_at ?? null,
          },
          lockedModules,
        };
      }
    }

    if (activePlatformAdmin && orgInfo) {
      return {
        kind: "dual_admin_and_org",
        userId: user.id,
        email: user.email ?? null,
        emailVerified,
        platformAdmin: activePlatformAdmin,
        organization: orgInfo,
        defaultHomePath: "/dashboard",
        hydration,
      };
    }

    if (activePlatformAdmin) {
      return {
        kind: "platform_only_admin",
        userId: user.id,
        email: user.email ?? null,
        emailVerified,
        platformAdmin: activePlatformAdmin,
        organization: null,
        defaultHomePath: "/super-admin",
      };
    }

    if (orgInfo) {
      return {
        kind: orgInfo.restrictionCode
          ? "organization_restricted"
          : "organization_user",
        userId: user.id,
        email: user.email ?? null,
        emailVerified,
        platformAdmin: null,
        organization: orgInfo,
        defaultHomePath: "/dashboard",
        hydration,
      };
    }

    if (hasAdminRow && rawAdmin?.is_active !== true) {
      return {
        kind: "inactive_platform_admin",
        userId: user.id,
        email: user.email ?? null,
        emailVerified,
        platformAdmin: {
          role: rawAdmin.role as PlatformRole,
          isActive: false,
        },
        organization: null,
        defaultHomePath: "/access-denied",
      };
    }

    return {
      kind: "no_access",
      userId: user.id,
      email: user.email ?? null,
      emailVerified,
      platformAdmin: null,
      organization: null,
      defaultHomePath: "/access-denied",
    };
  } catch (err) {
    return {
      kind: "temporary_error",
      userId: user.id,
      email: user.email ?? null,
      emailVerified,
      platformAdmin: null,
      organization: null,
      defaultHomePath: "/dashboard",
      errorMessage:
        err instanceof Error ? err.message : "Failed to verify account access",
    };
  }
});
