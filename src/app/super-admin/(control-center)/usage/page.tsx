"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  Cpu,
  Database,
  Download,
  HardDrive,
  Info,
  Layers,
  MessageSquare,
  RefreshCw,
  Search,
  Server,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MonitoringConfigCard } from "@/components/super-admin/monitoring-config-card";
import { ReauthDialog } from "@/components/super-admin/reauth-dialog";
import {
  formatBytes,
  type CapacityAlert,
  type InfrastructureMetric,
  type PlatformMonitoringConfig,
  type SupabaseProjectMetrics,
  type VercelProjectMetrics,
} from "@/lib/platform/resource-monitoring";

interface OrgUsageRow {
  accountId: string;
  name: string;
  ownerName: string | null;
  ownerEmail: string | null;
  accountStatus: string;
  createdAt: string;
  measuredAt: string | null;
  measurementStatus: string;
  estimatedDbBytes: number;
  attributedMediaBytes: number;
  totalTrackedBytes: number;
  mediaObjectCount: number;
  storageBreakdown: Record<string, number>;
  entityCounts: Record<string, number>;
  aiMetrics: Record<string, unknown>;
  workloadMetrics: Record<string, number>;
  completeness: Record<string, unknown> | null;
  errorMessage: string | null;
}

interface UsageApiResponse {
  migrationPending: boolean;
  config: PlatformMonitoringConfig;
  infrastructure: {
    snapshotDate: string;
    measuredAt: string;
    totalEstimatedTenantDbBytes: number;
    totalAttributedMediaBytes: number;
    unattributedMediaObjects: number;
    unattributedMediaBytes: number;
    postgresDatabaseBytes: number | null;
    unattributedDbOverheadBytes: number | null;
    supabaseMetrics: SupabaseProjectMetrics | null;
    vercelMetrics: VercelProjectMetrics | null;
    measurementStatus: string;
    notes: string | null;
  } | null;
  capacityAlerts: CapacityAlert[];
  summary: {
    totalEstimatedDbBytes: number;
    totalAttributedMediaBytes: number;
    totalTrackedBytes: number;
    totalMessages: number;
    totalAiRequests: number;
    measuredCount: number;
    notMeasuredCount: number;
    topOrganizations: Array<{
      accountId: string;
      name: string;
      accountStatus: string;
      totalTrackedBytes: number;
      estimatedDbBytes: number;
      attributedMediaBytes: number;
    }>;
  };
  organizations: OrgUsageRow[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  history: Array<{
    date: string;
    estimatedDbBytes: number;
    attributedMediaBytes: number;
    incomingMessages24h: number;
    outgoingMessages24h: number;
    aiRequests: number;
    aiTokens: number;
  }>;
}

interface OrgHistorySnapshot {
  snapshot_date: string;
  measured_at: string;
  measurement_status: string;
  estimated_db_bytes: number;
  attributed_media_bytes: number;
  total_tracked_bytes: number;
  media_object_count: number;
  ai_metrics: Record<string, number>;
  workload_metrics: Record<string, number>;
}

function renderInfraValue(metric: InfrastructureMetric | undefined): string {
  if (!metric || metric.status === "not_configured") return "Not configured";
  if (metric.status === "unavailable" || metric.value === null) {
    return metric.note?.includes("Unavailable on current plan")
      ? "Unavailable on current plan"
      : "Metric unavailable";
  }
  if (metric.unit === "bytes") return formatBytes(metric.value);
  if (metric.unit === "percent") return `${metric.value}%`;
  return metric.value.toLocaleString();
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    active: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    suspended: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    expired: "bg-destructive/15 text-destructive",
    archived: "bg-muted text-muted-foreground",
    complete: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    partial: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    failed: "bg-destructive/15 text-destructive",
    not_measured: "bg-muted text-muted-foreground",
  };
  const label =
    status === "not_measured"
      ? "Not Measured"
      : status.charAt(0).toUpperCase() + status.slice(1);
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${styles[status] ?? "bg-muted text-muted-foreground"}`}
    >
      {label}
    </span>
  );
}

function MiniBarChart({
  title,
  subtitle,
  items,
  valueFormatter,
  emptyLabel,
}: {
  title: string;
  subtitle: string;
  items: Array<{ label: string; value: number }>;
  valueFormatter: (v: number) => string;
  emptyLabel: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="rounded-xl border border-border bg-card p-5 space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </div>
      {items.length === 0 ? (
        <div className="flex h-36 items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
          {emptyLabel}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex h-36 items-end gap-1.5 pt-4">
            {items.map((item) => {
              const pct = Math.max(4, Math.round((item.value / max) * 100));
              return (
                <div
                  key={item.label}
                  className="group relative flex flex-1 flex-col items-center justify-end h-full"
                  title={`${item.label}: ${valueFormatter(item.value)}`}
                >
                  <div
                    className="w-full rounded-t bg-primary/85 transition-colors group-hover:bg-primary"
                    style={{ height: `${pct}%` }}
                  />
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{items[0]?.label}</span>
            <span>Peak: {valueFormatter(max)}</span>
            <span>{items[items.length - 1]?.label}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export default function SuperAdminUsagePage() {
  const [data, setData] = useState<UsageApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortBy, setSortBy] = useState("total_bytes");
  const [days, setDays] = useState(30);
  const [page, setPage] = useState(1);

  const [measuringScope, setMeasuringScope] = useState<string | null>(null);
  const [reauthPendingAccountId, setReauthPendingAccountId] = useState<
    string | undefined | null
  >(null);
  const [selectedOrg, setSelectedOrg] = useState<OrgUsageRow | null>(null);
  const [orgHistory, setOrgHistory] = useState<OrgHistorySnapshot[]>([]);
  const [orgHistoryLoading, setOrgHistoryLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        search,
        status: statusFilter,
        sortBy,
        days: String(days),
        page: String(page),
        pageSize: "20",
      });
      const res = await fetch(`/api/super-admin/usage?${qs.toString()}`, {
        cache: "no-store",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error || "Failed to load resource monitor.");
        return;
      }
      setData(body as UsageApiResponse);
    } catch {
      setError("Network error while loading resource monitor.");
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, sortBy, days, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const runMeasure = async (accountId?: string) => {
    setMeasuringScope(accountId ?? "all");
    setError(null);
    try {
      const res = await fetch("/api/super-admin/usage/measure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(accountId ? { accountId } : {}),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        if (body?.code === "REAUTH_REQUIRED") {
          setReauthPendingAccountId(accountId ?? "");
          return;
        }
        setError(body?.error || "Failed to trigger resource measurement.");
        return;
      }
      await load();
    } catch {
      setError("Network error while measuring resources.");
    } finally {
      setMeasuringScope(null);
    }
  };

  const openDetails = async (org: OrgUsageRow) => {
    setSelectedOrg(org);
    setOrgHistoryLoading(true);
    setOrgHistory([]);
    try {
      const res = await fetch(
        `/api/super-admin/usage/history?accountId=${encodeURIComponent(org.accountId)}&days=${days}`,
        { cache: "no-store" },
      );
      const body = await res.json().catch(() => null);
      if (res.ok && Array.isArray(body?.snapshots)) {
        setOrgHistory(body.snapshots as OrgHistorySnapshot[]);
      }
    } finally {
      setOrgHistoryLoading(false);
    }
  };

  const infra = data?.infrastructure ?? null;
  const supa = infra?.supabaseMetrics ?? null;
  const vercel = infra?.vercelMetrics ?? null;
  const summary = data?.summary;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">
            NEDVIXCRM Resource Monitor
          </h2>
          <p className="text-sm text-muted-foreground">
            Tenant-scoped database estimates, attributed Supabase Storage, AI consumption, and project-level infrastructure health.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-card p-0.5 text-xs">
            {[7, 30, 90].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  days === d
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {d}d
              </button>
            ))}
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              window.location.href = "/api/super-admin/usage/export";
            }}
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
          <Button
            size="sm"
            disabled={measuringScope !== null || data?.migrationPending}
            onClick={() => void runMeasure()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${measuringScope === "all" ? "animate-spin" : ""}`}
            />
            {measuringScope === "all" ? "Measuring..." : "Measure All"}
          </Button>
        </div>
      </div>

      {data?.migrationPending && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-foreground">
          Migration <code className="font-mono">080_sa5_resource_monitoring.sql</code> is pending. Apply it in Supabase to enable snapshot storage and pg_column_size estimation.
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Capacity Alerts */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-foreground">
          Capacity Alerts
        </h3>
        {data && data.capacityAlerts.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {data.capacityAlerts.map((alert) => (
              <div
                key={alert.id}
                className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4"
              >
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {alert.metricLabel} ({alert.severity.toUpperCase()})
                    </span>
                    <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                      {alert.utilizationPct}% used
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-background/60">
                    <div
                      className="h-full bg-primary"
                      style={{ width: `${Math.min(100, alert.utilizationPct)}%` }}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {formatBytes(alert.used)} of {formatBytes(alert.limit)} verified project quota
                  </p>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-2.5 rounded-xl border border-border bg-card p-4 text-xs text-muted-foreground">
            <Info className="h-4 w-4 shrink-0 text-primary" />
            <span>
              No capacity thresholds exceeded. Thresholds (70% / 85% / 95%) trigger only on metrics with verified project quotas (<code className="font-mono">SUPABASE_DB_QUOTA_BYTES</code>, <code className="font-mono">SUPABASE_STORAGE_QUOTA_BYTES</code>).
            </span>
          </div>
        )}
      </section>

      {/* Infrastructure Overview Cards */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            Infrastructure Overview
          </h3>
          <span className="text-xs text-muted-foreground">
            Last measured:{" "}
            {infra?.measuredAt
              ? new Date(infra.measuredAt).toLocaleString()
              : "Not yet measured"}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Supabase Database Usage (Actual)</span>
              <Database className="h-4 w-4 text-primary" />
            </div>
            <p className="text-2xl font-bold text-foreground">
              {infra?.postgresDatabaseBytes !== null &&
              infra?.postgresDatabaseBytes !== undefined
                ? formatBytes(infra.postgresDatabaseBytes)
                : "Not yet measured"}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Tenant row estimates: {formatBytes(summary?.totalEstimatedDbBytes ?? 0)} · Shared indexes/TOAST/WAL/catalogs:{" "}
              {infra?.unattributedDbOverheadBytes !== null &&
              infra?.unattributedDbOverheadBytes !== undefined
                ? formatBytes(infra.unattributedDbOverheadBytes)
                : "Unavailable"}
            </p>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Supabase Object Storage (Attributed)</span>
              <HardDrive className="h-4 w-4 text-primary" />
            </div>
            <p className="text-2xl font-bold text-foreground">
              {formatBytes(summary?.totalAttributedMediaBytes ?? 0)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Unattributed objects: {infra?.unattributedMediaObjects ?? 0} (
              {formatBytes(infra?.unattributedMediaBytes ?? 0)})
            </p>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Total Tracked Tenant Data (Estimated)</span>
              <Layers className="h-4 w-4 text-primary" />
            </div>
            <p className="text-2xl font-bold text-foreground">
              {formatBytes(summary?.totalTrackedBytes ?? 0)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Measured orgs: {summary?.measuredCount ?? 0} · Not measured:{" "}
              {summary?.notMeasuredCount ?? 0}
            </p>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Total Tracked Messages &amp; AI Requests</span>
              <MessageSquare className="h-4 w-4 text-primary" />
            </div>
            <p className="text-2xl font-bold text-foreground">
              {(summary?.totalMessages ?? 0).toLocaleString()} msgs
            </p>
            <p className="text-[11px] text-muted-foreground">
              AI requests across all orgs: {(summary?.totalAiRequests ?? 0).toLocaleString()}
            </p>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Supabase Host (RAM / CPU / Connections)</span>
              <Server className="h-4 w-4 text-primary" />
            </div>
            <p className="text-base font-semibold text-foreground">
              RAM: {renderInfraValue(supa?.ramUtilization)} · CPU:{" "}
              {renderInfraValue(supa?.cpuUtilization)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Connections: {renderInfraValue(supa?.dbConnections)} · Project-level only
            </p>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Vercel Project Functions</span>
              <Cpu className="h-4 w-4 text-primary" />
            </div>
            <p className="text-base font-semibold text-foreground">
              {renderInfraValue(vercel?.functionInvocations)}
            </p>
            <p className="text-[11px] text-muted-foreground">
              {vercel?.note ?? "Optional: set VERCEL_ACCESS_TOKEN & VERCEL_PROJECT_ID on server."}
            </p>
          </div>
        </div>
      </section>

      {/* Organization Resource Usage Table */}
      <section className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-foreground">
              Organization Resource Usage
            </h3>
            <p className="text-xs text-muted-foreground">
              Includes active, suspended, expired, and archived organizations.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search organization..."
                className="h-8 w-48 pl-8 text-xs"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="expired">Expired</option>
              <option value="archived">Archived</option>
            </select>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
            >
              <option value="total_bytes">Sort: Total Tracked Data</option>
              <option value="db_bytes">Sort: Estimated DB</option>
              <option value="media_bytes">Sort: Attributed Media</option>
              <option value="messages">Sort: Messages</option>
              <option value="ai_requests">Sort: AI Requests</option>
              <option value="contacts">Sort: Contacts</option>
              <option value="name">Sort: Name</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border text-[11px] uppercase text-muted-foreground">
              <tr>
                <th className="py-2.5 pr-3">Organization</th>
                <th className="py-2.5 px-2">Status</th>
                <th className="py-2.5 px-2 text-right">Est. DB</th>
                <th className="py-2.5 px-2 text-right">Media Storage</th>
                <th className="py-2.5 px-2 text-right">Total Tracked</th>
                <th className="py-2.5 px-2 text-right">Contacts</th>
                <th className="py-2.5 px-2 text-right">Messages</th>
                <th className="py-2.5 px-2 text-right">Leads</th>
                <th className="py-2.5 px-2 text-right">AI Req / Tokens</th>
                <th className="py-2.5 px-2">Last Measured</th>
                <th className="py-2.5 px-2">Snapshot</th>
                <th className="py-2.5 pl-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr>
                  <td colSpan={12} className="py-8 text-center text-muted-foreground">
                    Loading cached usage snapshots...
                  </td>
                </tr>
              ) : !data || data.organizations.length === 0 ? (
                <tr>
                  <td colSpan={12} className="py-8 text-center text-muted-foreground">
                    No organizations match the current filter.
                  </td>
                </tr>
              ) : (
                data.organizations.map((org) => (
                  <tr key={org.accountId} className="hover:bg-card-2/60">
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-foreground">{org.name}</div>
                      {org.ownerEmail && (
                        <div className="text-[11px] text-muted-foreground">
                          {org.ownerEmail}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-2">
                      <StatusBadge status={org.accountStatus} />
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono">
                      {org.measurementStatus === "not_measured"
                        ? "—"
                        : formatBytes(org.estimatedDbBytes)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono">
                      {org.measurementStatus === "not_measured"
                        ? "—"
                        : formatBytes(org.attributedMediaBytes)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono font-semibold text-foreground">
                      {org.measurementStatus === "not_measured"
                        ? "—"
                        : formatBytes(org.totalTrackedBytes)}
                    </td>
                    <td className="py-2.5 px-2 text-right">
                      {Number(org.entityCounts.contacts ?? 0).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right">
                      {Number(org.entityCounts.messages ?? 0).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right">
                      {Number(org.entityCounts.leads ?? 0).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right">
                      {Number(org.aiMetrics.total_requests ?? 0).toLocaleString()} /{" "}
                      {Number(org.aiMetrics.total_tokens ?? 0).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-muted-foreground">
                      {org.measuredAt
                        ? new Date(org.measuredAt).toLocaleDateString()
                        : "Never"}
                    </td>
                    <td className="py-2.5 px-2">
                      <StatusBadge status={org.measurementStatus} />
                    </td>
                    <td className="py-2.5 pl-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={measuringScope !== null || data.migrationPending}
                          onClick={() => void runMeasure(org.accountId)}
                          title="Refresh organization snapshot"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${
                              measuringScope === org.accountId ? "animate-spin" : ""
                            }`}
                          />
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => void openDetails(org)}
                        >
                          Details
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {data && data.pagination.totalPages > 1 && (
          <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
            <span>
              Page {data.pagination.page} of {data.pagination.totalPages} ({data.pagination.total} total)
            </span>
            <div className="flex gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </section>

      {/* Historical Analytics & Top Consumers */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <MiniBarChart
          title="Database Growth Over Time (Estimated Tenant DB)"
          subtitle={`Daily pg_column_size sum across all measured organizations (${days}d)`}
          items={(data?.history ?? []).map((h) => ({
            label: h.date.slice(5),
            value: h.estimatedDbBytes,
          }))}
          valueFormatter={(v) => formatBytes(v)}
          emptyLabel="No historical database snapshots collected yet. Run a measurement to start tracking."
        />
        <MiniBarChart
          title="Media Storage Growth (Attributed Supabase Storage)"
          subtitle={`chat-media, flow-media, and avatars (${days}d)`}
          items={(data?.history ?? []).map((h) => ({
            label: h.date.slice(5),
            value: h.attributedMediaBytes,
          }))}
          valueFormatter={(v) => formatBytes(v)}
          emptyLabel="No historical storage snapshots collected yet."
        />
        <MiniBarChart
          title="Daily Message Workload (24h Window)"
          subtitle="Combined incoming + outgoing WhatsApp message volume"
          items={(data?.history ?? []).map((h) => ({
            label: h.date.slice(5),
            value: h.incomingMessages24h + h.outgoingMessages24h,
          }))}
          valueFormatter={(v) => `${v.toLocaleString()} msgs`}
          emptyLabel="No message workload history recorded yet."
        />
        <MiniBarChart
          title="AI Consumption Trends (Tokens)"
          subtitle="Total AI tokens recorded across auto-reply, drafts, and lead classification"
          items={(data?.history ?? []).map((h) => ({
            label: h.date.slice(5),
            value: h.aiTokens,
          }))}
          valueFormatter={(v) => `${v.toLocaleString()} tokens`}
          emptyLabel="No AI token usage history recorded yet."
        />
      </section>

      {/* Top Organizations by Tracked Storage */}
      <section className="rounded-xl border border-border bg-card p-5 space-y-3">
        <h3 className="text-sm font-semibold text-foreground">
          Largest Organizations by Tracked Storage
        </h3>
        {!summary || summary.topOrganizations.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No organization snapshots available yet.
          </p>
        ) : (
          <div className="space-y-2.5">
            {summary.topOrganizations.map((org) => {
              const maxBytes = Math.max(
                1,
                summary.topOrganizations[0]?.totalTrackedBytes ?? 1,
              );
              const pct = Math.round((org.totalTrackedBytes / maxBytes) * 100);
              return (
                <div key={org.accountId} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">
                      {org.name}{" "}
                      <span className="text-muted-foreground">
                        ({org.accountStatus})
                      </span>
                    </span>
                    <span className="font-mono text-foreground">
                      {formatBytes(org.totalTrackedBytes)} (DB{" "}
                      {formatBytes(org.estimatedDbBytes)} + Media{" "}
                      {formatBytes(org.attributedMediaBytes)})
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary"
                      style={{ width: `${Math.max(2, pct)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Monitoring Configuration */}
      <MonitoringConfigCard onMeasured={() => void load()} />

      {/* Organization Details Dialog */}
      <Dialog
        open={selectedOrg !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedOrg(null);
        }}
      >
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          {selectedOrg && (
            <>
              <DialogHeader>
                <DialogTitle>{selectedOrg.name} — Resource Breakdown</DialogTitle>
                <DialogDescription>
                  Status: {selectedOrg.accountStatus} · Last measured:{" "}
                  {selectedOrg.measuredAt
                    ? new Date(selectedOrg.measuredAt).toLocaleString()
                    : "Not yet measured"}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-5 text-xs">
                {/* Media Storage Breakdown */}
                <div className="rounded-lg border border-border bg-card-2 p-4 space-y-2">
                  <div className="flex items-center gap-2 font-semibold text-foreground">
                    <HardDrive className="h-4 w-4 text-primary" />
                    <span>Attributed Media Storage ({selectedOrg.mediaObjectCount} objects)</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <div className="text-muted-foreground">chat-media</div>
                      <div className="font-mono font-semibold">
                        {formatBytes(selectedOrg.storageBreakdown.chat_media_bytes ?? 0)} (
                        {selectedOrg.storageBreakdown.chat_media_objects ?? 0})
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">flow-media</div>
                      <div className="font-mono font-semibold">
                        {formatBytes(selectedOrg.storageBreakdown.flow_media_bytes ?? 0)} (
                        {selectedOrg.storageBreakdown.flow_media_objects ?? 0})
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">avatars</div>
                      <div className="font-mono font-semibold">
                        {formatBytes(selectedOrg.storageBreakdown.avatars_bytes ?? 0)} (
                        {selectedOrg.storageBreakdown.avatars_objects ?? 0})
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">other</div>
                      <div className="font-mono font-semibold">
                        {formatBytes(selectedOrg.storageBreakdown.other_bytes ?? 0)} (
                        {selectedOrg.storageBreakdown.other_objects ?? 0})
                      </div>
                    </div>
                  </div>
                </div>

                {/* AI Consumption */}
                <div className="rounded-lg border border-border bg-card-2 p-4 space-y-2">
                  <div className="flex items-center gap-2 font-semibold text-foreground">
                    <Bot className="h-4 w-4 text-primary" />
                    <span>AI Consumption</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <div className="text-muted-foreground">Provider / Model</div>
                      <div className="font-semibold">
                        {String(selectedOrg.aiMetrics.provider ?? "Not configured")} /{" "}
                        {String(selectedOrg.aiMetrics.model ?? "—")}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">Requests (Reply / Class.)</div>
                      <div className="font-semibold">
                        {Number(selectedOrg.aiMetrics.reply_requests ?? 0).toLocaleString()} /{" "}
                        {Number(selectedOrg.aiMetrics.classification_requests ?? 0).toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">Input / Output Tokens</div>
                      <div className="font-semibold">
                        {Number(selectedOrg.aiMetrics.input_tokens ?? 0).toLocaleString()} /{" "}
                        {Number(selectedOrg.aiMetrics.output_tokens ?? 0).toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">24h / 30d Requests</div>
                      <div className="font-semibold">
                        {Number(selectedOrg.aiMetrics.daily_requests ?? 0).toLocaleString()} /{" "}
                        {Number(selectedOrg.aiMetrics.monthly_requests ?? 0).toLocaleString()}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Workload Activity Indicators */}
                <div className="rounded-lg border border-border bg-card-2 p-4 space-y-2">
                  <div className="flex items-center gap-2 font-semibold text-foreground">
                    <Activity className="h-4 w-4 text-primary" />
                    <span>Workload Activity Indicators (Not Per-Tenant RAM/CPU)</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div>
                      <div className="text-muted-foreground">24h Inbound / Outbound</div>
                      <div className="font-semibold">
                        {selectedOrg.workloadMetrics.incoming_messages_24h ?? 0} /{" "}
                        {selectedOrg.workloadMetrics.outgoing_messages_24h ?? 0}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">24h Automations / Flows</div>
                      <div className="font-semibold">
                        {selectedOrg.workloadMetrics.automation_executions_24h ?? 0} /{" "}
                        {selectedOrg.workloadMetrics.flow_executions_24h ?? 0}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">30d Broadcasts</div>
                      <div className="font-semibold">
                        {selectedOrg.workloadMetrics.broadcasts_30d ?? 0}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">24h Record Growth</div>
                      <div className="font-semibold">
                        +{selectedOrg.workloadMetrics.daily_record_growth ?? 0} rows
                      </div>
                    </div>
                  </div>
                </div>

                {/* Entity Counts */}
                <div className="rounded-lg border border-border bg-card-2 p-4 space-y-2">
                  <div className="font-semibold text-foreground">
                    Verified Entity Counts
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {Object.entries(selectedOrg.entityCounts).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2 rounded bg-background/60 px-2 py-1">
                        <span className="text-muted-foreground">{k.replace(/_/g, " ")}</span>
                        <span className="font-mono font-semibold">{Number(v).toLocaleString()}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Org History */}
                <div className="rounded-lg border border-border bg-card-2 p-4 space-y-2">
                  <div className="font-semibold text-foreground">
                    Snapshot History ({days}d)
                  </div>
                  {orgHistoryLoading ? (
                    <div className="text-muted-foreground">Loading history...</div>
                  ) : orgHistory.length === 0 ? (
                    <div className="text-muted-foreground">No historical snapshots yet.</div>
                  ) : (
                    <div className="max-h-40 overflow-y-auto space-y-1">
                      {orgHistory.map((h) => (
                        <div
                          key={h.snapshot_date}
                          className="flex items-center justify-between border-b border-border/50 py-1 font-mono text-[11px]"
                        >
                          <span>{h.snapshot_date}</span>
                          <span>DB: {formatBytes(h.estimated_db_bytes)}</span>
                          <span>Media: {formatBytes(h.attributed_media_bytes)}</span>
                          <span>Total: {formatBytes(h.total_tracked_bytes)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <ReauthDialog
        open={reauthPendingAccountId !== null}
        onOpenChange={(open) => {
          if (!open) setReauthPendingAccountId(null);
        }}
        onSuccess={() => {
          const target = reauthPendingAccountId;
          setReauthPendingAccountId(null);
          void runMeasure(target || undefined);
        }}
      />
    </div>
  );
}
