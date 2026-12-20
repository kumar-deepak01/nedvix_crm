import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";
import {
  metaConnect,
  oauthStore,
  readConnectedWabaForAccount,
  verifyAndSaveMetaOnboarding,
} from "@/lib/integrations/meta-ads/connect";
import { decrypt, encrypt } from "@/lib/whatsapp/encryption";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolvePublicOrigin(): string | null {
  const raw =
    process.env.CRM_PUBLIC_ORIGIN?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    "https://nedvixcrm.nedvixventures.online";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function resolveGraphVersion(): string {
  const raw =
    process.env.META_GRAPH_VERSION?.trim() ||
    process.env.META_GRAPH_API_VERSION?.trim() ||
    "v26.0";
  return /^v\d+\.0$/.test(raw) ? raw : "v26.0";
}

async function handleMetaConnectRequest(request: Request): Promise<Response> {
  const origin = resolvePublicOrigin();
  // Exclusively use Meta Ads OAuth credentials; never fall back to WhatsApp's META_APP_ID / META_APP_SECRET.
  const appId = process.env.META_ADS_APP_ID?.trim() || "";
  const appSecret = process.env.META_ADS_APP_SECRET?.trim() || "";
  const configId = process.env.META_LOGIN_CONFIG_ID?.trim() || "";
  const version = resolveGraphVersion();

  if (!origin || !appId || !appSecret || !configId) {
    return NextResponse.json(
      {
        error:
          "Meta OAuth onboarding is not configured on this server. Use Manual setup below.",
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
        },
      },
    );
  }

  const adminDb = supabaseAdmin();
  const handler = metaConnect({
    origin,
    version,
    appId,
    appSecret,
    configId,
    store: oauthStore(adminDb, encrypt, decrypt),
    admin: async () => {
      try {
        const ctx = await requireRole("admin");
        const active = await isAccountActiveForBackground(ctx.accountId);
        if (!active) return null;
        const wabaId = await readConnectedWabaForAccount(adminDb, ctx.accountId);
        return {
          allowed: true,
          userId: ctx.userId,
          accountId: ctx.accountId,
          wabaId,
        };
      } catch {
        return null;
      }
    },
    saveVerified: async (ctx, selection) =>
      verifyAndSaveMetaOnboarding(adminDb, ctx, selection),
  });

  return handler(request);
}

export async function GET(request: Request) {
  return handleMetaConnectRequest(request);
}

export async function POST(request: Request) {
  return handleMetaConnectRequest(request);
}
