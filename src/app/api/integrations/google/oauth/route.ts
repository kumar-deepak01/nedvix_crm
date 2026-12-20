import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  createGoogleOAuthUrl,
  type GoogleOAuthProvider,
} from "@/lib/integrations/core/google-oauth";

const VALID_PROVIDERS = new Set<GoogleOAuthProvider>([
  "google_sheets",
  "google_calendar",
  "google_ads",
]);

export async function GET(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider") as GoogleOAuthProvider | null;

    if (!provider || !VALID_PROVIDERS.has(provider)) {
      return NextResponse.json(
        { error: "Invalid Google OAuth provider." },
        { status: 400 },
      );
    }

    const res = await createGoogleOAuthUrl({
      admin: supabaseAdmin(),
      accountId: ctx.accountId,
      userId: ctx.userId,
      provider,
    });

    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: 400 });
    }

    return NextResponse.json({ url: res.url });
  } catch (err) {
    return toErrorResponse(err);
  }
}
