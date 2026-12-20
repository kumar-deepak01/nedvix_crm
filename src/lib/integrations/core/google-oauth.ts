import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt, encrypt } from "@/lib/whatsapp/encryption";

export type GoogleOAuthProvider =
  | "google_sheets"
  | "google_calendar"
  | "google_ads";

export const GOOGLE_OAUTH_SCOPES: Record<GoogleOAuthProvider, string[]> = {
  google_sheets: [
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/drive.file",
  ],
  google_calendar: [
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/calendar.readonly",
  ],
  google_ads: ["https://www.googleapis.com/auth/adwords"],
};

function hashState(rawState: string): string {
  return crypto.createHash("sha256").update(rawState).digest("hex");
}

function getGoogleOAuthCredentials(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} | null {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  const baseUrl =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    "http://localhost:3000";
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: `${baseUrl.replace(/\/+$/, "")}/api/integrations/google/callback`,
  };
}

export async function createGoogleOAuthUrl(params: {
  admin: SupabaseClient;
  accountId: string;
  userId: string;
  provider: GoogleOAuthProvider;
}): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    return {
      ok: false,
      error:
        "Google OAuth is not configured on this server (missing GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET).",
    };
  }

  const rawState = crypto.randomBytes(32).toString("base64url");
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");

  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const { error } = await params.admin.from("integration_oauth_states").insert({
    state_hash: hashState(rawState),
    account_id: params.accountId,
    user_id: params.userId,
    provider: params.provider,
    code_verifier: codeVerifier,
    redirect_path: `/settings?tab=integrations&provider=${params.provider}`,
    expires_at: expiresAt,
  });

  if (error) {
    return { ok: false, error: "Failed to initialize Google OAuth state." };
  }

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", creds.clientId);
  authUrl.searchParams.set("redirect_uri", creds.redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", GOOGLE_OAUTH_SCOPES[params.provider].join(" "));
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");
  authUrl.searchParams.set("state", rawState);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");

  return { ok: true, url: authUrl.toString() };
}

export async function consumeGoogleOAuthCallback(params: {
  admin: SupabaseClient;
  accountId: string;
  userId: string;
  state: string;
  code: string;
}): Promise<
  | { ok: true; provider: GoogleOAuthProvider; redirectPath: string }
  | { ok: false; error: string }
> {
  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    return { ok: false, error: "Google OAuth credentials not configured." };
  }

  const stateHash = hashState(params.state);
  const { data: stateRow, error: stateErr } = await params.admin
    .from("integration_oauth_states")
    .select("*")
    .eq("state_hash", stateHash)
    .maybeSingle();

  if (
    stateErr ||
    !stateRow ||
    stateRow.consumed_at ||
    new Date(stateRow.expires_at) < new Date() ||
    stateRow.account_id !== params.accountId ||
    stateRow.user_id !== params.userId
  ) {
    return { ok: false, error: "Invalid, expired, or mismatched OAuth state." };
  }

  // Single-use atomic consumption
  const { data: consumed } = await params.admin
    .from("integration_oauth_states")
    .update({ consumed_at: new Date().toISOString() })
    .eq("state_hash", stateHash)
    .is("consumed_at", null)
    .select("state_hash")
    .maybeSingle();

  if (!consumed) {
    return { ok: false, error: "OAuth state already consumed." };
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code: params.code,
      code_verifier: stateRow.code_verifier,
      grant_type: "authorization_code",
      redirect_uri: creds.redirectUri,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  const tokenJson = (await tokenRes.json().catch(() => null)) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
  } | null;

  if (!tokenRes.ok || !tokenJson?.access_token) {
    return {
      ok: false,
      error: tokenJson?.error_description || "Google OAuth token exchange failed.",
    };
  }

  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + (tokenJson.expires_in ?? 3600) * 1000,
  ).toISOString();

  await params.admin.from("organization_integrations").upsert(
    {
      account_id: params.accountId,
      provider: stateRow.provider,
      status: "connected",
      encrypted_access_token: encrypt(tokenJson.access_token),
      ...(tokenJson.refresh_token
        ? { encrypted_refresh_token: encrypt(tokenJson.refresh_token) }
        : {}),
      token_expires_at: expiresAt,
      last_verified_at: now.toISOString(),
      last_error: null,
      connected_by: params.userId,
      updated_at: now.toISOString(),
    },
    { onConflict: "account_id,provider" },
  );

  return {
    ok: true,
    provider: stateRow.provider as GoogleOAuthProvider,
    redirectPath: stateRow.redirect_path,
  };
}

/**
 * Returns a valid decrypted Google access token, automatically refreshing via
 * encrypted_refresh_token when expired. Marks `action_required` if revoked.
 */
export async function getValidGoogleAccessToken(
  admin: SupabaseClient,
  accountId: string,
  provider: GoogleOAuthProvider,
): Promise<{ ok: true; accessToken: string; config: Record<string, unknown> } | { ok: false; error: string }> {
  const { data: row } = await admin
    .from("organization_integrations")
    .select(
      "id, status, encrypted_access_token, encrypted_refresh_token, token_expires_at, config",
    )
    .eq("account_id", accountId)
    .eq("provider", provider)
    .maybeSingle();

  if (!row || !row.encrypted_access_token) {
    return { ok: false, error: `${provider} is not connected.` };
  }

  const config = (row.config ?? {}) as Record<string, unknown>;
  const expiresAtMs = row.token_expires_at
    ? new Date(row.token_expires_at).getTime()
    : 0;
  const isExpiring = expiresAtMs > 0 && expiresAtMs - Date.now() < 120_000;

  if (!isExpiring) {
    try {
      return {
        ok: true,
        accessToken: decrypt(row.encrypted_access_token),
        config,
      };
    } catch {
      return { ok: false, error: "Stored Google token could not be decrypted." };
    }
  }

  const creds = getGoogleOAuthCredentials();
  if (!creds || !row.encrypted_refresh_token) {
    try {
      return {
        ok: true,
        accessToken: decrypt(row.encrypted_access_token),
        config,
      };
    } catch {
      return { ok: false, error: "Google token expired and no refresh token is available." };
    }
  }

  let refreshToken: string;
  try {
    refreshToken = decrypt(row.encrypted_refresh_token);
  } catch {
    return { ok: false, error: "Refresh token decryption failed." };
  }

  const refreshRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(10_000),
  });

  const refreshJson = (await refreshRes.json().catch(() => null)) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
  } | null;

  if (!refreshRes.ok || !refreshJson?.access_token) {
    await admin
      .from("organization_integrations")
      .update({
        status: "action_required",
        last_error: refreshJson?.error || "Google authorization expired or revoked.",
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id);
    return {
      ok: false,
      error: refreshJson?.error || "Google authorization expired or revoked.",
    };
  }

  const nextExpiry = new Date(
    Date.now() + (refreshJson.expires_in ?? 3600) * 1000,
  ).toISOString();
  await admin
    .from("organization_integrations")
    .update({
      encrypted_access_token: encrypt(refreshJson.access_token),
      token_expires_at: nextExpiry,
      last_error: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", row.id);

  return { ok: true, accessToken: refreshJson.access_token, config };
}
