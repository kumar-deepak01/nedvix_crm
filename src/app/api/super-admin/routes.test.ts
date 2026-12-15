import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformAdminError } from "@/lib/platform/admin-auth";

const mockRequirePlatformAdmin = vi.fn();
const mockEnforcePlatformRateLimit = vi.fn();
const mockRpc = vi.fn();
const mockGetUserById = vi.fn();

vi.mock("@/lib/platform/admin-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/admin-auth")>();
  return {
    ...actual,
    requirePlatformAdmin: (...args: unknown[]) => mockRequirePlatformAdmin(...args),
    enforcePlatformRateLimit: (...args: unknown[]) =>
      mockEnforcePlatformRateLimit(...args),
  };
});

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === "accounts") {
        return {
          select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
            if (opts?.head) {
              return Promise.resolve({ count: 3, error: null });
            }
            return {
              order: () => ({
                limit: () => Promise.resolve({ data: [], error: null }),
              }),
            };
          },
        };
      }
      if (table === "profiles") {
        return {
          select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
            if (opts?.head) {
              return Promise.resolve({ count: 7, error: null });
            }
            return {
              in: () => Promise.resolve({ data: [], error: null }),
              ilike: () => ({
                limit: () =>
                  Promise.resolve({
                    data: [{ user_id: "22222222-2222-4222-8222-222222222222", email: "newadmin@nedvixventures.online" }],
                    error: null,
                  }),
              }),
            };
          },
        };
      }
      if (table === "platform_admins") {
        return {
          select: () => ({
            order: () =>
              Promise.resolve({
                data: [
                  {
                    user_id: "11111111-1111-4111-8111-111111111111",
                    role: "owner",
                    is_active: true,
                    created_at: "2026-12-15T00:00:00Z",
                    updated_at: "2026-12-15T00:00:00Z",
                  },
                ],
                error: null,
              }),
            then: undefined,
          }),
        };
      }
      if (table === "platform_audit_logs") {
        return {
          select: () => ({
            order: () => ({
              limit: () => ({
                ilike: () => Promise.resolve({ data: [], error: null }),
                then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
                  resolve({ data: [], error: null }),
              }),
            }),
          }),
        };
      }
      return {};
    },
    auth: {
      admin: {
        getUserById: (...args: unknown[]) => mockGetUserById(...args),
      },
    },
    rpc: (...args: unknown[]) => mockRpc(...args),
  }),
}));

const overviewRoute = await import("./overview/route");
const adminsRoute = await import("./admins/route");
const adminMemberRoute = await import("./admins/[userId]/route");
const auditLogsRoute = await import("./audit-logs/route");

beforeEach(() => {
  mockEnforcePlatformRateLimit.mockResolvedValue(undefined);
  mockRequirePlatformAdmin.mockResolvedValue({
    userId: "11111111-1111-4111-8111-111111111111",
    email: "owner@nedvixventures.online",
    role: "owner",
    mfaVerified: true,
    lastSignInAt: new Date().toISOString(),
  });
  mockGetUserById.mockResolvedValue({
    data: {
      user: {
        id: "22222222-2222-4222-8222-222222222222",
        email: "newadmin@nedvixventures.online",
        email_confirmed_at: "2026-12-15T00:00:00Z",
        user_metadata: { full_name: "New Admin" },
      },
    },
    error: null,
  });
  mockRpc.mockResolvedValue({
    data: {
      user_id: "22222222-2222-4222-8222-222222222222",
      role: "admin",
      is_active: true,
    },
    error: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("Super Admin API routes — authorization & final-owner protection", () => {
  it("blocks direct API bypass when requirePlatformAdmin rejects (401/403)", async () => {
    mockRequirePlatformAdmin.mockRejectedValueOnce(
      new PlatformAdminError(403, "FORBIDDEN", "Platform administrator access required"),
    );
    const res = await overviewRoute.GET();
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("FORBIDDEN");

    mockRequirePlatformAdmin.mockRejectedValueOnce(
      new PlatformAdminError(403, "FORBIDDEN", "Platform owner privileges required"),
    );
    const postRes = await adminsRoute.POST(
      new Request("https://crm.example.com/api/super-admin/admins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "x@y.com", role: "admin" }),
      }),
    );
    expect(postRes.status).toBe(403);

    mockRequirePlatformAdmin.mockRejectedValueOnce(
      new PlatformAdminError(401, "UNAUTHORIZED", "Authentication required"),
    );
    const auditRes = await auditLogsRoute.GET(
      new Request("https://crm.example.com/api/super-admin/audit-logs"),
    );
    expect(auditRes.status).toBe(401);
  });

  it("allows valid platform admin to read admins and audit logs", async () => {
    mockRequirePlatformAdmin.mockResolvedValue({
      userId: "22222222-2222-4222-8222-222222222222",
      email: "admin@nedvixventures.online",
      role: "admin",
      mfaVerified: true,
      lastSignInAt: new Date().toISOString(),
    });

    const adminsRes = await adminsRoute.GET();
    expect(adminsRes.status).toBe(200);
    const adminsBody = await adminsRes.json();
    expect(adminsBody.currentUserRole).toBe("admin");

    const logsRes = await auditLogsRoute.GET(
      new Request("https://crm.example.com/api/super-admin/audit-logs?limit=10"),
    );
    expect(logsRes.status).toBe(200);
  });

  it("allows valid platform owner to add a verified existing user", async () => {
    const res = await adminsRoute.POST(
      new Request("https://crm.example.com/api/super-admin/admins", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          host: "crm.example.com",
          origin: "https://crm.example.com",
        },
        body: JSON.stringify({
          email: "newadmin@nedvixventures.online",
          role: "admin",
        }),
      }),
    );
    expect(res.status).toBe(201);
    expect(mockRpc).toHaveBeenCalledWith(
      "manage_platform_admin",
      expect.objectContaining({
        p_actor_user_id: "11111111-1111-4111-8111-111111111111",
        p_target_user_id: "22222222-2222-4222-8222-222222222222",
        p_operation: "add",
        p_role: "admin",
      }),
    );
  });

  it("returns 409 FINAL_OWNER_PROTECTED when RPC blocks deactivating/demoting final owner", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "P0001",
        message: "Cannot deactivate the final active platform owner",
      },
    });

    const res = await adminMemberRoute.PATCH(
      new Request(
        "https://crm.example.com/api/super-admin/admins/11111111-1111-4111-8111-111111111111",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operation: "deactivate" }),
        },
      ),
      {
        params: Promise.resolve({
          userId: "11111111-1111-4111-8111-111111111111",
        }),
      },
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("FINAL_OWNER_PROTECTED");
  });

  it("verifies migration 076 enforces RLS, FOR UPDATE final-owner lock, and strict grants", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/076_super_admin_foundation.sql"),
      "utf8",
    );
    expect(sql).toContain("ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ALTER TABLE public.platform_audit_logs ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ALTER TABLE public.platform_rate_limits ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("PERFORM 1 FROM public.platform_admins FOR UPDATE");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.manage_platform_admin");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.manage_platform_admin(UUID, UUID, TEXT, TEXT, TEXT) TO service_role");
  });
});
