import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformAdminError } from "@/lib/platform/admin-auth";
import {
  AccountRestrictedError,
  assertAccountAccessible,
  buildWhatsAppRenewalUrl,
  evaluateAccountRestriction,
  invalidateAccountLifecycleCache,
  isAccountActiveForBackground,
} from "./lifecycle";

const mockRequirePlatformAdmin = vi.fn();
const mockEnforcePlatformRateLimit = vi.fn();
const mockRpc = vi.fn();
let mockAccountRow: Record<string, unknown> | null = null;
let mockAccountError: { code?: string; message: string } | null = null;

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
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: mockAccountRow,
                error: mockAccountError,
              }),
            }),
          }),
        };
      }
      return {};
    },
    rpc: (...args: unknown[]) => mockRpc(...args),
  }),
}));

const lifecycleRoute = await import(
  "@/app/api/super-admin/organizations/[id]/lifecycle/route"
);

beforeEach(() => {
  invalidateAccountLifecycleCache("acc-1");
  mockAccountRow = {
    status: "active",
    activated_at: null,
    expires_at: null,
  };
  mockAccountError = null;
  mockEnforcePlatformRateLimit.mockResolvedValue(undefined);
  mockRequirePlatformAdmin.mockResolvedValue({
    userId: "admin-1",
    email: "owner@nedvixventures.online",
    role: "owner",
    mfaVerified: true,
    lastSignInAt: new Date().toISOString(),
  });
  mockRpc.mockResolvedValue({
    data: { id: "11111111-1111-4111-8111-111111111111", status: "suspended" },
    error: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("SA4 organization lifecycle, suspension, expiry & archival", () => {
  it("evaluates active, suspended, archived, future-activation, and expired states accurately", () => {
    const now = Date.parse("2026-12-16T00:00:00Z");

    expect(evaluateAccountRestriction({ status: "active" }, now)).toBeNull();
    expect(
      evaluateAccountRestriction(
        { status: "active", expires_at: "2026-12-20T00:00:00Z" },
        now,
      ),
    ).toBeNull();

    // Suspended stays suspended even if expiry is extended into the future
    expect(
      evaluateAccountRestriction(
        { status: "suspended", expires_at: "2027-01-01T00:00:00Z" },
        now,
      ),
    ).toBe("ACCOUNT_SUSPENDED");

    expect(
      evaluateAccountRestriction({ status: "archived" }, now),
    ).toBe("ACCOUNT_ARCHIVED");

    expect(
      evaluateAccountRestriction(
        { status: "active", activated_at: "2026-12-17T00:00:00Z" },
        now,
      ),
    ).toBe("ACCOUNT_NOT_ACTIVATED");

    expect(
      evaluateAccountRestriction(
        { status: "active", expires_at: "2026-12-15T23:59:59Z" },
        now,
      ),
    ).toBe("ACCOUNT_EXPIRED");

    expect(() =>
      assertAccountAccessible({ status: "suspended" }, now),
    ).toThrowError(AccountRestrictedError);
  });

  it("builds the WhatsApp renewal/restoration URL with exact org name", () => {
    const url = buildWhatsAppRenewalUrl("Acme Coaching");
    expect(url.startsWith("https://wa.me/917294048814?text=")).toBe(true);
    const decoded = decodeURIComponent(url.split("?text=")[1]);
    expect(decoded).toBe(
      "Hello NEDVIXCRM Team, I would like to renew or restore access to my NEDVIXCRM account for Acme Coaching. Please share the available options. Thank you!",
    );
  });

  it("pauses background jobs when suspended/expired/archived and fails closed on DB error", async () => {
    expect(await isAccountActiveForBackground("acc-1")).toBe(true);

    mockAccountRow = { status: "suspended", activated_at: null, expires_at: null };
    invalidateAccountLifecycleCache("acc-1");
    expect(await isAccountActiveForBackground("acc-1")).toBe(false);

    mockAccountRow = null;
    mockAccountError = { code: "50000", message: "db down" };
    invalidateAccountLifecycleCache("acc-1");
    expect(await isAccountActiveForBackground("acc-1")).toBe(false);

    mockAccountError = { code: "42703", message: "column status does not exist" };
    invalidateAccountLifecycleCache("acc-1");
    expect(await isAccountActiveForBackground("acc-1")).toBe(false);
  });

  it("blocks unauthorized lifecycle API mutations and executes authorized RPC", async () => {
    mockRequirePlatformAdmin.mockRejectedValueOnce(
      new PlatformAdminError(403, "FORBIDDEN", "Platform administrator access required"),
    );
    const forbiddenRes = await lifecycleRoute.POST(
      new Request(
        "https://crm.example.com/api/super-admin/organizations/11111111-1111-4111-8111-111111111111/lifecycle",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operation: "suspend" }),
        },
      ),
      {
        params: Promise.resolve({
          id: "11111111-1111-4111-8111-111111111111",
        }),
      },
    );
    expect(forbiddenRes.status).toBe(403);

    const okRes = await lifecycleRoute.POST(
      new Request(
        "https://crm.example.com/api/super-admin/organizations/11111111-1111-4111-8111-111111111111/lifecycle",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operation: "suspend", reason: "Overdue invoice" }),
        },
      ),
      {
        params: Promise.resolve({
          id: "11111111-1111-4111-8111-111111111111",
        }),
      },
    );
    expect(okRes.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith(
      "manage_organization_lifecycle",
      expect.objectContaining({
        p_actor_user_id: "admin-1",
        p_account_id: "11111111-1111-4111-8111-111111111111",
        p_operation: "suspend",
        p_reason: "Overdue invoice",
      }),
    );
  });

  it("verifies migration 079 enforces lifecycle trigger, restrictive RLS, and Realtime", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/079_sa4_organization_lifecycle.sql"),
      "utf8",
    );
    expect(sql).toContain("CREATE TRIGGER trg_guard_accounts_lifecycle");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.is_account_accessible");
    expect(sql).toContain("sa4_lifecycle_guard");
    expect(sql).toContain("ALTER PUBLICATION supabase_realtime ADD TABLE public.accounts");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.manage_organization_lifecycle");
  });

  it("verifies corrective migration 082 repairs messages RLS, uses SECURITY INVOKER trigger, and enforces isolation", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/082_repair_organization_lifecycle.sql"),
      "utf8",
    );
    expect(sql).toContain("BEGIN;");
    expect(sql).toContain("COMMIT;");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'");
    expect(sql).toContain("CREATE TRIGGER trg_guard_accounts_lifecycle");
    expect(sql).toContain("SECURITY INVOKER");
    expect(sql).not.toContain("auth.uid() IS NULL");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.is_account_accessible(UUID) FROM PUBLIC, anon");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.manage_organization_lifecycle(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER, TEXT) FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("public.is_account_member(p_account_id)");
    expect(sql).toContain("pg_catalog.current_setting('role', true)");
    expect(sql).toContain("column_name = 'account_id'");
    expect(sql).toContain("c.id = messages.conversation_id");

    const rollback = readFileSync(
      join(process.cwd(), "supabase/rollbacks/082_repair_organization_lifecycle.rollback.sql"),
      "utf8",
    );
    expect(rollback).toContain('DROP POLICY IF EXISTS "sa4_lifecycle_guard" ON public.messages');
    expect(rollback).not.toContain("DROP COLUMN IF EXISTS status");
  });
});
