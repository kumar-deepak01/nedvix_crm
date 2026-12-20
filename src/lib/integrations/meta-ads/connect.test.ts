import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  metaConnect,
  oauthStore,
  verifyAndSaveMetaOnboarding,
  type MetaAdminContext,
  type MetaConnectSelection,
  type MetaOAuthStore,
} from "./connect";
import { GET as connectGet, POST as connectPost } from "@/app/api/integrations/meta-ads/connect/route";

const origin = "https://nedvixcrm.nedvixventures.online";
const path = `${origin}/api/integrations/meta-ads/connect`;
const choice = {
  businessId: "1",
  wabaId: "2",
  datasetId: "3",
  adAccountId: "4",
  consent: true,
};

function createFixture(overrides?: Partial<MetaAdminContext>) {
  const db = new Map<string, Record<string, unknown>>();
  const saved: MetaConnectSelection[] = [];
  const calls: string[] = [];
  const ctx: MetaAdminContext = {
    allowed: true,
    userId: "user-1",
    accountId: "acc-1",
    wabaId: "2",
    ...overrides,
  };

  const store: MetaOAuthStore = {
    async create(s, p, k, v) {
      db.set(JSON.stringify([s, p, k]), v);
    },
    async read(s, p, k) {
      return db.get(JSON.stringify([s, p, k])) ?? null;
    },
    async take(s, p, k) {
      const key = JSON.stringify([s, p, k]);
      const val = db.get(key) ?? null;
      db.delete(key);
      return val;
    },
  };

  const http = (async (url: string | URL | Request, options?: RequestInit) => {
    const edge = new URL(String(url)).pathname.split("/").slice(2).join("/");
    calls.push(edge);
    const rows: Record<string, unknown> = {
      "oauth/access_token": { access_token: "secret-test", expires_in: 3600 },
      "me/businesses": { data: [{ id: "1", name: "My Business" }] },
      "1/owned_whatsapp_business_accounts": {
        data: [
          { id: "2", name: "Org WABA" },
          { id: "9", name: "Other Tenant WABA" },
        ],
      },
      "1/owned_ad_accounts": { data: [{ account_id: "4", name: "Ad Acc" }] },
      "2/dataset": { dataset_id: "3" },
    };
    if (!(edge in rows)) {
      return Response.json({ error: { message: "Not found" } }, { status: 404 });
    }
    if (edge === "oauth/access_token") {
      expect(options?.method).toBe("POST");
    }
    return Response.json(rows[edge]);
  }) as typeof fetch;

  const handle = metaConnect({
    origin,
    version: "v26.0",
    appId: "123",
    appSecret: "fixture-secret",
    configId: "456",
    http,
    store,
    admin: async () => ctx,
    saveVerified: async (_c, x) => {
      saved.push(x);
      return true;
    },
  });

  let cookie = "";
  const post = (
    action: string,
    extra: Record<string, unknown> = {},
    fromOrigin = origin,
  ) =>
    handle(
      new Request(path, {
        method: "POST",
        headers: {
          cookie,
          origin: fromOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action, ...extra }),
      }),
    );

  async function begin() {
    const r = await post("start");
    cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const state = new URL(((await r.json()) as { url: string }).url).searchParams.get("state") ?? "";
    const originalCookie = cookie;
    return async (stateValue = state, queryExtra = "") => {
      const cbRes = await handle(
        new Request(`${path}?code=demo&state=${stateValue}${queryExtra}`, {
          headers: { cookie: originalCookie },
        }),
      );
      cookie = (cbRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      return (cbRes.headers.get("location") ?? "").split("=").pop();
    };
  }

  return { post, begin, ctx, calls, saved };
}

