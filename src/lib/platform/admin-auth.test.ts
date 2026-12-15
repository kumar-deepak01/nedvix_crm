import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mockUser: {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  last_sign_in_at?: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
} | null = null;
let mockAal: { currentLevel: string | null; nextLevel: string | null } = {
  currentLevel: "aal1",
  nextLevel: "aal1",
};
let mockAdminRow: {
  user_id: string;
  role: string;
  is_active: boolean;
} | null = null;
let mockRateLimitRow = {
  allowed: true,
  remaining: 10,
  reset_at: "2026-12-16T00:00:00Z",
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({
        data: { user: mockUser },
        error: null,
      }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: mockAal,
          error: null,
        }),
      },
    },
  }),
}));

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === "platform_admins") {
              return { data: mockAdminRow, error: null };
            }
            return { data: null, error: null };
          },
        }),
      }),
    }),
    rpc: async (fn: string) => {
      if (fn === "check_platform_rate_limit") {
        return { data: [mockRateLimitRow], error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

const {
  PlatformAdminError,
  enforcePlatformRateLimit,
  requirePlatformAdmin,
  validateSameOrigin,
} = await import("./admin-auth");

beforeEach(() => {
  delete process.env.SUPER_ADMIN_REQUIRE_MFA;
  mockUser = {
    id: "11111111-1111-4111-8111-111111111111",
    email: "owner@nedvixventures.online",
    email_confirmed_at: "2026-12-01T00:00:00Z",
    last_sign_in_at: new Date().toISOString(),
  };
  mockAal = { currentLevel: "aal1", nextLevel: "aal1" };
  mockAdminRow = {
    user_id: "11111111-1111-4111-8111-111111111111",
    role: "owner",
    is_active: true,
  };
  mockRateLimitRow = {
    allowed: true,
    remaining: 10,
    reset_at: "2026-12-16T00:00:00Z",
  };
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("requirePlatformAdmin security controls", () => {
  it("rejects unauthenticated requests with 401", async () => {
    mockUser = null;
    await expect(requirePlatformAdmin()).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHORIZED",
    });
  });

  it("rejects unverified email addresses even if listed in platform_admins", async () => {
    mockUser!.email_confirmed_at = null;
    await expect(requirePlatformAdmin()).rejects.toMatchObject({
      status: 403,
      code: "EMAIL_UNVERIFIED",
    });
  });

  it("rejects ordinary users even if user_metadata or app_metadata claims platform role", async () => {
    mockAdminRow = null;
    mockUser!.user_metadata = { platform_role: "owner", is_super_admin: true };
    mockUser!.app_metadata = { platform_role: "owner" };
    await expect(requirePlatformAdmin()).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("rejects deactivated platform administrators", async () => {
    mockAdminRow!.is_active = false;
    await expect(requirePlatformAdmin()).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("rejects platform 'admin' when 'owner' role is required", async () => {
    mockAdminRow!.role = "admin";
    await expect(requirePlatformAdmin({ minRole: "owner" })).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("enforces MFA when factor is enrolled (aal2 required)", async () => {
    mockAal = { currentLevel: "aal1", nextLevel: "aal2" };
    await expect(requirePlatformAdmin()).rejects.toMatchObject({
      status: 403,
      code: "MFA_REQUIRED",
    });
  });

  it("enforces strict MFA when SUPER_ADMIN_REQUIRE_MFA=true", async () => {
    process.env.SUPER_ADMIN_REQUIRE_MFA = "true";
    mockAal = { currentLevel: "aal1", nextLevel: "aal1" };
    await expect(requirePlatformAdmin()).rejects.toMatchObject({
      status: 403,
      code: "MFA_REQUIRED",
    });
  });

  it("enforces recent authentication on sensitive mutations", async () => {
    mockUser!.last_sign_in_at = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    await expect(
      requirePlatformAdmin({ requireRecentAuth: true }),
    ).rejects.toMatchObject({
      status: 403,
      code: "RECENT_AUTH_REQUIRED",
    });
  });

  it("rejects cross-origin and missing-origin mutations (CSRF)", () => {
    const missingOriginReq = new Request("https://crm.example.com/api/super-admin/admins", {
      method: "POST",
      headers: { host: "crm.example.com" },
    });
    expect(() => validateSameOrigin(missingOriginReq)).toThrowError(
      PlatformAdminError,
    );

    const crossOriginReq = new Request("https://crm.example.com/api/super-admin/admins", {
      method: "POST",
      headers: {
        host: "crm.example.com",
        origin: "https://evil.example.com",
      },
    });
    expect(() => validateSameOrigin(crossOriginReq)).toThrowError(
      PlatformAdminError,
    );

    const sameOriginReq = new Request("https://crm.example.com/api/super-admin/admins", {
      method: "POST",
      headers: {
        host: "crm.example.com",
        origin: "https://crm.example.com",
      },
    });
    expect(() => validateSameOrigin(sameOriginReq)).not.toThrow();
  });

  it("enforces distributed rate limiting via RPC", async () => {
    mockRateLimitRow = {
      allowed: false,
      remaining: 0,
      reset_at: "2026-12-16T00:01:00Z",
    };
    await expect(
      enforcePlatformRateLimit("sa:admins:add:1", 15, 60),
    ).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
    });
  });

  it("grants access to verified active platform owner with fresh auth", async () => {
    mockAal = { currentLevel: "aal2", nextLevel: "aal2" };
    const ctx = await requirePlatformAdmin({
      minRole: "owner",
      requireRecentAuth: true,
    });
    expect(ctx.userId).toBe(mockUser!.id);
    expect(ctx.role).toBe("owner");
    expect(ctx.mfaVerified).toBe(true);
  });
});
