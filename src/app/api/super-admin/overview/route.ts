import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";

function parsePositiveEnvBytes(envName: string): number | null {
  const raw = process.env[envName];
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const ctx = await requirePlatformAdmin({ minRole: "admin" });
    await enforcePlatformRateLimit(`sa:overview:${ctx.userId}`, 60, 60);

    const admin = supabaseAdmin();

    const [
      allAccountsRes,
      profilesCountRes,
      recentOrgsRes,
      adminsRes,
      auditLogsRes,
    ] = await Promise.all([
      admin.from("accounts").select("id, name, status, expires_at"),
      admin.from("profiles").select("id", { count: "exact", head: true }),
      admin
        .from("accounts")
        .select("id, name, owner_user_id, created_at")
        .order("created_at", { ascending: false })
        .limit(6),
      admin
        .from("platform_admins")
        .select("user_id, role, is_active"),
      admin
        .from("platform_audit_logs")
        .select("id, admin_user_id, target_account_id, target_user_id, action, previous_state, new_state, request_id, created_at")
        .order("created_at", { ascending: false })
        .limit(8),
    ]);

    if (allAccountsRes.error) throw allAccountsRes.error;
    if (profilesCountRes.error) throw profilesCountRes.error;
    if (recentOrgsRes.error) throw recentOrgsRes.error;
    if (adminsRes.error) throw adminsRes.error;
    if (auditLogsRes.error) throw auditLogsRes.error;

    const recentOrgs = recentOrgsRes.data ?? [];
    const auditLogs = auditLogsRes.data ?? [];

    const userIdsToResolve = Array.from(
      new Set([
        ...recentOrgs.map((o) => o.owner_user_id).filter(Boolean),
        ...auditLogs.map((l) => l.admin_user_id).filter(Boolean),
        ...auditLogs.map((l) => l.target_user_id).filter(Boolean),
      ]),
    ) as string[];

    const profileByUserId = new Map<
      string,
      { full_name: string | null; email: string | null }
    >();

    if (userIdsToResolve.length > 0) {
      const { data: resolvedProfiles } = await admin
        .from("profiles")
        .select("user_id, full_name, email")
        .in("user_id", userIdsToResolve);

      for (const p of resolvedProfiles ?? []) {
        profileByUserId.set(p.user_id as string, {
          full_name: (p.full_name as string | null) ?? null,
          email: (p.email as string | null) ?? null,
        });
      }
    }

    const adminRows = adminsRes.data ?? [];
    const totalAdmins = adminRows.length;
    const activeAdmins = adminRows.filter((a) => a.is_active === true).length;
    const activeOwners = adminRows.filter(
      (a) => a.is_active === true && a.role === "owner",
    ).length;

    const allAccounts = allAccountsRes.data ?? [];
    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    let activeOrganizations = 0;
    let suspendedOrganizations = 0;
    let expiredOrganizations = 0;
    let archivedOrganizations = 0;
    let expiringWithin7Days = 0;
    let expiringWithin30Days = 0;

    for (const acc of allAccounts) {
      const status = (acc.status as string | null) ?? "active";
      const expMs = acc.expires_at ? Date.parse(acc.expires_at as string) : NaN;
      if (status === "archived") {
        archivedOrganizations += 1;
      } else if (status === "suspended") {
        suspendedOrganizations += 1;
      } else if (Number.isFinite(expMs) && expMs <= nowMs) {
        expiredOrganizations += 1;
      } else {
        activeOrganizations += 1;
        if (Number.isFinite(expMs)) {
          const daysLeft = (expMs - nowMs) / dayMs;
          if (daysLeft <= 7) expiringWithin7Days += 1;
          if (daysLeft <= 30) expiringWithin30Days += 1;
        }
      }
    }

    const totalOrganizations = allAccounts.length;

    // Cached SA5 resource summary (never scans live tables; handles pre-080 gracefully)
    const [infraRes, orgSnapsRes, monitoringCfgRes] = await Promise.all([
      admin
        .from("platform_infrastructure_snapshots")
        .select(
          "measured_at, total_estimated_tenant_db_bytes, total_attributed_media_bytes, unattributed_media_bytes, postgres_database_bytes, supabase_metrics, measurement_status",
        )
        .in("measurement_status", ["complete", "partial"])
        .order("snapshot_date", { ascending: false })
        .limit(1)
        .maybeSingle(),
      admin
        .from("organization_usage_snapshots")
        .select(
          "account_id, snapshot_date, estimated_db_bytes, attributed_media_bytes, total_tracked_bytes, entity_counts, ai_metrics",
        )
        .order("snapshot_date", { ascending: false })
        .limit(200),
      admin
        .from("platform_monitoring_config")
        .select(
          "measurement_frequency, warning_threshold_pct, elevated_threshold_pct, critical_threshold_pct, last_success_at, last_failure_at, last_error",
        )
        .eq("id", 1)
        .maybeSingle(),
    ]);

    const nameById = new Map<string, string>();
    for (const acc of allAccounts as Array<{ id: string; name?: string }>) {
      if (acc.name) nameById.set(acc.id, acc.name);
    }

    let resourceSummary: {
      available: boolean;
      measuredAt: string | null;
      measurementStatus: string;
      totalEstimatedDbBytes: number;
      totalAttributedMediaBytes: number;
      postgresDatabaseBytes: number | null;
      totalTrackedMessages: number;
      totalAiRequests: number;
      topOrganizations: Array<{
        accountId: string;
        name: string;
        totalTrackedBytes: number;
      }>;
      supabaseResources?: {
        measurementFrequency: string;
        lastSuccessAt: string | null;
        lastFailureAt: string | null;
        lastError: string | null;
        thresholds: {
          warningPct: number;
          elevatedPct: number;
          criticalPct: number;
        };
        database: {
          available: boolean;
          usedBytes: number | null;
          limitBytes: number | null;
          note: string;
        };
        fileStorage: {
          available: boolean;
          usedBytes: number | null;
          limitBytes: number | null;
          note: string;
        };
        ram: {
          available: boolean;
          usedBytes: number | null;
          usedPct: number | null;
          limitBytes: number | null;
          note: string;
        };
        physicalDisk: {
          available: boolean;
          usedBytes: number | null;
          limitBytes: number | null;
          note: string;
        };
      };
    } = {
      available: false,
      measuredAt: null,
      measurementStatus: "not_measured",
      totalEstimatedDbBytes: 0,
      totalAttributedMediaBytes: 0,
      postgresDatabaseBytes: null,
      totalTrackedMessages: 0,
      totalAiRequests: 0,
      topOrganizations: [],
    };

    if (
      !infraRes.error &&
      !orgSnapsRes.error
    ) {
      const latestMap = new Map<string, Record<string, unknown>>();
      for (const s of orgSnapsRes.data ?? []) {
        const aid = s.account_id as string;
        if (!latestMap.has(aid)) latestMap.set(aid, s as Record<string, unknown>);
      }
      let msgs = 0;
      let aiReqs = 0;
      let estDb = 0;
      let attrMedia = 0;
      const topList: Array<{ accountId: string; name: string; totalTrackedBytes: number }> = [];
      for (const [aid, s] of latestMap.entries()) {
        estDb += Number(s.estimated_db_bytes ?? 0);
        attrMedia += Number(s.attributed_media_bytes ?? 0);
        const ec = (s.entity_counts as Record<string, number>) ?? {};
        const ai = (s.ai_metrics as Record<string, number>) ?? {};
        msgs += Number(ec.messages ?? 0);
        aiReqs += Number(ai.total_requests ?? 0);
        topList.push({
          accountId: aid,
          name: nameById.get(aid) ?? aid.slice(0, 8),
          totalTrackedBytes: Number(s.total_tracked_bytes ?? 0),
        });
      }
      topList.sort((a, b) => b.totalTrackedBytes - a.totalTrackedBytes);

      const infra = infraRes.data;
      const cfg = !monitoringCfgRes.error ? monitoringCfgRes.data : null;
      const dbUsedBytes =
        infra?.postgres_database_bytes !== null &&
        infra?.postgres_database_bytes !== undefined
          ? Number(infra.postgres_database_bytes)
          : null;
      const storageUsedBytes = infra
        ? Number(infra.total_attributed_media_bytes ?? 0) +
          Number(infra.unattributed_media_bytes ?? 0)
        : null;
      const supaJson = (infra?.supabase_metrics ?? null) as {
        ramUtilization?: {
          status?: string;
          value?: number | null;
          limit?: number | null;
          unit?: string;
          note?: string;
        };
      } | null;
      const ramMetric = supaJson?.ramUtilization;
      const ramAvailable =
        ramMetric?.status === "ok" &&
        typeof ramMetric.value === "number" &&
        Number.isFinite(ramMetric.value);

      const dbLimitBytes = parsePositiveEnvBytes("SUPABASE_DB_QUOTA_BYTES");
      const storageLimitBytes = parsePositiveEnvBytes("SUPABASE_STORAGE_QUOTA_BYTES");
      const ramLimitBytes = parsePositiveEnvBytes("SUPABASE_RAM_QUOTA_BYTES");
      const diskLimitBytes = parsePositiveEnvBytes("SUPABASE_DISK_QUOTA_BYTES");

      resourceSummary = {
        available: true,
        measuredAt:
          (infra?.measured_at as string | null) ??
          (cfg?.last_success_at as string | null) ??
          null,
        measurementStatus: (infra?.measurement_status as string | null) ?? "not_measured",
        totalEstimatedDbBytes: infra
          ? Number(infra.total_estimated_tenant_db_bytes ?? estDb)
          : estDb,
        totalAttributedMediaBytes: infra
          ? Number(infra.total_attributed_media_bytes ?? attrMedia)
          : attrMedia,
        postgresDatabaseBytes: dbUsedBytes,
        totalTrackedMessages: msgs,
        totalAiRequests: aiReqs,
        topOrganizations: topList.slice(0, 4),
        supabaseResources: {
          measurementFrequency:
            (cfg?.measurement_frequency as string | null) ?? "daily",
          lastSuccessAt:
            (infra?.measured_at as string | null) ??
            (cfg?.last_success_at as string | null) ??
            null,
          lastFailureAt: (cfg?.last_failure_at as string | null) ?? null,
          lastError: (cfg?.last_error as string | null) ?? null,
          thresholds: {
            warningPct: Number(cfg?.warning_threshold_pct ?? 70),
            elevatedPct: Number(cfg?.elevated_threshold_pct ?? 85),
            criticalPct: Number(cfg?.critical_threshold_pct ?? 95),
          },
          database: {
            available: dbUsedBytes !== null,
            usedBytes: dbUsedBytes,
            limitBytes: dbLimitBytes,
            note:
              dbUsedBytes !== null
                ? "Measured via pg_database_size(current_database())"
                : "Not yet measured. Click Refresh Usage or wait for the daily job.",
          },
          fileStorage: {
            available: storageUsedBytes !== null,
            usedBytes: storageUsedBytes,
            limitBytes: storageLimitBytes,
            note:
              storageUsedBytes !== null
                ? "Measured from Supabase Storage objects"
                : "Not yet measured. Click Refresh Usage or wait for the daily job.",
          },
          ram: {
            available: ramAvailable,
            usedBytes:
              ramAvailable && ramMetric?.unit === "bytes"
                ? Number(ramMetric.value)
                : null,
            usedPct:
              ramAvailable && ramMetric?.unit === "percent"
                ? Number(ramMetric.value)
                : null,
            limitBytes:
              ramAvailable && typeof ramMetric?.limit === "number"
                ? Number(ramMetric.limit)
                : ramLimitBytes,
            note: ramAvailable
              ? ramMetric?.note ?? "Measured via Supabase Management API"
              : ramMetric?.note ??
                "Unavailable on Supabase Free Plan (host RAM not exposed).",
          },
          physicalDisk: {
            available: false,
            usedBytes: null,
            limitBytes: diskLimitBytes,
            note: "Unavailable on Supabase Free Plan (host disk volume not exposed).",
          },
        },
      };
    }

    return NextResponse.json({
      metrics: {
        totalOrganizations,
        activeOrganizations,
        suspendedOrganizations,
        expiredOrganizations,
        archivedOrganizations,
        expiringWithin7Days,
        expiringWithin30Days,
        totalUsers: profilesCountRes.count ?? 0,
        totalOwners: totalOrganizations,
        totalAdmins,
        activeAdmins,
        activeOwners,
      },
      resourceSummary,
      recentOrganizations: recentOrgs.map((org) => {
        const owner = profileByUserId.get(org.owner_user_id as string);
        return {
          id: org.id,
          name: org.name,
          ownerName: owner?.full_name ?? null,
          ownerEmail: owner?.email ?? null,
          createdAt: org.created_at,
        };
      }),
      recentActivity: auditLogs.map((log) => {
        const actor = log.admin_user_id
          ? profileByUserId.get(log.admin_user_id as string)
          : undefined;
        const targetUser = log.target_user_id
          ? profileByUserId.get(log.target_user_id as string)
          : undefined;
        return {
          id: log.id,
          action: log.action,
          actorEmail: actor?.email ?? null,
          actorName: actor?.full_name ?? null,
          targetEmail: targetUser?.email ?? null,
          requestId: log.request_id,
          createdAt: log.created_at,
        };
      }),
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
