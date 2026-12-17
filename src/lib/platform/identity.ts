import { createClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { isAccountRole, type AccountRole } from "@/lib/auth/roles";
import { safeNextPath } from "@/lib/auth/callback";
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
 * Authoritative server-side identity resolver.
 * Distinguishes platform-only admins, org users, dual-access users,
 * suspended/expired orgs, inactive admins, and unlinked users without
 * ever trusting client-side roles or creating dummy profiles.
 */
export async function resolveServerIdentity(): Promise<ResolvedIdentity> {
  const supabase = await createClient();
  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();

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
        .select("account_id, account_role")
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

    const rawProfile = profileRes.data;
    let orgInfo: ResolvedIdentity["organization"] = null;
    if (
      rawProfile?.account_id &&
      isAccountRole(rawProfile.account_role)
    ) {
      let { data: acc, error: accErr } = await admin
        .from("accounts")
        .select("status, activated_at, expires_at")
        .eq("id", rawProfile.account_id)
        .maybeSingle();

      if (accErr && (accErr.code === "42703" || accErr.code === "PGRST204")) {
        const fallback = await admin
          .from("accounts")
          .select("id")
          .eq("id", rawProfile.account_id)
          .maybeSingle();
        acc = fallback.data as typeof acc;
        accErr = fallback.error;
      }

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
        const restrictionCode = evaluateAccountRestriction(
          acc as AccountLifecycleRow,
        );
        orgInfo = {
          accountId: rawProfile.account_id as string,
          accountRole: rawProfile.account_role,
          restrictionCode,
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
}
