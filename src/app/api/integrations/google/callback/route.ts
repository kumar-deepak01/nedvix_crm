import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { consumeGoogleOAuthCallback } from "@/lib/integrations/core/google-oauth";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  if (errorParam || !code || !state) {
    return NextResponse.redirect(
      `${origin}/settings?tab=integrations&oauth_error=${encodeURIComponent(errorParam || "missing_code")}`,
    );
  }

  try {
    const ctx = await requireRole("admin");
    const res = await consumeGoogleOAuthCallback({
      admin: supabaseAdmin(),
      accountId: ctx.accountId,
      userId: ctx.userId,
      state,
      code,
    });

    if (!res.ok) {
      return NextResponse.redirect(
        `${origin}/settings?tab=integrations&oauth_error=${encodeURIComponent(res.error)}`,
      );
    }

    return NextResponse.redirect(`${origin}${res.redirectPath}`);
  } catch {
    return NextResponse.redirect(
      `${origin}/settings?tab=integrations&oauth_error=unauthorized`,
    );
  }
}
