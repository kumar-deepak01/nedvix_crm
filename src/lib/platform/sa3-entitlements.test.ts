import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildWhatsAppUpgradeUrl,
  CRM_MODULE_IDS,
  getModuleForApiPath,
  getModuleForPathname,
} from "./modules";
import {
  FeatureLockedError,
  getAccountLockedModules,
  invalidateEntitlementCache,
  requireModuleEnabled,
} from "./entitlements";

let mockLockedModules: string[] = [];

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === "organization_entitlements") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { locked_modules: mockLockedModules },
                error: null,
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
                data: { status: "active", activated_at: null, expires_at: null },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    },
  }),
}));

beforeEach(() => {
  mockLockedModules = [];
  invalidateEntitlementCache("acc-1");
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("SA3 module registry, WhatsApp upgrade URL & entitlement enforcement", () => {
  it("registers all 11 CRM sidebar modules and maps paths + APIs", () => {
    expect(CRM_MODULE_IDS).toEqual([
      "dashboard",
      "inbox",
      "notifications",
      "contacts",
      "calendar",
      "pipelines",
      "broadcasts",
      "automations",
      "flows",
      "agents",
      "settings",
    ]);

    expect(getModuleForPathname("/pipelines")).toBe("pipelines");
    expect(getModuleForPathname("/pipelines/123")).toBe("pipelines");
    expect(getModuleForPathname("/agents")).toBe("agents");
    expect(getModuleForApiPath("/api/pipelines/export")).toBe("pipelines");
    expect(getModuleForApiPath("/api/v1/contacts")).toBe("contacts");
    expect(getModuleForApiPath("/api/v1/me")).toBeNull();
  });

  it("builds the exact WhatsApp Upgrade Now URL and English message", () => {
    const url = buildWhatsAppUpgradeUrl("pipelines", "Acme Coaching");
    expect(url.startsWith("https://wa.me/917294048814?text=")).toBe(true);
    const decoded = decodeURIComponent(url.split("?text=")[1]);
    expect(decoded).toContain("Hello NEDVIXCRM Team,");
    expect(decoded).toContain(
      "I would like to upgrade my NEDVIXCRM account to unlock the Smart Pipelines feature for Acme Coaching.",
    );
    expect(decoded).toContain("Please share the available upgrade options and pricing.");
    expect(decoded).toContain("Thank you!");
  });

  it("enforces FEATURE_LOCKED when module is locked and restores on cache invalidation", async () => {
    mockLockedModules = ["pipelines", "agents"];
    const locked = await getAccountLockedModules("acc-1");
    expect(locked.has("pipelines")).toBe(true);
    expect(locked.has("inbox")).toBe(false);

    await expect(requireModuleEnabled("acc-1", "pipelines")).rejects.toThrowError(
      FeatureLockedError,
    );
    await expect(requireModuleEnabled("acc-1", "pipelines")).rejects.toMatchObject({
      status: 403,
      code: "FEATURE_LOCKED",
      module: "pipelines",
    });

    // Unlock and invalidate cache
    mockLockedModules = [];
    invalidateEntitlementCache("acc-1");
    await expect(requireModuleEnabled("acc-1", "pipelines")).resolves.toBeUndefined();
  });

  it("verifies migration 078 defines restrictive RLS policies, FOR UPDATE lock, and Realtime", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/078_sa3_organization_entitlements.sql"),
      "utf8",
    );
    expect(sql).toContain("ALTER TABLE public.organization_entitlements ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain("AS RESTRICTIVE FOR ALL TO authenticated");
    expect(sql).toContain("ALTER PUBLICATION supabase_realtime ADD TABLE public.organization_entitlements");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.update_organization_entitlements");
  });

  it("verifies /super-admin/login exists with no public registration link", () => {
    const loginSource = readFileSync(
      join(process.cwd(), "src/app/super-admin/login/page.tsx"),
      "utf8",
    );
    expect(loginSource).toContain("/api/super-admin/login-check");
    expect(loginSource).toContain("/super-admin");
    expect(loginSource).not.toContain("/signup");
    expect(loginSource).not.toContain("createUser");
  });
});
