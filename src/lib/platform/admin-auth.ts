import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { checkRateLimit } from "@/lib/rate-limit";

export type PlatformRole = "owner" | "admin";

export const PLATFORM_ROLES: readonly PlatformRole[] = ["admin", "owner"] as const;

/** Sensitive mutations require a sign-in within the last 30 minutes. */
export const RECENT_AUTH_WINDOW_MS = 30 * 60 * 1000;

export class PlatformAdminError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "PlatformAdminError";
    this.status = status;
    this.code = code;
  }
}

export function platformErrorResponse(err: unknown): NextResponse {
  if (err instanceof PlatformAdminError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: err.status },
    );
  }
  console.error("[super-admin] unexpected error:", err);
  return NextResponse.json(
    { error: "Internal server error", code: "INTERNAL_ERROR" },
    { status: 500 },
  );
}

export function platformRoleRank(role: PlatformRole): number {
  return role === "owner" ? 2 : 1;
}

export function isPlatformRole(value: unknown): value is PlatformRole {
  return value === "owner" || value === "admin";
}

/**
 * Enforce same-origin on state-changing Super Admin requests (CSRF defense).
 */
export function validateSameOrigin(request: Request): void {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return;
  }

  const originHeader = request.headers.get("origin");
  const refererHeader = request.headers.get("referer");
  const candidate = originHeader || refererHeader;

  if (!candidate) {
    throw new PlatformAdminError(
      403,
      "CSRF_REJECTED",
      "Missing Origin or Referer header on privileged mutation",
    );
  }

  let candidateHost: string;
  try {
    candidateHost = new URL(candidate).host.toLowerCase();
  } catch {
    throw new PlatformAdminError(
      403,
      "CSRF_REJECTED",
      "Invalid Origin or Referer header",
    );
  }

  const allowedHosts = new Set<string>();
  const hostHeader = request.headers.get("host");
  const forwardedHost = request.headers.get("x-forwarded-host");
  if (hostHeader) allowedHosts.add(hostHeader.toLowerCase());
  if (forwardedHost) {
    for (const h of forwardedHost.split(",")) {
      const trimmed = h.trim().toLowerCase();
      if (trimmed) allowedHosts.add(trimmed);
    }
  }
  if (process.env.NEXT_PUBLIC_SITE_URL) {
    try {
      allowedHosts.add(new URL(process.env.NEXT_PUBLIC_SITE_URL).host.toLowerCase());
    } catch {
      // ignore invalid env URL
    }
  }
  if (process.env.VERCEL_URL) {
    allowedHosts.add(process.env.VERCEL_URL.toLowerCase());
  }

  if (allowedHosts.size === 0 || !allowedHosts.has(candidateHost)) {
    throw new PlatformAdminError(
      403,
      "CSRF_REJECTED",
      "Cross-origin request rejected",
    );
  }
}

export interface PlatformRateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: string;
}

/**
 * Distributed Postgres-backed rate limit for privileged Super Admin endpoints.
 * Falls back to in-memory limiting only if the RPC is unavailable.
 */
export async function checkPlatformRateLimit(
  bucketKey: string,
  limit: number,
  windowSeconds: number,
): Promise<PlatformRateLimitResult> {
  try {
    const admin = supabaseAdmin();
    const { data, error } = await admin.rpc("check_platform_rate_limit", {
      p_bucket_key: bucketKey,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    });

    if (!error && Array.isArray(data) && data.length > 0) {
      const row = data[0] as {
        allowed: boolean;
        remaining: number;
        reset_at: string;
      };
      return {
        allowed: Boolean(row.allowed),
        remaining: Number(row.remaining ?? 0),
        resetAt: String(row.reset_at ?? new Date().toISOString()),
      };
    }
  } catch {
    // Fall through to in-memory limiter.
  }

  const local = checkRateLimit(bucketKey, {
    limit,
    windowMs: windowSeconds * 1000,
  });
  return {
    allowed: local.success,
    remaining: local.remaining,
    resetAt: new Date(local.reset).toISOString(),
  };
}

