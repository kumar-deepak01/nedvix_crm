import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetUser, mockAdminFrom, mockRedirect } = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockAdminFrom: vi.fn(),
  mockRedirect: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: mockGetUser,
    },
  }),
}));

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => ({
    from: mockAdminFrom,
  }),
}));

import {
  resolveDestinationForIdentity,
  resolveServerIdentity,
} from "@/lib/platform/identity";
import { GET as getResolveDestination } from "@/app/api/auth/resolve-destination/route";
import DashboardLayout from "@/app/(dashboard)/layout";
import RootPage from "@/app/page";

function setupDbMocks(opts: {
  platformRow?: { role: string; is_active: boolean } | null;
  platformError?: { code: string; message: string } | null;
  profileRow?: { account_id: string | null; account_role: string | null } | null;
  profileError?: { code: string; message: string } | null;
  accountRow?: {
    status: string | null;
    activated_at: string | null;
    expires_at: string | null;
  } | null;
  accountError?: { code: string; message: string } | null;
}) {
  mockAdminFrom.mockImplementation((table: string) => {
    if (table === "platform_admins") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: opts.platformRow ?? null,
              error: opts.platformError ?? null,
            }),
          }),
        }),
      };
    }
    if (table === "profiles") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: opts.profileRow ?? null,
              error: opts.profileError ?? null,
            }),
          }),
        }),
      };
    }
    if (table === "accounts") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: opts.accountRow ?? null,
              error: opts.accountError ?? null,
            }),
          }),
        }),
      };
    }
    return {};
  });
}

