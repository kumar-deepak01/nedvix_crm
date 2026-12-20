import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { verifyMetaDatasetConnection } from "@/lib/integrations/meta-ads/capi";
import {
  DEFAULT_META_ADS_CONFIG,
  normalizeMetaAdsConfig,
} from "@/lib/integrations/meta-ads/types";
import { decrypt, encrypt } from "@/lib/whatsapp/encryption";

const COOKIE_NAME = "__Host-nedvix-meta";
const BASE_PATH = "/api/integrations/meta-ads/connect";
const RESPONSE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const randomHexKey = () => randomBytes(32).toString("hex");
const sha256Hex = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const isNumericId = (value: unknown): value is string =>
  typeof value === "string" && /^\d{1,30}$/.test(value);

function requireOk(condition: unknown): asserts condition {
  if (!condition) throw new Error("invalid");
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: RESPONSE_HEADERS });
}

function redirectResponse(url: string, cookieValue = ""): Response {
  return new Response(null, {
    status: 303,
    headers: {
      ...RESPONSE_HEADERS,
      Location: String(url),
      "Set-Cookie": `${COOKIE_NAME}=${cookieValue}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${cookieValue ? 600 : 0}`,
    },
  });
}

export interface MetaAssetItem {
  id: string;
  name: string;
}

export interface MetaAdminContext {
  allowed: boolean;
  userId: string;
  accountId: string;
  wabaId: string | null;
}

export interface MetaConnectSelection {
  businessId: string;
  wabaId: string;
  datasetId: string;
  adAccountId: string | null;
  token: string;
  expiresAt: string | null;
  consent: true;
  eventSharing: false;
}

export interface MetaOAuthScope {
  account_id: string;
  user_id: string;
}

export interface MetaOAuthStore {
  create(
    scope: MetaOAuthScope,
    provider: "meta_login" | "meta_setup",
    stateHash: string,
    payload: Record<string, unknown>,
  ): Promise<void>;
  read(
    scope: MetaOAuthScope,
    provider: "meta_login" | "meta_setup",
    stateHash: string,
  ): Promise<Record<string, unknown> | null>;
  take(
    scope: MetaOAuthScope,
    provider: "meta_login" | "meta_setup",
    stateHash: string,
  ): Promise<Record<string, unknown> | null>;
}

export interface MetaConnectConfig {
  origin: string;
  version: string;
  appId: string;
  appSecret: string;
  configId: string;
  admin: (req: Request) => Promise<MetaAdminContext | null>;
  store: MetaOAuthStore;
  saveVerified: (
    ctx: MetaAdminContext,
    selection: MetaConnectSelection,
  ) => Promise<boolean>;
  http?: typeof fetch;
}

