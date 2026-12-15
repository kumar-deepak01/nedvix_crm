import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireRole = vi.fn();

vi.mock("@/lib/auth/account", () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
  toErrorResponse: (err: unknown) => {
    throw err;
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: () => new Response(null, { status: 429 }),
  RATE_LIMITS: { adminAction: {} },
}));

import { POST } from "./route";

describe("POST /api/account/invitations — invite URL base resolution", () => {
  const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl;
    mockRequireRole.mockResolvedValue({
      accountId: "acc-1",
      userId: "user-1",
      role: "owner",
      supabase: {
        from: () => ({
          insert: () => ({
            select: () => ({
              single: async () => ({
                data: {
                  id: "inv-1",
                  role: "agent",
                  label: null,
                  expires_at: "2026-12-22T00:00:00Z",
                  created_at: "2026-12-15T00:00:00Z",
                },
                error: null,
              }),
            }),
          }),
        }),
      },
    });
  });

  it("ignores placeholder crm.example.com in NEXT_PUBLIC_SITE_URL and uses x-forwarded-host", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://crm.example.com";

    const req = new Request("http://localhost/api/account/invitations", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-host": "nedvixcrm.nedvixventures.online",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ role: "agent" }),
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.url).toMatch(
      /^https:\/\/nedvixcrm\.nedvixventures\.online\/join\/.+/,
    );
  });

  it("uses explicit non-placeholder NEXT_PUBLIC_SITE_URL when configured", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://nedvixcrm.nedvixventures.online/";

    const req = new Request("http://localhost/api/account/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "agent" }),
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.url).toMatch(
      /^https:\/\/nedvixcrm\.nedvixventures\.online\/join\/.+/,
    );
  });
});
