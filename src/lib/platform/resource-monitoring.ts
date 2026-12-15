import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/lib/automations/admin-client";

export type MeasurementStatus = "complete" | "partial" | "failed" | "not_measured";
export type MetricAvailabilityStatus = "ok" | "not_configured" | "unavailable";
export type MeasurementFrequency = "manual" | "daily" | "hourly_6" | "hourly_12";

export interface InfrastructureMetric {
  status: MetricAvailabilityStatus;
  value: number | null;
  limit: number | null;
  unit: "bytes" | "percent" | "count" | "requests";
  scope: "project" | "team" | "unavailable";
  note?: string;
}

export interface SupabaseProjectMetrics {
  configured: boolean;
  status: MetricAvailabilityStatus;
  databaseSize: InfrastructureMetric;
  fileStorageSize: InfrastructureMetric;
  ramUtilization: InfrastructureMetric;
  cpuUtilization: InfrastructureMetric;
  dbConnections: InfrastructureMetric;
  egressBandwidth: InfrastructureMetric;
  note?: string;
}

export interface VercelProjectMetrics {
  configured: boolean;
  status: MetricAvailabilityStatus;
  functionInvocations: InfrastructureMetric;
  activeCpuUsage: InfrastructureMetric;
  provisionedMemory: InfrastructureMetric;
  bandwidth: InfrastructureMetric;
  executionFailures: InfrastructureMetric;
  note?: string;
}

export interface StorageBreakdown {
  chat_media_bytes: number;
  chat_media_objects: number;
  flow_media_bytes: number;
  flow_media_objects: number;
  avatars_bytes: number;
  avatars_objects: number;
  other_bytes: number;
  other_objects: number;
}

export interface EntityCounts {
  members: number;
  contacts: number;
  conversations: number;
  messages: number;
  incoming_messages: number;
  outgoing_messages: number;
  leads: number;
  deals: number;
  pipelines: number;
  followups: number;
  calendar_events: number;
  broadcasts: number;
  automation_executions: number;
  flow_executions: number;
  notifications: number;
  ai_configs: number;
  knowledge_documents: number;
  knowledge_chunks: number;
  audit_logs: number;
}

export interface AiMetrics {
  total_requests: number;
  reply_requests: number;
  classification_requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  daily_requests: number;
  monthly_requests: number;
  provider: string | null;
  model: string | null;
}

export interface WorkloadMetrics {
  incoming_messages_24h: number;
  outgoing_messages_24h: number;
  ai_requests_24h: number;
  automation_executions_24h: number;
  flow_executions_24h: number;
  broadcasts_30d: number;
  lead_events_24h: number;
  daily_record_growth: number;
}

export interface PlatformMonitoringConfig {
  measurementFrequency: MeasurementFrequency;
  retentionDays: number;
  warningThresholdPct: number;
  elevatedThresholdPct: number;
  criticalThresholdPct: number;
  batchSize: number;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  supabaseMonitoringConfigured: boolean;
  vercelMonitoringConfigured: boolean;
}

