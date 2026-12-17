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
import { GET as getOverview } from "@/app/api/super-admin/overview/route";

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

  it("GET /api/super-admin/overview returns cached Supabase resource metrics without triggering RPC measurement", async () => {
    mockRequirePlatformAdmin.mockResolvedValue({
      userId: "11111111-1111-4111-8111-111111111111",
      email: "owner@nedvixventures.online",
      role: "owner",
      mfaVerified: true,
      lastSignInAt: new Date().toISOString(),
    });
    mockEnforceRateLimit.mockResolvedValue(undefined);
    process.env.SUPABASE_DB_QUOTA_BYTES = String(500 * 1024 * 1024);
    process.env.SUPABASE_STORAGE_QUOTA_BYTES = String(1024 * 1024 * 1024);

    mockAdminFrom.mockImplementation((table: string) => {
      if (table === "accounts") {
        return {
          select: () => ({
            data: [{ id: "acc-1", name: "Org 1", status: "active", expires_at: null }],
            error: null,
            order: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }
      if (table === "profiles") {
        return {
          select: (_cols: string, opts?: { count?: string; head?: boolean }) =>
            opts?.head
              ? Promise.resolve({ count: 3, error: null })
              : { in: async () => ({ data: [], error: null }) },
        };
      }
      if (table === "platform_admins") {
        return {
          select: async () => ({
            data: [{ user_id: "11111111-1111-4111-8111-111111111111", role: "owner", is_active: true }],
            error: null,
          }),
        };
      }
      if (table === "platform_audit_logs") {
        return {
          select: () => ({
            order: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }
      if (table === "platform_infrastructure_snapshots") {
        return {
          select: () => ({
            in: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({
                    data: {
                      measured_at: "2026-12-17T02:00:00Z",
                      total_estimated_tenant_db_bytes: 12_000_000,
                      total_attributed_media_bytes: 50_000_000,
                      unattributed_media_bytes: 5_000_000,
                      postgres_database_bytes: 100_000_000,
                      supabase_metrics: {
                        ramUtilization: {
                          status: "unavailable",
                          value: null,
                          limit: null,
                          unit: "percent",
                          scope: "project",
                          note: "Unavailable on current plan",
                        },
                      },
                      measurement_status: "complete",
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "organization_usage_snapshots") {
        return {
          select: () => ({
            order: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }
      if (table === "platform_monitoring_config") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  measurement_frequency: "daily",
                  warning_threshold_pct: 70,
                  elevated_threshold_pct: 85,
                  critical_threshold_pct: 95,
                  last_success_at: "2026-12-17T02:00:00Z",
                  last_failure_at: null,
                  last_error: null,
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    const res = await getOverview();
    expect(res.status).toBe(200);
    expect(mockAdminRpc).not.toHaveBeenCalled();

    const body = await res.json();
    const sr = body.resourceSummary.supabaseResources;
    expect(sr.measurementFrequency).toBe("daily");
    expect(sr.lastSuccessAt).toBe("2026-12-17T02:00:00Z");
    expect(sr.database).toMatchObject({
      available: true,
      usedBytes: 100_000_000,
      limitBytes: 500 * 1024 * 1024,
    });
    expect(sr.fileStorage).toMatchObject({
      available: true,
      usedBytes: 55_000_000,
      limitBytes: 1024 * 1024 * 1024,
    });
    expect(sr.ram.available).toBe(false);
    expect(sr.ram.usedBytes).toBeNull();
    expect(sr.physicalDisk.available).toBe(false);
    expect(sr.physicalDisk.usedBytes).toBeNull();
  });

  it("Overview resource cards do not use polling, timers, or Realtime subscriptions", () => {
    const cardsSrc = readFileSync(
      resolve(process.cwd(), "src/components/super-admin/overview-resource-cards.tsx"),
      "utf8",
    );
    const overviewSrc = readFileSync(
      resolve(process.cwd(), "src/app/super-admin/(control-center)/page.tsx"),
      "utf8",
    );
    expect(cardsSrc).not.toContain("setInterval");
    expect(cardsSrc).not.toContain(".channel(");
    expect(overviewSrc).not.toContain("setInterval");
    expect(overviewSrc).not.toContain(".channel(");
    expect(overviewSrc).not.toContain("Metrics Planned in Phase SA5");
  });

  it("migration 084 fixes messages.sender_type and automation_logs.created_at while preserving security", () => {
    const sql084 = readFileSync(
      resolve(process.cwd(), "supabase/migrations/084_fix_measure_organization_usage_snapshot.sql"),
      "utf8",
    );
    expect(sql084).toContain("m.sender_type = 'customer'");
    expect(sql084).toContain("m.sender_type <> 'customer'");
    expect(sql084).toContain("FROM public.automation_logs WHERE account_id = p_account_id");
    expect(sql084).toContain("COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')");
    expect(sql084).not.toContain("m.direction");
    expect(sql084).not.toContain("FILTER (WHERE executed_at");
    expect(sql084).toContain(
      "REVOKE ALL ON FUNCTION public.measure_organization_usage_snapshot(UUID, DATE) FROM PUBLIC, anon, authenticated",
    );
    expect(sql084).toContain(
      "GRANT EXECUTE ON FUNCTION public.measure_organization_usage_snapshot(UUID, DATE) TO service_role",
    );
  });

  it("migration 085 fixes flow_run_events.flow_run_id while preserving 084 fixes and security", () => {
    const sql085 = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/085_fix_measure_organization_usage_snapshot_flow_run_events.sql",
      ),
      "utf8",
    );
    expect(sql085).toContain("INNER JOIN public.flow_runs r ON r.id = t.flow_run_id");
    expect(sql085).not.toContain("r.id = t.run_id");
    expect(sql085).toContain("m.sender_type = 'customer'");
    expect(sql085).toContain("FROM public.automation_logs WHERE account_id = p_account_id");
    expect(sql085).toContain("COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')");
    expect(sql085).toContain(
      "REVOKE ALL ON FUNCTION public.measure_organization_usage_snapshot(UUID, DATE) FROM PUBLIC, anon, authenticated",
    );
    expect(sql085).toContain(
      "GRANT EXECUTE ON FUNCTION public.measure_organization_usage_snapshot(UUID, DATE) TO service_role",
    );
  });
});
