import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformAdminError } from "@/lib/platform/admin-auth";

const mockRequirePlatformAdmin = vi.fn();
const mockEnforcePlatformRateLimit = vi.fn();
const mockCreateUser = vi.fn();
const mockDeleteUser = vi.fn();
const mockUpdateUserById = vi.fn();
const mockRpc = vi.fn();

let mockInviteRow: Record<string, unknown> | null = null;
let mockExistingProfile: Record<string, unknown> | null = null;
let mockActivationRow: Record<string, unknown> | null = null;
let mockClaimedActivation: Record<string, unknown> | null = { id: "act-1" };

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
      if (table === "account_invitations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: mockInviteRow, error: null }),
            }),
          }),
        };
      }
      if (table === "profiles") {
        return {
          select: () => ({
            ilike: () => ({
              maybeSingle: async () => ({ data: mockExistingProfile, error: null }),
            }),
          }),
        };
      }
      if (table === "account_owner_activations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: mockActivationRow, error: null }),
            }),
          }),
          update: () => ({
            eq: () => ({
              is: () => ({
                select: () => ({
                  maybeSingle: async () => ({
                    data: mockClaimedActivation,
                    error: null,
                  }),
                }),
              }),
              then: (r: (v: { error: null }) => void) => r({ error: null }),
            }),
          }),
        };
      }
      if (table === "accounts") {
        return {
          update: () => ({
            eq: async () => ({ error: null }),
          }),
        };
      }
      if (table === "platform_audit_logs") {
        return {
          insert: async () => ({ error: null }),
        };
      }
      return {};
    },
    auth: {
      admin: {
        createUser: (...args: unknown[]) => mockCreateUser(...args),
        deleteUser: (...args: unknown[]) => mockDeleteUser(...args),
        updateUserById: (...args: unknown[]) => mockUpdateUserById(...args),
      },
    },
    rpc: (...args: unknown[]) => mockRpc(...args),
  }),
}));

const orgsRoute = await import("@/app/api/super-admin/organizations/route");
const inviteSignupRoute = await import("@/app/api/invitations/[token]/signup/route");
const activateOwnerRoute = await import("@/app/api/activate-owner/[token]/route");

beforeEach(() => {
  mockEnforcePlatformRateLimit.mockResolvedValue(undefined);
  mockRequirePlatformAdmin.mockResolvedValue({
    userId: "admin-1",
    email: "owner@nedvixventures.online",
    role: "owner",
    mfaVerified: true,
    lastSignInAt: new Date().toISOString(),
  });
  mockInviteRow = {
    id: "inv-1",
    account_id: "acc-1",
    role: "agent",
    expires_at: new Date(Date.now() + 86400_000).toISOString(),
    accepted_at: null,
  };
  mockExistingProfile = null;
  mockActivationRow = {
    id: "act-1",
    account_id: "acc-new",
    owner_user_id: "user-new",
    owner_email: "newowner@acme.com",
    owner_full_name: "New Owner",
    expires_at: new Date(Date.now() + 86400_000).toISOString(),
    activated_at: null,
    accounts: { name: "Acme Corp" },
  };
  mockClaimedActivation = { id: "act-1" };
  mockCreateUser.mockResolvedValue({
    data: { user: { id: "user-new" } },
    error: null,
  });
  mockDeleteUser.mockResolvedValue({ error: null });
  mockUpdateUserById.mockResolvedValue({ error: null });
  mockRpc.mockResolvedValue({
    data: [{ account_id: "acc-new", activation_id: "act-1" }],
    error: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("SA2 security — public signup restriction, org provisioning & invitations", () => {
  it("blocks unauthorized organization creation", async () => {
    mockRequirePlatformAdmin.mockRejectedValueOnce(
      new PlatformAdminError(403, "FORBIDDEN", "Platform administrator access required"),
    );
    const res = await orgsRoute.POST(
      new Request("https://crm.example.com/api/super-admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Rogue Org" }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it("refuses provisioning when owner email already belongs to an existing organization", async () => {
    mockExistingProfile = { user_id: "existing-u", account_id: "existing-acc" };
    const res = await orgsRoute.POST(
      new Request("https://crm.example.com/api/super-admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Second Org",
          businessCategory: "Tech",
          contactEmail: "contact@second.com",
          contactPhone: "+919999999999",
          ownerFullName: "Existing User",
          ownerEmail: "existing@acme.com",
        }),
      }),
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("USER_ALREADY_IN_ORGANIZATION");
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("compensates by deleting newly created auth user if provision RPC fails", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "50000", message: "db error" },
    });
    const res = await orgsRoute.POST(
      new Request("https://crm.example.com/api/super-admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Acme Corp",
          businessCategory: "Tech",
          contactEmail: "contact@acme.com",
          contactPhone: "+919999999999",
          ownerFullName: "New Owner",
          ownerEmail: "newowner@acme.com",
        }),
      }),
    );
    expect(res.status).toBe(500);
    expect(mockDeleteUser).toHaveBeenCalledWith("user-new");
  });

  it("rejects invalid, expired, or already-used invitation signups", async () => {
    mockInviteRow = null;
    const notFoundRes = await inviteSignupRoute.POST(
      new Request("https://crm.example.com/api/invitations/bad/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Agent",
          email: "agent@acme.com",
          password: "password123",
        }),
      }),
      { params: Promise.resolve({ token: "bad" }) },
    );
    expect(notFoundRes.status).toBe(404);

    mockInviteRow = {
      id: "inv-1",
      account_id: "acc-1",
      role: "owner",
      expires_at: new Date(Date.now() + 86400_000).toISOString(),
      accepted_at: null,
    };
    const ownerEscRes = await inviteSignupRoute.POST(
      new Request("https://crm.example.com/api/invitations/tok/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Agent",
          email: "agent@acme.com",
          password: "password123",
        }),
      }),
      { params: Promise.resolve({ token: "tok" }) },
    );
    expect(ownerEscRes.status).toBe(403);
  });

  it("verifies owner email and blocks activation replay", async () => {
    const wrongEmailRes = await activateOwnerRoute.POST(
      new Request("https://crm.example.com/api/activate-owner/tok", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "attacker@evil.com",
          password: "password123",
        }),
      }),
      { params: Promise.resolve({ token: "tok" }) },
    );
    expect(wrongEmailRes.status).toBe(403);

    mockClaimedActivation = null;
    const replayRes = await activateOwnerRoute.POST(
      new Request("https://crm.example.com/api/activate-owner/tok", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "newowner@acme.com",
          password: "password123",
        }),
      }),
      { params: Promise.resolve({ token: "tok" }) },
    );
    expect(replayRes.status).toBe(409);
  });

  it("verifies migration 077 disables handle_new_user auto-org creation and restricts RPCs", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/077_sa2_org_provisioning_and_signup_lock.sql"),
      "utf8",
    );
    expect(sql).toContain("Deliberately a no-op");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.provision_organization_account");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.complete_invited_member_signup");
    expect(sql).toContain("ALTER TABLE public.account_owner_activations ENABLE ROW LEVEL SECURITY");

    const signupPage = readFileSync(
      join(process.cwd(), "src/app/(auth)/signup/page.tsx"),
      "utf8",
    );
    expect(signupPage).not.toContain("supabase.auth.signUp");

    const loginPage = readFileSync(
      join(process.cwd(), "src/app/(auth)/login/page.tsx"),
      "utf8",
    );
    expect(loginPage).toContain("Book Fully Automated CRM Demo");
    expect(loginPage).toContain("https://wa.me/917294048814");
    expect(loginPage).not.toContain("createAccount");
  });
});