export interface CapacityAlert {
  id: string;
  metricLabel: string;
  severity: "warning" | "elevated" | "critical";
  utilizationPct: number;
  used: number;
  limit: number;
  unit: string;
  scope: "project" | "team";
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return "Unavailable";
  }
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const val = bytes / 1024 ** idx;
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[idx]}`;
}

export function extractSupabaseProjectRef(): string | null {
  if (process.env.SUPABASE_PROJECT_REF?.trim()) {
    return process.env.SUPABASE_PROJECT_REF.trim();
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!url) return null;
  try {
    const host = new URL(url).hostname;
    const match = /^([a-z0-9-]+)\.supabase\.co$/i.exec(host);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function unavailableMetric(
  status: MetricAvailabilityStatus,
  unit: InfrastructureMetric["unit"],
  note: string,
): InfrastructureMetric {
  return {
    status,
    value: null,
    limit: null,
    unit,
    scope: status === "not_configured" ? "unavailable" : "project",
    note,
  };
}

/**
 * Optional server-side Supabase Management API collector.
 * Never throws or fabricates values; returns clear availability status.
 */
export async function collectSupabaseProjectMetrics(
  postgresDatabaseBytes: number | null,
): Promise<SupabaseProjectMetrics> {
  const token = process.env.SUPABASE_MANAGEMENT_ACCESS_TOKEN?.trim();
  const ref = extractSupabaseProjectRef();

  const dbSizeMetric: InfrastructureMetric =
    postgresDatabaseBytes !== null
      ? {
          status: "ok",
          value: postgresDatabaseBytes,
          limit: parsePositiveEnvBytes("SUPABASE_DB_QUOTA_BYTES"),
          unit: "bytes",
          scope: "project",
          note: "Measured via pg_database_size(current_database())",
        }
      : unavailableMetric("unavailable", "bytes", "Database size not yet measured");

  if (!token || !ref) {
    return {
      configured: false,
      status: "not_configured",
      databaseSize: dbSizeMetric,
      fileStorageSize: unavailableMetric(
        "not_configured",
        "bytes",
        "Set SUPABASE_MANAGEMENT_ACCESS_TOKEN on the server to query project storage quotas",
      ),
      ramUtilization: unavailableMetric(
        "not_configured",
        "percent",
        "Not configured",
      ),
      cpuUtilization: unavailableMetric(
        "not_configured",
        "percent",
        "Not configured",
      ),
      dbConnections: unavailableMetric(
        "not_configured",
        "count",
        "Not configured",
      ),
      egressBandwidth: unavailableMetric(
        "not_configured",
        "bytes",
        "Not configured",
      ),
      note: "Set SUPABASE_MANAGEMENT_ACCESS_TOKEN (and optionally SUPABASE_PROJECT_REF) for project-level telemetry.",
    };
  }

  try {
    const res = await fetch(
      `https://api.supabase.com/v1/projects/${encodeURIComponent(ref)}/health`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8_000),
      },
    );

    if (!res.ok) {
      const note =
        res.status === 401 || res.status === 403
          ? "Supabase Management API token rejected or lacks project scope"
          : `Unavailable on current plan (HTTP ${res.status})`;
      return {
        configured: true,
        status: "unavailable",
        databaseSize: dbSizeMetric,
        fileStorageSize: unavailableMetric("unavailable", "bytes", note),
        ramUtilization: unavailableMetric("unavailable", "percent", note),
        cpuUtilization: unavailableMetric("unavailable", "percent", note),
        dbConnections: unavailableMetric("unavailable", "count", note),
        egressBandwidth: unavailableMetric("unavailable", "bytes", note),
        note,
      };
    }

    return {
      configured: true,
      status: "ok",
      databaseSize: dbSizeMetric,
      fileStorageSize: unavailableMetric(
        "unavailable",
        "bytes",
        "Project bucket quota not exposed by health endpoint",
      ),
      ramUtilization: unavailableMetric(
        "unavailable",
        "percent",
        "Unavailable on current plan",
      ),
      cpuUtilization: unavailableMetric(
        "unavailable",
        "percent",
        "Unavailable on current plan",
      ),
      dbConnections: unavailableMetric(
        "unavailable",
        "count",
        "Unavailable on current plan",
      ),
      egressBandwidth: unavailableMetric(
        "unavailable",
        "bytes",
        "Unavailable on current plan",
      ),
      note: "Supabase project health check succeeded; detailed host metrics depend on Supabase plan tier.",
    };
  } catch {
    return {
      configured: true,
      status: "unavailable",
      databaseSize: dbSizeMetric,
      fileStorageSize: unavailableMetric(
        "unavailable",
        "bytes",
        "Supabase Management API request timed out or failed",
      ),
      ramUtilization: unavailableMetric("unavailable", "percent", "Metric unavailable"),
      cpuUtilization: unavailableMetric("unavailable", "percent", "Metric unavailable"),
      dbConnections: unavailableMetric("unavailable", "count", "Metric unavailable"),
      egressBandwidth: unavailableMetric("unavailable", "bytes", "Metric unavailable"),
      note: "Supabase Management API request failed.",
    };
  }
}

