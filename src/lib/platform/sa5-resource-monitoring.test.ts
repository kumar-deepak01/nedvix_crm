import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAdminRpc, mockAdminFrom, mockRequirePlatformAdmin, mockEnforceRateLimit } =
  vi.hoisted(() => ({
    mockAdminRpc: vi.fn(),
    mockAdminFrom: vi.fn(),
    mockRequirePlatformAdmin: vi.fn(),
    mockEnforceRateLimit: vi.fn(),
  }));

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => ({
    rpc: mockAdminRpc,
    from: mockAdminFrom,
  }),
}));

vi.mock("@/lib/platform/admin-auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/platform/admin-auth")>(
    "@/lib/platform/admin-auth",
  );
  return {
    ...actual,
    requirePlatformAdmin: mockRequirePlatformAdmin,
    enforcePlatformRateLimit: mockEnforceRateLimit,
  };
});

import { PlatformAdminError } from "@/lib/platform/admin-auth";
import { getAccountLockedModules } from "@/lib/platform/entitlements";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";
import {
  collectSupabaseProjectMetrics,
  collectVercelProjectMetrics,
  evaluateCapacityAlerts,
  formatBytes,
} from "@/lib/platform/resource-monitoring";
import { GET as getUsage } from "@/app/api/super-admin/usage/route";
import { POST as postMeasure } from "@/app/api/super-admin/usage/measure/route";
import { GET as getExport } from "@/app/api/super-admin/usage/export/route";
import { PATCH as patchConfig } from "@/app/api/super-admin/monitoring-config/route";
import { GET as getCron } from "@/app/api/super-admin/usage/cron/route";