describe("Centralized Identity Resolution & Permanent Auth Routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves unauthenticated users to /login or /super-admin/login", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    const identity = await resolveServerIdentity();
    expect(identity.kind).toBe("unauthenticated");
    expect(resolveDestinationForIdentity(identity)).toBe("/login");
    expect(resolveDestinationForIdentity(identity, "/super-admin/usage")).toBe(
      "/super-admin/login",
    );
  });

  it("resolves platform owner and admin without organization profile to /super-admin", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "owner-1",
          email: "nedvixventures@gmail.com",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    setupDbMocks({
      platformRow: { role: "owner", is_active: true },
      profileRow: null,
    });

    const identity = await resolveServerIdentity();
    expect(identity.kind).toBe("platform_only_admin");
    expect(identity.defaultHomePath).toBe("/super-admin");
    expect(resolveDestinationForIdentity(identity, "/dashboard")).toBe(
      "/super-admin",
    );
    expect(resolveDestinationForIdentity(identity, "/super-admin/usage")).toBe(
      "/super-admin/usage",
    );

    // Direct /dashboard visit by platform-only admin redirects to /super-admin
    await expect(DashboardLayout({ children: "ok" })).rejects.toThrow(
      "NEXT_REDIRECT:/super-admin",
    );

    // Root / visit by platform-only admin redirects to /super-admin
    await expect(
      RootPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("NEXT_REDIRECT:/super-admin");
  });

  it("resolves ordinary organization user to /dashboard and blocks /super-admin routing", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "org-user-1",
          email: "agent@client.test",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    setupDbMocks({
      platformRow: null,
      profileRow: { account_id: "acc-1", account_role: "agent" },
      accountRow: { status: "active", activated_at: null, expires_at: null },
    });

    const identity = await resolveServerIdentity();
    expect(identity.kind).toBe("organization_user");
    expect(resolveDestinationForIdentity(identity, "/super-admin")).toBe(
      "/dashboard",
    );
    expect(resolveDestinationForIdentity(identity, "/inbox")).toBe("/inbox");

    const res = await getResolveDestination(
      new Request("https://app.test/api/auth/resolve-destination?next=/super-admin"),
    );
    const body = await res.json();
    expect(body.destination).toBe("/dashboard");
  });

  it("preserves authorized requested destination for dual platform + organization users", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "dual-1",
          email: "dual@nedvixventures.online",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    setupDbMocks({
      platformRow: { role: "admin", is_active: true },
      profileRow: { account_id: "acc-1", account_role: "owner" },
      accountRow: { status: "active", activated_at: null, expires_at: null },
    });

    const identity = await resolveServerIdentity();
    expect(identity.kind).toBe("dual_admin_and_org");
    expect(resolveDestinationForIdentity(identity, "/super-admin")).toBe(
      "/super-admin",
    );
    expect(resolveDestinationForIdentity(identity, "/inbox")).toBe("/inbox");
  });

  it("routes suspended/expired orgs to /dashboard (RestrictedAccountScreen) and unlinked/inactive users to /access-denied", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "susp-1",
          email: "owner@suspended.test",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    setupDbMocks({
      platformRow: null,
      profileRow: { account_id: "acc-susp", account_role: "owner" },
      accountRow: { status: "suspended", activated_at: null, expires_at: null },
    });

    const suspIdentity = await resolveServerIdentity();
    expect(suspIdentity.kind).toBe("organization_restricted");
    expect(suspIdentity.organization?.restrictionCode).toBe("ACCOUNT_SUSPENDED");
    expect(suspIdentity.defaultHomePath).toBe("/dashboard");

    // Inactive platform admin with no org profile -> /access-denied
    setupDbMocks({
      platformRow: { role: "admin", is_active: false },
      profileRow: null,
    });
    const inactiveIdentity = await resolveServerIdentity();
    expect(inactiveIdentity.kind).toBe("inactive_platform_admin");
    expect(inactiveIdentity.defaultHomePath).toBe("/access-denied");
    await expect(DashboardLayout({ children: "ok" })).rejects.toThrow(
      "NEXT_REDIRECT:/access-denied",
    );

    // Unlinked user with neither -> /access-denied
    setupDbMocks({ platformRow: null, profileRow: null });
    const unlinkedIdentity = await resolveServerIdentity();
    expect(unlinkedIdentity.kind).toBe("no_access");
    expect(unlinkedIdentity.defaultHomePath).toBe("/access-denied");
  });

  it("handles temporary DB authorization failures securely without granting dashboard access", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "user-1",
          email: "user@test.com",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    setupDbMocks({
      platformError: { code: "08006", message: "connection failure" },
    });

    const identity = await resolveServerIdentity();
    expect(identity.kind).toBe("temporary_error");

    const rendered = (await DashboardLayout({ children: "secret" })) as {
      props: { reason?: string };
    };
    expect(rendered.props.reason).toBe("temporary_error");
  });

  it("prevents open redirects on requested destination", async () => {
    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: "org-1",
          email: "user@test.com",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    setupDbMocks({
      profileRow: { account_id: "acc-1", account_role: "owner" },
      accountRow: { status: "active", activated_at: null, expires_at: null },
    });

    const identity = await resolveServerIdentity();
    expect(resolveDestinationForIdentity(identity, "//evil.example")).toBe(
      "/dashboard",
    );
    expect(resolveDestinationForIdentity(identity, "https://evil.example")).toBe(
      "/dashboard",
    );
  });

  it("forwards auth callback query params from RootPage / without losing them", async () => {
    await expect(
      RootPage({
        searchParams: Promise.resolve({
          token_hash: "th-1",
          type: "recovery",
        }),
      }),
    ).rejects.toThrow(
      "NEXT_REDIRECT:/auth/callback?token_hash=th-1&type=recovery&next=%2Freset-password",
    );
  });

  it("never leaks hydrated organization or role state across sequential user resolutions", async () => {
    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "user-a",
          email: "a@org1.test",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    setupDbMocks({
      profileRow: { account_id: "org-1", account_role: "owner" },
      accountRow: { status: "active", activated_at: null, expires_at: null },
    });
    const first = await resolveServerIdentity();
    expect(first.userId).toBe("user-a");
    expect(first.organization?.accountId).toBe("org-1");
    expect(first.hydration?.account?.id).toBe("org-1");

    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: "user-b",
          email: "b@org2.test",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    setupDbMocks({
      profileRow: { account_id: "org-2", account_role: "agent" },
      accountRow: { status: "suspended", activated_at: null, expires_at: null },
    });
    const second = await resolveServerIdentity();
    expect(second.userId).toBe("user-b");
    expect(second.organization?.accountId).toBe("org-2");
    expect(second.organization?.accountRole).toBe("agent");
    expect(second.organization?.restrictionCode).toBe("ACCOUNT_SUSPENDED");
    expect(second.hydration?.account?.id).toBe("org-2");
    expect(second.hydration?.user.id).toBe("user-b");
  });
});