describe("Meta Connect OAuth Onboarding", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    delete process.env.META_ADS_APP_ID;
    delete process.env.META_ADS_APP_SECRET;
    delete process.env.META_LOGIN_CONFIG_ID;
    delete process.env.META_GRAPH_VERSION;
    delete process.env.CRM_PUBLIC_ORIGIN;
    delete process.env.META_APP_ID;
    delete process.env.META_APP_SECRET;
  });

  it("discovers scoped assets, hides other WABAs and tokens, and saves with eventSharing=false", async () => {
    const f = createFixture();
    const cb = await f.begin();
    expect(await cb()).toBe("select");

    for (const action of ["businesses", "assets", "dataset"] as const) {
      const r = await f.post(action, choice);
      expect(r.status).toBe(200);
      const bodyText = await r.text();
      expect(bodyText).not.toMatch(/secret-test|"9"/);
    }

    const r = await f.post("connect", choice);
    expect(r.status).toBe(200);
    expect(f.saved).toHaveLength(1);
    expect(f.saved[0]?.eventSharing).toBe(false);
    // Replay connect fails
    expect((await f.post("connect", choice)).status).toBe(400);
  });

  it("blocks switched userId / accountId, tampered state, state replay, and cross-origin", async () => {
    for (const key of ["userId", "accountId"] as const) {
      const f = createFixture();
      const cb = await f.begin();
      f.ctx[key] = "other";
      expect(await cb()).toBe("failed");
      expect(f.calls).toEqual([]);
    }

    const f2 = createFixture();
    const cb2 = await f2.begin();
    await cb2();
    expect(await cb2()).toBe("failed");
    expect(f2.calls).toHaveLength(1);

    const f3 = createFixture();
    expect((await f3.post("start", {}, "https://evil.example")).status).toBe(403);
    expect(await (await f3.begin())("a".repeat(64))).toBe("failed");
    f3.ctx.allowed = false;
    expect((await f3.post("start")).status).toBe(403);
    expect(f3.calls).toEqual([]);
  });

  it("rejects missing WABA, changed selection fields, cancelled login, and concurrent connects", async () => {
    const noWaba = createFixture({ wabaId: null });
    expect((await noWaba.post("start")).status).toBe(400);

    const cancelled = createFixture();
    const cbCancel = await cancelled.begin();
    expect(await cbCancel(undefined, "&error=access_denied")).toBe("cancelled");

    for (const field of Object.keys(choice) as Array<keyof typeof choice>) {
      const f = createFixture();
      await (await f.begin())();
      const res = await f.post("connect", {
        ...choice,
        [field]: field === "consent" ? false : "999",
      });
      expect(res.status).toBe(400);
      expect(f.saved).toHaveLength(0);
    }

    const fConc = createFixture();
    await (await fConc.begin())();
    const rs = await Promise.all([
      fConc.post("connect", choice),
      fConc.post("connect", choice),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(fConc.saved).toHaveLength(1);

    const fNoAds = createFixture();
    await (await fNoAds.begin())();
    expect((await fNoAds.post("connect", { ...choice, adAccountId: "" })).status).toBe(200);
    expect(fNoAds.saved[0]?.adAccountId).toBeNull();
  });

  it("oauthStore encrypts code_verifier at rest and enforces atomic consumption", async () => {
    const rows = new Map<string, { code_verifier: string; consumed_at: string | null }>();
    const db = {
      from: () => ({
        insert: async (row: { state_hash: string; code_verifier: string }) => {
          rows.set(row.state_hash, {
            code_verifier: row.code_verifier,
            consumed_at: null,
          });
          return { error: null };
        },
        select: () => ({
          match: (f: { state_hash: string }) => ({
            is: () => ({
              gt: () => ({
                maybeSingle: async () => {
                  const row = rows.get(f.state_hash);
                  return row && !row.consumed_at
                    ? { data: { code_verifier: row.code_verifier }, error: null }
                    : { data: null, error: null };
                },
              }),
            }),
          }),
        }),
        update: (patch: { consumed_at: string; code_verifier: string }) => ({
          match: (f: { state_hash: string }) => ({
            is: () => ({
              gt: () => ({
                select: () => ({
                  maybeSingle: async () => {
                    const row = rows.get(f.state_hash);
                    if (!row || row.consumed_at) return { data: null, error: null };
                    row.consumed_at = patch.consumed_at;
                    row.code_verifier = patch.code_verifier;
                    return { data: { state_hash: f.state_hash }, error: null };
                  },
                }),
              }),
            }),
          }),
        }),
      }),
    } as never;

    const store = oauthStore(
      db,
      (s) => `enc:${Buffer.from(s).toString("base64")}`,
      (c) => Buffer.from(c.replace(/^enc:/, ""), "base64").toString("utf8"),
    );

    const scope = { account_id: "acc-1", user_id: "user-1" };
    await store.create(scope, "meta_setup", "hash-1", { token: "raw-secret" });
    expect(rows.get("hash-1")?.code_verifier).not.toContain("raw-secret");

    const first = await store.take(scope, "meta_setup", "hash-1");
    const second = await store.take(scope, "meta_setup", "hash-1");
    expect(first?.token).toBe("raw-secret");
    expect(second).toBeNull();
  });

  it("verifyAndSaveMetaOnboarding preserves existing manual/active connection and never enables sharing", async () => {
    const dbExisting = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "int-1",
                  status: "connected",
                  encrypted_access_token: "already-saved",
                  config: {},
                },
              }),
            }),
          }),
        }),
      }),
    } as never;

    const res = await verifyAndSaveMetaOnboarding(
      dbExisting,
      { allowed: true, userId: "u1", accountId: "a1", wabaId: "2" },
      {
        businessId: "1",
        wabaId: "2",
        datasetId: "3",
        adAccountId: null,
        token: "new-token",
        expiresAt: null,
        consent: true,
        eventSharing: false,
      },
    );
    expect(res).toBe(false);
  });

  it("returns 503 cleanly when Meta Ads OAuth env vars are not configured and never falls back to WhatsApp META_APP_ID", async () => {
    // Even when WhatsApp's META_APP_ID / META_APP_SECRET exist, Meta Ads Connect must NOT use them.
    process.env.META_APP_ID = "999999999999";
    process.env.META_APP_SECRET = "wa-secret";
    process.env.META_LOGIN_CONFIG_ID = "456789";

    const getRes = await connectGet(new Request(path));
    const postRes = await connectPost(new Request(path, { method: "POST" }));
    expect(getRes.status).toBe(503);
    expect(postRes.status).toBe(503);
  });
});