describe("SA5 Resource Monitoring & Security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.SUPABASE_MANAGEMENT_ACCESS_TOKEN;
    delete process.env.VERCEL_ACCESS_TOKEN;
    delete process.env.VERCEL_PROJECT_ID;
    delete process.env.SUPABASE_DB_QUOTA_BYTES;
    delete process.env.SUPABASE_STORAGE_QUOTA_BYTES;
    delete process.env.AUTOMATION_CRON_SECRET;
    delete process.env.CRON_SECRET;
  });

  it("formats bytes consistently and marks null/undefined as Unavailable", () => {
    expect(formatBytes(null)).toBe("Unavailable");
    expect(formatBytes(undefined)).toBe("Unavailable");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.00 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.00 MB");
  });

  it("never fabricates Supabase or Vercel metrics when unconfigured", async () => {
    const supa = await collectSupabaseProjectMetrics(null);
    expect(supa.configured).toBe(false);
    expect(supa.status).toBe("not_configured");
    expect(supa.ramUtilization.value).toBeNull();
    expect(supa.cpuUtilization.value).toBeNull();

    const vercel = await collectVercelProjectMetrics();
    expect(vercel.configured).toBe(false);
    expect(vercel.status).toBe("not_configured");
    expect(vercel.functionInvocations.value).toBeNull();
  });

  it("evaluates capacity alerts only when verified quotas are configured", () => {
    const noQuotaAlerts = evaluateCapacityAlerts(
      {
        postgresDatabaseBytes: 400_000_000,
        totalAttributedMediaBytes: 100_000_000,
        unattributedMediaBytes: 0,
      },
      { warningThresholdPct: 70, elevatedThresholdPct: 85, criticalThresholdPct: 95 },
    );
    expect(noQuotaAlerts).toEqual([]);

    process.env.SUPABASE_DB_QUOTA_BYTES = "500000000";
    process.env.SUPABASE_STORAGE_QUOTA_BYTES = "100000000";
    const alerts = evaluateCapacityAlerts(
      {
        postgresDatabaseBytes: 430_000_000, // 86% -> elevated
        totalAttributedMediaBytes: 96_000_000, // 96% -> critical
        unattributedMediaBytes: 0,
      },
      { warningThresholdPct: 70, elevatedThresholdPct: 85, criticalThresholdPct: 95 },
    );
    expect(alerts).toHaveLength(2);
    expect(alerts[0].severity).toBe("elevated");
    expect(alerts[1].severity).toBe("critical");
  });

  it("fails closed on unexpected exceptions in entitlements and lifecycle helpers", async () => {
    mockAdminFrom.mockImplementation(() => {
      throw new Error("boom");
    });

    const locked = await getAccountLockedModules("acc-fail-closed");
    expect(locked.size).toBeGreaterThan(0);

    const active = await isAccountActiveForBackground("acc-fail-closed");
    expect(active).toBe(false);
  });

  it("blocks unauthorized access to /api/super-admin/usage and /export", async () => {
    mockRequirePlatformAdmin.mockRejectedValue(
      new PlatformAdminError(403, "FORBIDDEN", "Platform administrator access required."),
    );

    const usageRes = await getUsage(new Request("https://app.test/api/super-admin/usage"));
    expect(usageRes.status).toBe(403);

    const exportRes = await getExport();
    expect(exportRes.status).toBe(403);
  });

  it("enforces CSV formula injection protection on usage export", async () => {
    mockRequirePlatformAdmin.mockResolvedValue({ userId: "admin-1", role: "owner" });
    mockEnforceRateLimit.mockResolvedValue(undefined);

    const insertMock = vi.fn().mockResolvedValue({ error: null });
    mockAdminFrom.mockImplementation((table: string) => {
      if (table === "accounts") {
        return {
          select: () => ({
            order: async () => ({
              data: [{ id: "acc-1", name: "=CMD()", status: "active", expires_at: null }],
              error: null,
            }),
          }),
        };
      }
      if (table === "organization_usage_snapshots") {
        return {
          select: () => ({
            order: async () => ({ data: [], error: null }),
          }),
        };
      }
      return { insert: insertMock };
    });

    const res = await getExport();
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toContain(`"'=CMD()"`);
    expect(insertMock).toHaveBeenCalledTimes(1);
  });

  it("returns 409 when measurement lock is already held", async () => {
    mockRequirePlatformAdmin.mockResolvedValue({ userId: "admin-1", role: "owner" });
    mockEnforceRateLimit.mockResolvedValue(undefined);
    mockAdminRpc.mockResolvedValue({ data: false, error: null });

    const res = await postMeasure(
      new Request("https://app.test/api/super-admin/usage/measure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(res.status).toBe(409);
  });

  it("rejects invalid threshold ordering in /api/super-admin/monitoring-config", async () => {
    mockRequirePlatformAdmin.mockResolvedValue({ userId: "admin-1", role: "owner" });
    mockEnforceRateLimit.mockResolvedValue(undefined);
    mockAdminFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              measurement_frequency: "daily",
              retention_days: 90,
              warning_threshold_pct: 70,
              elevated_threshold_pct: 85,
              critical_threshold_pct: 95,
              batch_size: 10,
            },
            error: null,
          }),
        }),
      }),
    });

    const res = await patchConfig(
      new Request("https://app.test/api/super-admin/monitoring-config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          warningThresholdPct: 90,
          elevatedThresholdPct: 85,
          criticalThresholdPct: 95,
        }),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("protects /api/super-admin/usage/cron with secret verification", async () => {
    const unconfigured = await getCron(
      new Request("https://app.test/api/super-admin/usage/cron"),
    );
    expect(unconfigured.status).toBe(503);

    process.env.CRON_SECRET = "super-secret-cron-token";
    const unauthorized = await getCron(
      new Request("https://app.test/api/super-admin/usage/cron", {
        headers: { Authorization: "Bearer wrong-token" },
      }),
    );
    expect(unauthorized.status).toBe(401);
  });

  it("migration 080 enables RLS, restricts RPC grants, and covers all buckets", () => {
    const sql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/080_sa5_resource_monitoring.sql"),
      "utf8",
    );
    expect(sql).toContain("ALTER TABLE public.platform_monitoring_config ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ALTER TABLE public.organization_usage_snapshots ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ALTER TABLE public.platform_infrastructure_snapshots ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.measure_organization_usage_snapshot(UUID, DATE) FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.measure_organization_usage_snapshot(UUID, DATE) TO service_role");
    expect(sql).toContain("pg_column_size");
    expect(sql).toContain("'chat-media'");
    expect(sql).toContain("'flow-media'");
    expect(sql).toContain("'avatars'");

    const rollback = readFileSync(
      resolve(process.cwd(), "supabase/rollbacks/080_sa5_resource_monitoring.rollback.sql"),
      "utf8",
    );
    expect(rollback).toContain("DROP TABLE IF EXISTS public.organization_usage_snapshots");
  });
});