/**
 * Optional server-side Vercel REST API collector.
 * Never throws or fabricates values; returns clear availability status.
 */
export async function collectVercelProjectMetrics(): Promise<VercelProjectMetrics> {
  const token = process.env.VERCEL_ACCESS_TOKEN?.trim();
  const projectId = process.env.VERCEL_PROJECT_ID?.trim();
  const teamId = process.env.VERCEL_TEAM_ID?.trim();

  if (!token || !projectId) {
    return {
      configured: false,
      status: "not_configured",
      functionInvocations: unavailableMetric("not_configured", "count", "Not configured"),
      activeCpuUsage: unavailableMetric("not_configured", "percent", "Not configured"),
      provisionedMemory: unavailableMetric("not_configured", "bytes", "Not configured"),
      bandwidth: unavailableMetric("not_configured", "bytes", "Not configured"),
      executionFailures: unavailableMetric("not_configured", "count", "Not configured"),
      note: "Set VERCEL_ACCESS_TOKEN and VERCEL_PROJECT_ID on the server to enable optional Vercel project checks.",
    };
  }

  try {
    const qs = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
    const res = await fetch(
      `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId)}${qs}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8_000),
      },
    );

    if (!res.ok) {
      const note = `Unavailable on current plan (HTTP ${res.status})`;
      return {
        configured: true,
        status: "unavailable",
        functionInvocations: unavailableMetric("unavailable", "count", note),
        activeCpuUsage: unavailableMetric("unavailable", "percent", note),
        provisionedMemory: unavailableMetric("unavailable", "bytes", note),
        bandwidth: unavailableMetric("unavailable", "bytes", note),
        executionFailures: unavailableMetric("unavailable", "count", note),
        note,
      };
    }

    return {
      configured: true,
      status: "unavailable",
      functionInvocations: unavailableMetric(
        "unavailable",
        "count",
        "Vercel usage metrics require team observability/drains",
      ),
      activeCpuUsage: unavailableMetric("unavailable", "percent", "Unavailable on current plan"),
      provisionedMemory: unavailableMetric("unavailable", "bytes", "Unavailable on current plan"),
      bandwidth: unavailableMetric("unavailable", "bytes", "Unavailable on current plan"),
      executionFailures: unavailableMetric("unavailable", "count", "Unavailable on current plan"),
      note: "Vercel project verified; detailed runtime telemetry requires Vercel Observability Plus or Log Drains.",
    };
  } catch {
    return {
      configured: true,
      status: "unavailable",
      functionInvocations: unavailableMetric("unavailable", "count", "Metric unavailable"),
      activeCpuUsage: unavailableMetric("unavailable", "percent", "Metric unavailable"),
      provisionedMemory: unavailableMetric("unavailable", "bytes", "Metric unavailable"),
      bandwidth: unavailableMetric("unavailable", "bytes", "Metric unavailable"),
      executionFailures: unavailableMetric("unavailable", "count", "Metric unavailable"),
      note: "Vercel API request failed.",
    };
  }
}

function parsePositiveEnvBytes(envName: string): number | null {
  const raw = process.env[envName];
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function evaluateCapacityAlerts(
  infra: {
    postgresDatabaseBytes: number | null;
    totalAttributedMediaBytes: number;
    unattributedMediaBytes: number;
  },
  config: Pick<
    PlatformMonitoringConfig,
    "warningThresholdPct" | "elevatedThresholdPct" | "criticalThresholdPct"
  >,
): CapacityAlert[] {
  const alerts: CapacityAlert[] = [];
  const dbLimit = parsePositiveEnvBytes("SUPABASE_DB_QUOTA_BYTES");
  const storageLimit = parsePositiveEnvBytes("SUPABASE_STORAGE_QUOTA_BYTES");

  const candidates: Array<{
    id: string;
    label: string;
    used: number | null;
    limit: number | null;
    unit: string;
  }> = [
    {
      id: "supabase_db",
      label: "Supabase Postgres Database",
      used: infra.postgresDatabaseBytes,
      limit: dbLimit,
      unit: "bytes",
    },
    {
      id: "supabase_storage",
      label: "Supabase Media Storage",
      used: infra.totalAttributedMediaBytes + infra.unattributedMediaBytes,
      limit: storageLimit,
      unit: "bytes",
    },
  ];

  for (const c of candidates) {
    if (c.used === null || c.limit === null || c.limit <= 0) continue;
    const pct = Math.round((c.used / c.limit) * 1000) / 10;
    let severity: CapacityAlert["severity"] | null = null;
    if (pct >= config.criticalThresholdPct) severity = "critical";
    else if (pct >= config.elevatedThresholdPct) severity = "elevated";
    else if (pct >= config.warningThresholdPct) severity = "warning";
    if (severity) {
      alerts.push({
        id: c.id,
        metricLabel: c.label,
        severity,
        utilizationPct: pct,
        used: c.used,
        limit: c.limit,
        unit: c.unit,
        scope: "project",
      });
    }
  }

  return alerts;
}

export interface MeasurementRunResult {
  runId: string;
  acquired: boolean;
  snapshotDate: string;
  processedAccounts: number;
  succeededAccounts: number;
  failedAccounts: number;
  prunedSnapshots: number;
  errors: Array<{ accountId: string; error: string }>;
}

export async function runCentralizedResourceMeasurement(options: {
  accountIds?: string[];
  prune?: boolean;
}): Promise<MeasurementRunResult> {
  const admin = supabaseAdmin();
  const runId = randomUUID();
  const snapshotDate = new Date().toISOString().slice(0, 10);

  const { data: lockData, error: lockErr } = await admin.rpc(
    "acquire_monitoring_lock",
    { p_owner: runId, p_ttl_seconds: 300 },
  );

  if (lockErr) {
    throw new Error(`Failed to acquire monitoring lock: ${lockErr.message}`);
  }
  if (!lockData) {
    return {
      runId,
      acquired: false,
      snapshotDate,
      processedAccounts: 0,
      succeededAccounts: 0,
      failedAccounts: 0,
      prunedSnapshots: 0,
      errors: [],
    };
  }

  let succeededAccounts = 0;
  let failedAccounts = 0;
  let prunedSnapshots = 0;
  const errors: Array<{ accountId: string; error: string }> = [];

  try {
    const { data: configRow } = await admin
      .from("platform_monitoring_config")
      .select("batch_size")
      .eq("id", 1)
      .maybeSingle();

    const batchSize = Math.max(
      1,
      Math.min(100, Number(configRow?.batch_size ?? 10)),
    );

    let targetIds: string[] = [];
    if (options.accountIds && options.accountIds.length > 0) {
      targetIds = Array.from(new Set(options.accountIds));
    } else {
      // Include active, suspended, and archived accounts (all consume storage)
      const { data: accounts, error: accErr } = await admin
        .from("accounts")
        .select("id")
        .order("created_at", { ascending: true });

      if (accErr) throw accErr;
      targetIds = (accounts ?? []).map((a) => a.id as string);
    }

    for (let i = 0; i < targetIds.length; i += batchSize) {
      const batch = targetIds.slice(i, i + batchSize);
      for (const accountId of batch) {
        try {
          const { error: snapErr } = await admin.rpc(
            "measure_organization_usage_snapshot",
            {
              p_account_id: accountId,
              p_snapshot_date: snapshotDate,
            },
          );
          if (snapErr) {
            throw new Error(snapErr.message);
          }
          succeededAccounts += 1;
        } catch (err) {
          failedAccounts += 1;
          const msg =
            err instanceof Error ? err.message.slice(0, 240) : "Measurement failed";
          errors.push({ accountId, error: msg });
          await admin.from("organization_usage_snapshots").upsert(
            {
              account_id: accountId,
              snapshot_date: snapshotDate,
              measured_at: new Date().toISOString(),
              measurement_status: "failed",
              error_message: msg,
            },
            { onConflict: "account_id,snapshot_date" },
          );
        }
      }
    }

    // Update project-level infrastructure snapshot
    const [{ data: infraRaw }, { data: latestSnapshots }] = await Promise.all([
      admin.rpc("measure_unattributed_storage_and_db_size"),
      admin
        .from("organization_usage_snapshots")
        .select("account_id, estimated_db_bytes, attributed_media_bytes")
        .eq("snapshot_date", snapshotDate),
    ]);

    const pgDbBytes =
      infraRaw && typeof (infraRaw as Record<string, unknown>).postgres_database_bytes === "number"
        ? Number((infraRaw as Record<string, unknown>).postgres_database_bytes)
        : null;
    const unattrObjects =
      infraRaw && typeof (infraRaw as Record<string, unknown>).unattributed_media_objects === "number"
        ? Number((infraRaw as Record<string, unknown>).unattributed_media_objects)
        : 0;
    const unattrBytes =
      infraRaw && typeof (infraRaw as Record<string, unknown>).unattributed_media_bytes === "number"
        ? Number((infraRaw as Record<string, unknown>).unattributed_media_bytes)
        : 0;

    let totalEstDb = 0;
    let totalAttrMedia = 0;
    for (const row of latestSnapshots ?? []) {
      totalEstDb += Number(row.estimated_db_bytes ?? 0);
      totalAttrMedia += Number(row.attributed_media_bytes ?? 0);
    }

    const unattrDbOverhead =
      pgDbBytes !== null ? Math.max(0, pgDbBytes - totalEstDb) : null;

    const [supabaseMetrics, vercelMetrics] = await Promise.all([
      collectSupabaseProjectMetrics(pgDbBytes),
      collectVercelProjectMetrics(),
    ]);

    await admin.from("platform_infrastructure_snapshots").upsert(
      {
        snapshot_date: snapshotDate,
        measured_at: new Date().toISOString(),
        total_estimated_tenant_db_bytes: totalEstDb,
        total_attributed_media_bytes: totalAttrMedia,
        unattributed_media_objects: unattrObjects,
        unattributed_media_bytes: unattrBytes,
        postgres_database_bytes: pgDbBytes,
        unattributed_db_overhead_bytes: unattrDbOverhead,
        supabase_metrics: supabaseMetrics,
        vercel_metrics: vercelMetrics,
        measurement_status: failedAccounts > 0 ? "partial" : "complete",
        notes:
          "Shared indexes, TOAST, WAL, system catalogs, and unallocated space are included in unattributed_db_overhead_bytes.",
      },
      { onConflict: "snapshot_date" },
    );

    if (options.prune !== false) {
      const { data: prunedCount } = await admin.rpc("prune_old_usage_snapshots");
      if (typeof prunedCount === "number") {
        prunedSnapshots = prunedCount;
      }
    }

    await admin.rpc("release_monitoring_lock", {
      p_owner: runId,
      p_success: failedAccounts === 0,
      p_error: failedAccounts > 0 ? `${failedAccounts} organization(s) failed measurement` : null,
    });

    return {
      runId,
      acquired: true,
      snapshotDate,
      processedAccounts: targetIds.length,
      succeededAccounts,
      failedAccounts,
      prunedSnapshots,
      errors,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown measurement failure";
    await admin.rpc("release_monitoring_lock", {
      p_owner: runId,
      p_success: false,
      p_error: msg,
    });
    throw err;
  }
}
