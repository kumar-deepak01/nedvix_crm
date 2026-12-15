import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";
import {
  evaluateCapacityAlerts,
  extractSupabaseProjectRef,
  type PlatformMonitoringConfig,
} from "@/lib/platform/resource-monitoring";

export const dynamic = "force-dynamic";

const DEFAULT_CONFIG: PlatformMonitoringConfig = {
  measurementFrequency: "daily",
  retentionDays: 90,
  warningThresholdPct: 70,
  elevatedThresholdPct: 85,
  criticalThresholdPct: 95,
  batchSize: 10,
  lastRunAt: null,
  lastSuccessAt: null,
  lastFailureAt: null,
  lastError: null,
  supabaseMonitoringConfigured: Boolean(
    process.env.SUPABASE_MANAGEMENT_ACCESS_TOKEN?.trim() &&
      extractSupabaseProjectRef(),
  ),
  vercelMonitoringConfigured: Boolean(
    process.env.VERCEL_ACCESS_TOKEN?.trim() &&
      process.env.VERCEL_PROJECT_ID?.trim(),
  ),
};

export async function GET(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({ minRole: "admin" });
    await enforcePlatformRateLimit(`sa:usage:read:${ctx.userId}`, 60, 60);

    const url = new URL(request.url);
    const search = (url.searchParams.get("search") ?? "").trim().toLowerCase();
    const statusFilter = url.searchParams.get("status") ?? "all";
    const sortBy = url.searchParams.get("sortBy") ?? "total_bytes";
    const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
    const pageSize = Math.min(
      100,
      Math.max(5, Number(url.searchParams.get("pageSize") ?? "20") || 20),
    );
    const days = [7, 30, 90].includes(Number(url.searchParams.get("days")))
      ? Number(url.searchParams.get("days"))
      : 30;

    const admin = supabaseAdmin();

    const { data: accounts, error: accErr } = await admin
      .from("accounts")
      .select("id, name, owner_user_id, status, expires_at, created_at")
      .order("created_at", { ascending: false });

    if (accErr) throw accErr;

    const ownerIds = Array.from(
      new Set((accounts ?? []).map((a) => a.owner_user_id).filter(Boolean)),
    ) as string[];

    const ownerByUserId = new Map<
      string,
      { full_name: string | null; email: string | null }
    >();
    if (ownerIds.length > 0) {
      const { data: profiles } = await admin
        .from("profiles")
        .select("user_id, full_name, email")
        .in("user_id", ownerIds);
      for (const p of profiles ?? []) {
        ownerByUserId.set(p.user_id as string, {
          full_name: (p.full_name as string | null) ?? null,
          email: (p.email as string | null) ?? null,
        });
      }
    }

    const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const [configRes, infraRes, snapshotsRes, infraHistoryRes] =
      await Promise.all([
        admin
          .from("platform_monitoring_config")
          .select("*")
          .eq("id", 1)
          .maybeSingle(),
        admin
          .from("platform_infrastructure_snapshots")
          .select("*")
          .order("snapshot_date", { ascending: false })
          .limit(1)
          .maybeSingle(),
        admin
          .from("organization_usage_snapshots")
          .select("*")
          .gte("snapshot_date", cutoffDate)
          .order("snapshot_date", { ascending: false }),
        admin
          .from("platform_infrastructure_snapshots")
          .select(
            "snapshot_date, measured_at, total_estimated_tenant_db_bytes, total_attributed_media_bytes, postgres_database_bytes, unattributed_db_overhead_bytes, unattributed_media_bytes, measurement_status",
          )
          .gte("snapshot_date", cutoffDate)
          .order("snapshot_date", { ascending: true }),
      ]);

    const missingTable =
      configRes.error?.code === "42P01" ||
      configRes.error?.code === "PGRST205" ||
      snapshotsRes.error?.code === "42P01" ||
      snapshotsRes.error?.code === "PGRST205";

    if (missingTable) {
      return NextResponse.json({
        migrationPending: true,
        config: DEFAULT_CONFIG,
        infrastructure: null,
        capacityAlerts: [],
        summary: {
          totalEstimatedDbBytes: 0,
          totalAttributedMediaBytes: 0,
          totalTrackedBytes: 0,
          totalMessages: 0,
          totalAiRequests: 0,
          measuredCount: 0,
          notMeasuredCount: (accounts ?? []).length,
          topOrganizations: [],
        },
        organizations: [],
        pagination: { page, pageSize, total: 0, totalPages: 1 },
        history: [],
      });
    }

    if (configRes.error) throw configRes.error;
    if (infraRes.error) throw infraRes.error;
    if (snapshotsRes.error) throw snapshotsRes.error;
    if (infraHistoryRes.error) throw infraHistoryRes.error;

    const cfgRow = configRes.data;
    const config: PlatformMonitoringConfig = {
      measurementFrequency:
        (cfgRow?.measurement_frequency as PlatformMonitoringConfig["measurementFrequency"]) ??
        "daily",
      retentionDays: Number(cfgRow?.retention_days ?? 90),
      warningThresholdPct: Number(cfgRow?.warning_threshold_pct ?? 70),
      elevatedThresholdPct: Number(cfgRow?.elevated_threshold_pct ?? 85),
      criticalThresholdPct: Number(cfgRow?.critical_threshold_pct ?? 95),
      batchSize: Number(cfgRow?.batch_size ?? 10),
      lastRunAt: (cfgRow?.last_run_at as string | null) ?? null,
      lastSuccessAt: (cfgRow?.last_success_at as string | null) ?? null,
      lastFailureAt: (cfgRow?.last_failure_at as string | null) ?? null,
      lastError: (cfgRow?.last_error as string | null) ?? null,
      supabaseMonitoringConfigured: DEFAULT_CONFIG.supabaseMonitoringConfigured,
      vercelMonitoringConfigured: DEFAULT_CONFIG.vercelMonitoringConfigured,
    };

    // Latest snapshot per account_id (snapshotsRes is ordered snapshot_date DESC)
    const latestByAccount = new Map<string, Record<string, unknown>>();
    const historyByDate = new Map<
      string,
      {
        date: string;
        estimatedDbBytes: number;
        attributedMediaBytes: number;
        incomingMessages24h: number;
        outgoingMessages24h: number;
        aiRequests: number;
        aiTokens: number;
      }
    >();

    for (const row of snapshotsRes.data ?? []) {
      const accId = row.account_id as string;
      if (!latestByAccount.has(accId)) {
        latestByAccount.set(accId, row as Record<string, unknown>);
      }
      const d = row.snapshot_date as string;
      const prev = historyByDate.get(d) ?? {
        date: d,
        estimatedDbBytes: 0,
        attributedMediaBytes: 0,
        incomingMessages24h: 0,
        outgoingMessages24h: 0,
        aiRequests: 0,
        aiTokens: 0,
      };
      const workload = (row.workload_metrics as Record<string, unknown>) ?? {};
      const ai = (row.ai_metrics as Record<string, unknown>) ?? {};
      prev.estimatedDbBytes += Number(row.estimated_db_bytes ?? 0);
      prev.attributedMediaBytes += Number(row.attributed_media_bytes ?? 0);
      prev.incomingMessages24h += Number(workload.incoming_messages_24h ?? 0);
      prev.outgoingMessages24h += Number(workload.outgoing_messages_24h ?? 0);
      prev.aiRequests += Number(ai.daily_requests ?? 0);
      prev.aiTokens += Number(ai.total_tokens ?? 0);
      historyByDate.set(d, prev);
    }

    const nowMs = Date.now();
    const enriched = (accounts ?? []).map((acc) => {
      const accId = acc.id as string;
      const owner = acc.owner_user_id
        ? ownerByUserId.get(acc.owner_user_id as string)
        : undefined;
      const snap = latestByAccount.get(accId);
      const rawStatus = (acc.status as string | null) ?? "active";
      const expMs = acc.expires_at ? Date.parse(acc.expires_at as string) : NaN;
      const effectiveStatus =
        rawStatus === "active" && Number.isFinite(expMs) && expMs <= nowMs
          ? "expired"
          : rawStatus;

      const entityCounts = (snap?.entity_counts as Record<string, number>) ?? {};
      const aiMetrics = (snap?.ai_metrics as Record<string, unknown>) ?? {};
      const storageBreakdown =
        (snap?.storage_breakdown as Record<string, number>) ?? {};
      const workloadMetrics =
        (snap?.workload_metrics as Record<string, number>) ?? {};

      return {
        accountId: accId,
        name: (acc.name as string) ?? "Unnamed",
        ownerName: owner?.full_name ?? null,
        ownerEmail: owner?.email ?? null,
        accountStatus: effectiveStatus,
        createdAt: acc.created_at as string,
        measuredAt: (snap?.measured_at as string | null) ?? null,
        measurementStatus: snap
          ? ((snap.measurement_status as string) ?? "complete")
          : "not_measured",
        estimatedDbBytes: snap ? Number(snap.estimated_db_bytes ?? 0) : 0,
        attributedMediaBytes: snap
          ? Number(snap.attributed_media_bytes ?? 0)
          : 0,
        totalTrackedBytes: snap ? Number(snap.total_tracked_bytes ?? 0) : 0,
        mediaObjectCount: snap ? Number(snap.media_object_count ?? 0) : 0,
        storageBreakdown,
        entityCounts,
        aiMetrics,
        workloadMetrics,
        completeness: (snap?.completeness as Record<string, unknown>) ?? null,
        errorMessage: (snap?.error_message as string | null) ?? null,
      };
    });

    // Global platform summary across ALL orgs (active, suspended, archived)
    let totalEstimatedDbBytes = 0;
    let totalAttributedMediaBytes = 0;
    let totalMessages = 0;
    let totalAiRequests = 0;
    let measuredCount = 0;
    let notMeasuredCount = 0;

    for (const org of enriched) {
      if (org.measurementStatus === "not_measured") {
        notMeasuredCount += 1;
      } else {
        measuredCount += 1;
        totalEstimatedDbBytes += org.estimatedDbBytes;
        totalAttributedMediaBytes += org.attributedMediaBytes;
        totalMessages += Number(org.entityCounts.messages ?? 0);
        totalAiRequests += Number(org.aiMetrics.total_requests ?? 0);
      }
    }

    const topOrganizations = [...enriched]
      .sort((a, b) => b.totalTrackedBytes - a.totalTrackedBytes)
      .slice(0, 5)
      .map((o) => ({
        accountId: o.accountId,
        name: o.name,
        accountStatus: o.accountStatus,
        totalTrackedBytes: o.totalTrackedBytes,
        estimatedDbBytes: o.estimatedDbBytes,
        attributedMediaBytes: o.attributedMediaBytes,
      }));

    // Filtering + sorting for table
    const filtered = enriched.filter((o) => {
      if (statusFilter !== "all" && o.accountStatus !== statusFilter) {
        return false;
      }
      if (search) {
        const hay = `${o.name} ${o.ownerName ?? ""} ${o.ownerEmail ?? ""}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      switch (sortBy) {
        case "db_bytes":
          return b.estimatedDbBytes - a.estimatedDbBytes;
        case "media_bytes":
          return b.attributedMediaBytes - a.attributedMediaBytes;
        case "ai_requests":
          return (
            Number(b.aiMetrics.total_requests ?? 0) -
            Number(a.aiMetrics.total_requests ?? 0)
          );
        case "messages":
          return (
            Number(b.entityCounts.messages ?? 0) -
            Number(a.entityCounts.messages ?? 0)
          );
        case "contacts":
          return (
            Number(b.entityCounts.contacts ?? 0) -
            Number(a.entityCounts.contacts ?? 0)
          );
        case "name":
          return a.name.localeCompare(b.name);
        case "total_bytes":
        default:
          return b.totalTrackedBytes - a.totalTrackedBytes;
      }
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const offset = (page - 1) * pageSize;
    const paginated = filtered.slice(offset, offset + pageSize);

    const infraRow = infraRes.data as Record<string, unknown> | null;
    const infrastructure = infraRow
      ? {
          snapshotDate: infraRow.snapshot_date as string,
          measuredAt: infraRow.measured_at as string,
          totalEstimatedTenantDbBytes: Number(
            infraRow.total_estimated_tenant_db_bytes ?? 0,
          ),
          totalAttributedMediaBytes: Number(
            infraRow.total_attributed_media_bytes ?? 0,
          ),
          unattributedMediaObjects: Number(
            infraRow.unattributed_media_objects ?? 0,
          ),
          unattributedMediaBytes: Number(
            infraRow.unattributed_media_bytes ?? 0,
          ),
          postgresDatabaseBytes:
            infraRow.postgres_database_bytes !== null &&
            infraRow.postgres_database_bytes !== undefined
              ? Number(infraRow.postgres_database_bytes)
              : null,
          unattributedDbOverheadBytes:
            infraRow.unattributed_db_overhead_bytes !== null &&
            infraRow.unattributed_db_overhead_bytes !== undefined
              ? Number(infraRow.unattributed_db_overhead_bytes)
              : null,
          supabaseMetrics: infraRow.supabase_metrics ?? null,
          vercelMetrics: infraRow.vercel_metrics ?? null,
          measurementStatus: infraRow.measurement_status as string,
          notes: (infraRow.notes as string | null) ?? null,
        }
      : null;

    const capacityAlerts = infrastructure
      ? evaluateCapacityAlerts(
          {
            postgresDatabaseBytes: infrastructure.postgresDatabaseBytes,
            totalAttributedMediaBytes: infrastructure.totalAttributedMediaBytes,
            unattributedMediaBytes: infrastructure.unattributedMediaBytes,
          },
          config,
        )
      : [];

    const history = Array.from(historyByDate.values()).sort((a, b) =>
      a.date.localeCompare(b.date),
    );

    return NextResponse.json({
      migrationPending: false,
      config,
      infrastructure,
      capacityAlerts,
      summary: {
        totalEstimatedDbBytes,
        totalAttributedMediaBytes,
        totalTrackedBytes: totalEstimatedDbBytes + totalAttributedMediaBytes,
        totalMessages,
        totalAiRequests,
        measuredCount,
        notMeasuredCount,
        topOrganizations,
      },
      organizations: paginated,
      pagination: { page, pageSize, total, totalPages },
      history,
      infraHistory: infraHistoryRes.data ?? [],
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