export async function enforcePlatformRateLimit(
  bucketKey: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  const res = await checkPlatformRateLimit(bucketKey, limit, windowSeconds);
  if (!res.allowed) {
    throw new PlatformAdminError(
      429,
      "RATE_LIMITED",
      "Too many privileged requests. Please try again shortly.",
    );
  }
}

export interface PlatformAdminContext {
  user: User;
  userId: string;
  email: string;
  role: PlatformRole;
  mfaVerified: boolean;
  lastSignInAt: string | null;
}

export interface RequirePlatformAdminOptions {
  minRole?: PlatformRole;
  requireRecentAuth?: boolean;
  request?: Request;
}

/**
 * Authoritative server-side guard for all /super-admin pages, APIs, and RPCs.
 *
 * - Validates verified Supabase Auth user via getUser()
 * - Checks email_confirmed_at is non-null
 * - Queries public.platform_admins via service_role (never trusts metadata or org roles)
 * - Enforces MFA when enrolled (or when SUPER_ADMIN_REQUIRE_MFA=true)
 * - Optionally enforces recent authentication for sensitive mutations
 * - Optionally enforces same-origin CSRF checks when `request` is passed
 */
export async function requirePlatformAdmin(
  options: RequirePlatformAdminOptions = {},
): Promise<PlatformAdminContext> {
  const { minRole = "admin", requireRecentAuth = false, request } = options;

  if (request) {
    validateSameOrigin(request);
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();

  if (userErr || !user) {
    throw new PlatformAdminError(401, "UNAUTHORIZED", "Authentication required");
  }

  if (!user.email || !user.email_confirmed_at) {
    throw new PlatformAdminError(
      403,
      "EMAIL_UNVERIFIED",
      "Verified email address required for platform administration",
    );
  }

  const adminClient = supabaseAdmin();
  const { data: adminRow, error: adminErr } = await adminClient
    .from("platform_admins")
    .select("user_id, role, is_active")
    .eq("user_id", user.id)
    .maybeSingle();

  if (adminErr) {
    console.error("[requirePlatformAdmin] lookup failed:", adminErr.message);
    throw new PlatformAdminError(
      500,
      "INTERNAL_ERROR",
      "Failed to verify platform administrator status",
    );
  }

  if (
    !adminRow ||
    adminRow.is_active !== true ||
    !isPlatformRole(adminRow.role)
  ) {
    throw new PlatformAdminError(
      403,
      "FORBIDDEN",
      "Platform administrator access required",
    );
  }

  if (platformRoleRank(adminRow.role) < platformRoleRank(minRole)) {
    throw new PlatformAdminError(
      403,
      "FORBIDDEN",
      `Platform ${minRole} privileges required`,
    );
  }

  const { data: aalData } =
    await supabase.auth.mfa.getAuthenticatorAssuranceLevel();

  const currentLevel = aalData?.currentLevel ?? null;
  const nextLevel = aalData?.nextLevel ?? null;
  const mfaVerified = currentLevel === "aal2";

  if (nextLevel === "aal2" && currentLevel !== "aal2") {
    throw new PlatformAdminError(
      403,
      "MFA_REQUIRED",
      "Multi-factor authentication verification is required",
    );
  }

  if (process.env.SUPER_ADMIN_REQUIRE_MFA === "true" && !mfaVerified) {
    throw new PlatformAdminError(
      403,
      "MFA_REQUIRED",
      "MFA enrollment and verification are required for platform administrators",
    );
  }

  const lastSignInAt = user.last_sign_in_at ?? null;
  if (requireRecentAuth) {
    const signInMs = lastSignInAt ? Date.parse(lastSignInAt) : NaN;
    if (
      !Number.isFinite(signInMs) ||
      Date.now() - signInMs > RECENT_AUTH_WINDOW_MS
    ) {
      throw new PlatformAdminError(
        403,
        "RECENT_AUTH_REQUIRED",
        "Recent authentication is required for this sensitive action. Please sign in again.",
      );
    }
  }

  return {
    user,
    userId: user.id,
    email: user.email,
    role: adminRow.role,
    mfaVerified,
    lastSignInAt,
  };
}