export function metaConnect({
  origin,
  version,
  appId,
  appSecret,
  configId,
  admin,
  store,
  saveVerified,
  http = fetch,
}: MetaConnectConfig) {
  requireOk(
    new URL(origin).origin === origin &&
      origin.startsWith("https://") &&
      /^v\d+\.0$/.test(version) &&
      isNumericId(appId) &&
      isNumericId(configId) &&
      Boolean(appSecret),
  );

  const callbackUrl = `${origin}${BASE_PATH}`;
  const settingsBase = `${origin}/settings?tab=integrations&meta=`;

  async function graph(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const res = await http(`https://graph.facebook.com/${version}/${path}`, {
      ...init,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    requireOk(res.ok);
    const data = (await res.json()) as Record<string, unknown> | null;
    requireOk(data && !data.error);
    return data;
  }

  async function listAssets(
    edge: string,
    token: string,
    isAds = false,
  ): Promise<MetaAssetItem[]> {
    const items = new Map<string, MetaAssetItem>();
    const query = new URLSearchParams({
      fields: isAds ? "account_id,name" : "id,name",
      limit: "100",
    });

    for (let page = 0; page < 10; page++) {
      const payload = await graph(`${edge}?${query.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const rows = payload.data;
      requireOk(Array.isArray(rows));

      for (const row of rows as Array<Record<string, unknown>>) {
        const id = isAds ? row.account_id : row.id;
        if (isNumericId(id)) {
          items.set(id, {
            id,
            name: String(row.name || id).slice(0, 150),
          });
        }
      }

      const paging = payload.paging as
        | { next?: string; cursors?: { after?: string } }
        | undefined;
      if (!paging?.next) {
        return [...items.values()];
      }
      // Never follow a URL provided by an upstream response.
      requireOk(paging.cursors?.after);
      query.set("after", paging.cursors.after);
    }

    throw new Error("pagination");
  }

  async function discoverAssets(
    businessId: string,
    token: string,
    ctx: MetaAdminContext,
  ): Promise<{ wabas: MetaAssetItem[]; ads: MetaAssetItem[] | null }> {
    const businesses = await listAssets("me/businesses", token);
    requireOk(isNumericId(businessId) && businesses.some((b) => b.id === businessId));

    const [ownedWabas, ownedAds] = await Promise.all([
      listAssets(`${businessId}/owned_whatsapp_business_accounts`, token),
      listAssets(`${businessId}/owned_ad_accounts`, token, true).catch(() => null),
    ]);

    return {
      wabas: ownedWabas.filter((w) => w.id === ctx.wabaId),
      ads: ownedAds,
    };
  }

  async function discoverDataset(wabaId: string, token: string): Promise<string> {
    const payload = await graph(`${wabaId}/dataset`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const dataArr = payload.data as Array<{ dataset_id?: unknown }> | undefined;
    const id = payload.dataset_id ?? dataArr?.[0]?.dataset_id;
    requireOk(isNumericId(id));
    return id;
  }

  return async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const isGet = req.method === "GET";

    try {
      requireOk(url.origin === origin && url.pathname === BASE_PATH);
      if (
        !isGet &&
        (req.method !== "POST" ||
          req.headers.get("origin") !== origin ||
          req.headers.get("content-type")?.split(";")[0] !== "application/json")
      ) {
        return jsonResponse({ error: "Forbidden" }, 403);
      }

      const ctx = await admin(req);
      if (!ctx?.accountId || !ctx.userId || ctx.allowed !== true) {
        return jsonResponse({ error: "Access denied" }, 403);
      }

      const data = (isGet ? {} : await req.json()) as Record<string, unknown>;
      const scope: MetaOAuthScope = {
        account_id: ctx.accountId,
        user_id: ctx.userId,
      };
      const sessionCookie = req.headers
        .get("cookie")
        ?.split(/;\s*/)
        .find((c) => c.startsWith(`${COOKIE_NAME}=`))
        ?.slice(COOKIE_NAME.length + 1);

      if (data.action === "start") {
        requireOk(isNumericId(ctx.wabaId));
        const nonce = randomHexKey();
        const state = randomHexKey();
        await store.create(scope, "meta_login", sha256Hex(nonce + state), {});
        const loginUrl = new URL(
          `https://www.facebook.com/${version}/dialog/oauth`,
        );
        loginUrl.search = new URLSearchParams({
          client_id: appId,
          config_id: configId,
          redirect_uri: callbackUrl,
          response_type: "code",
          state,
        }).toString();

        const res = jsonResponse({ url: loginUrl.href });
        res.headers.set(
          "Set-Cookie",
          `${COOKIE_NAME}=${nonce}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=600`,
        );
        return res;
      }

      requireOk(/^[a-f0-9]{64}$/.test(sessionCookie || ""));

      if (isGet) {
        const state = url.searchParams.get("state");
        requireOk(/^[a-f0-9]{64}$/.test(state || ""));
        requireOk(
          await store.take(
            scope,
            "meta_login",
            sha256Hex(`${sessionCookie}${state}`),
          ),
        );

        if (url.searchParams.has("error")) {
          return redirectResponse(`${settingsBase}cancelled`);
        }

        const code = url.searchParams.get("code");
        requireOk(typeof code === "string" && code.length > 0 && code.length < 4096);

        const tokenPayload = await graph("oauth/access_token", {
          method: "POST",
          body: new URLSearchParams({
            client_id: appId,
            client_secret: appSecret,
            redirect_uri: callbackUrl,
            code,
          }),
        });

        const accessToken = tokenPayload.access_token;
        requireOk(typeof accessToken === "string" && accessToken.length > 0);

        const setupId = randomHexKey();
        const ttl = tokenPayload.expires_in;
        if (ttl != null) {
          requireOk(typeof ttl === "number" && Number.isSafeInteger(ttl) && ttl > 0);
        }

        await store.create(scope, "meta_setup", sha256Hex(setupId), {
          token: accessToken,
          expiresAt:
            typeof ttl === "number"
              ? new Date(Date.now() + ttl * 1000).toISOString()
              : null,
        });

        return redirectResponse(`${settingsBase}select`, setupId);
      }

      if (data.action === "cancel") {
        await store.take(scope, "meta_setup", sha256Hex(sessionCookie!));
        const res = jsonResponse({ cancelled: true });
        res.headers.set(
          "Set-Cookie",
          redirectResponse(settingsBase).headers.get("Set-Cookie") || "",
        );
        return res;
      }

      const cred = await store.read(scope, "meta_setup", sha256Hex(sessionCookie!));
      const token = cred?.token;
      const expiresAt =
        typeof cred?.expiresAt === "string" ? cred.expiresAt : null;
      requireOk(
        typeof token === "string" &&
          token.length > 0 &&
          (!expiresAt || Date.parse(expiresAt) > Date.now()),
      );

      if (data.action === "businesses") {
        return jsonResponse({ businesses: await listAssets("me/businesses", token) });
      }

      const businessId = String(data.businessId ?? "");
      const wabaId = String(data.wabaId ?? "");
      const datasetId = String(data.datasetId ?? "");
      const adAccountId =
        typeof data.adAccountId === "string" ? data.adAccountId : "";

      const discovered = await discoverAssets(businessId, token, ctx);
      if (data.action === "assets") {
        return jsonResponse(discovered);
      }

      requireOk(discovered.wabas.some((w) => w.id === wabaId));
      const verifiedDatasetId = await discoverDataset(wabaId, token);
      if (data.action === "dataset") {
        return jsonResponse({ datasetId: verifiedDatasetId });
      }

      requireOk(
        data.action === "connect" &&
          data.consent === true &&
          verifiedDatasetId === datasetId &&
          (!adAccountId || discovered.ads?.some((a) => a.id === adAccountId)),
      );

      const consumed = await store.take(
        scope,
        "meta_setup",
        sha256Hex(sessionCookie!),
      );
      requireOk(consumed?.token === token);

      const saved = await saveVerified(ctx, {
        businessId,
        wabaId,
        datasetId,
        adAccountId: adAccountId || null,
        token,
        expiresAt,
        consent: true,
        eventSharing: false,
      });
      requireOk(saved === true);

      const res = jsonResponse({ connected: true, eventSharing: false });
      res.headers.set(
        "Set-Cookie",
        redirectResponse(settingsBase).headers.get("Set-Cookie") || "",
      );
      return res;
    } catch {
      return isGet
        ? redirectResponse(`${settingsBase}failed`)
        : jsonResponse(
            {
              error:
                "Setup incomplete. Check permissions and the linked WhatsApp dataset, or reconnect.",
            },
            400,
          );
    }
  };
}

/**
 * Supabase adapter for temporary Meta OAuth state and setup credentials.
 * Uses `integration_oauth_states` (migration 089) with AES-256-GCM encryption
 * at rest and atomic single-use consumption.
 */
export function oauthStore(
  db: SupabaseClient,
  encryptFn: (plain: string) => Promise<string> | string = encrypt,
  decryptFn: (cipher: string) => Promise<string> | string = decrypt,
): MetaOAuthStore {
  const table = "integration_oauth_states";

  async function lookup(
    scope: MetaOAuthScope,
    provider: "meta_login" | "meta_setup",
    stateHash: string,
    take: boolean,
  ): Promise<Record<string, unknown> | null> {
    const filter = { ...scope, provider, state_hash: stateHash };
    const nowIso = new Date().toISOString();

    const { data, error } = await db
      .from(table)
      .select("code_verifier")
      .match(filter)
      .is("consumed_at", null)
      .gt("expires_at", nowIso)
      .maybeSingle();

    if (error || !data) return null;

    if (take) {
      const claim = await db
        .from(table)
        .update({ consumed_at: nowIso, code_verifier: "consumed" })
        .match(filter)
        .is("consumed_at", null)
        .gt("expires_at", new Date().toISOString())
        .select("state_hash")
        .maybeSingle();
      if (claim.error || !claim.data) return null;
    }

    const plain = await decryptFn(String(data.code_verifier));
    return JSON.parse(plain) as Record<string, unknown>;
  }

  return {
    async create(scope, provider, stateHash, payload) {
      const cipher = await encryptFn(JSON.stringify(payload));
      const { error } = await db.from(table).insert({
        ...scope,
        provider,
        state_hash: stateHash,
        code_verifier: cipher,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      });
      requireOk(!error);
    },
    read: (scope, provider, stateHash) =>
      lookup(scope, provider, stateHash, false),
    take: (scope, provider, stateHash) =>
      lookup(scope, provider, stateHash, true),
  };
}

/**
 * Resolves the organization's server-side connected WhatsApp Business Account ID.
 * Never derived from browser input.
 */
export async function readConnectedWabaForAccount(
  db: SupabaseClient,
  accountId: string,
): Promise<string | null> {
  const { data } = await db
    .from("whatsapp_config")
    .select("waba_id")
    .eq("account_id", accountId)
    .maybeSingle();
  const wabaId = data?.waba_id?.trim();
  return wabaId && isNumericId(wabaId) ? wabaId : null;
}

/**
 * Verifies Meta dataset + WABA access and persists an encrypted Meta Ads
 * onboarding connection with `event_sharing_enabled = false`.
 * Never overwrites an existing active/manual connection.
 */
export async function verifyAndSaveMetaOnboarding(
  db: SupabaseClient,
  ctx: MetaAdminContext,
  selection: MetaConnectSelection,
): Promise<boolean> {
  if (!ctx.accountId || !ctx.userId || !ctx.wabaId) return false;
  if (selection.wabaId !== ctx.wabaId || selection.consent !== true) {
    return false;
  }

  const { data: existing } = await db
    .from("organization_integrations")
    .select("id, status, encrypted_access_token, config")
    .eq("account_id", ctx.accountId)
    .eq("provider", "meta_ads")
    .maybeSingle();

  // Never overwrite an existing active or manual connection during OAuth setup.
  if (
    existing &&
    (existing.status === "connected" || Boolean(existing.encrypted_access_token))
  ) {
    return false;
  }

  const verification = await verifyMetaDatasetConnection({
    accessToken: selection.token,
    wabaId: selection.wabaId,
    datasetId: selection.datasetId,
    metaBusinessId: selection.businessId,
  });

  if (!verification.ok) {
    return false;
  }

  const nowIso = new Date().toISOString();
  const nextConfig = normalizeMetaAdsConfig({
    ...DEFAULT_META_ADS_CONFIG,
    ...((existing?.config as Record<string, unknown> | undefined) ?? {}),
    meta_business_id: selection.businessId,
    waba_id: selection.wabaId,
    dataset_id: selection.datasetId,
    ad_account_id: selection.adAccountId ?? "",
    consent_confirmed: true,
  });

  const { error: saveErr } = await db.from("organization_integrations").upsert(
    {
      account_id: ctx.accountId,
      provider: "meta_ads",
      status: "connected",
      event_sharing_enabled: false,
      encrypted_access_token: encrypt(selection.token),
      token_expires_at: selection.expiresAt,
      config: nextConfig,
      last_verified_at: nowIso,
      last_error: null,
      connected_by: ctx.userId,
      updated_at: nowIso,
    },
    { onConflict: "account_id,provider" },
  );

  if (saveErr) return false;

  await db.from("integration_audit_logs").insert({
    account_id: ctx.accountId,
    provider: "meta_ads",
    actor_user_id: ctx.userId,
    action: "meta_ads.oauth_connected",
    details: {
      meta_business_id: selection.businessId,
      waba_id: selection.wabaId,
      dataset_id: selection.datasetId,
      ad_account_id: selection.adAccountId,
      event_sharing_enabled: false,
    },
  });

  return true;
}
