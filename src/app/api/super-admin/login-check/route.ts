import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  isPlatformRole,
  platformErrorResponse,
  validateSameOrigin,
} from "@/lib/platform/admin-auth";
import { getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Post-sign-in verification & persistent rate-limit gate for /super-admin/login.
 * Called before signing in (action: "precheck") or after signInWithPassword (action: "verify").
 */
export async function POST(request: Request) {
  try {
    validateSameOrigin(request);
    const ip = getClientIp(request);

    const body = (await request.json().catch(() => null)) as {
      action?: unknown;
      email?: unknown;
    } | null;

    const emailKey =
      typeof body?.email === "string"
        ? body.email.trim().toLowerCase().slice(0, 120)
        : "unknown";

    await enforcePlatformRateLimit(`sa:login:ip:${ip}`, 15, 300);
    if (emailKey !== "unknown") {
      await enforcePlatformRateLimit(`sa:login:email:${emailKey}`, 10, 300);
    }

    if (body?.action === "precheck") {
      return NextResponse.json({ ok: true });
    }

    const supabase = await createClient();
    const {
      data: { user },
      error: userErr,
    } = await supabase.auth.getUser();

    if (userErr || !user || !user.email_confirmed_at) {
      return NextResponse.json(
        { error: "Verified authentication session required.", code: "UNAUTHORIZED" },
        { status: 401 },
      );
    }

    const admin = supabaseAdmin();
    const { data: adminRow } = await admin
      .from("platform_admins")
      .select("user_id, role, is_active")
      .eq("user_id", user.id)
      .maybeSingle();

    if (!adminRow || adminRow.is_active !== true || !isPlatformRole(adminRow.role)) {
      await supabase.auth.signOut().catch(() => {});
      return NextResponse.json(
        {
          error: "This account is not an active NEDVIXCRM platform administrator.",
          code: "FORBIDDEN",
        },
        { status: 403 },
      );
    }

    const { data: aalData } =
      await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    const mfaRequired =
      (aalData?.nextLevel === "aal2" && aalData?.currentLevel !== "aal2") ||
      (process.env.SUPER_ADMIN_REQUIRE_MFA === "true" &&
        aalData?.currentLevel !== "aal2");

    return NextResponse.json({
      ok: true,
      role: adminRow.role,
      mfaRequired,
      hasMfaFactor: aalData?.nextLevel === "aal2",
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
