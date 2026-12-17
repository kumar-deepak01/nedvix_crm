"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Clock,
  Cpu,
  Database,
  FolderOpen,
  HardDrive,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ReauthDialog } from "@/components/super-admin/reauth-dialog";
import { formatBytes } from "@/lib/platform/resource-monitoring";

export interface OverviewResourceMetric {
  available: boolean;
  usedBytes: number | null;
  usedPct?: number | null;
  limitBytes: number | null;
  note: string;
}

export interface OverviewSupabaseResources {
  measurementFrequency: string;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  thresholds: {
    warningPct: number;
    elevatedPct: number;
    criticalPct: number;
  };
  database: OverviewResourceMetric;
  fileStorage: OverviewResourceMetric;
  ram: OverviewResourceMetric;
  physicalDisk: OverviewResourceMetric;
}

interface HealthBadge {
  label: string;
  badgeClass: string;
  barClass: string;
}

function getHealthBadge(
  pct: number | null,
  available: boolean,
  thresholds: OverviewSupabaseResources["thresholds"],
): HealthBadge {
  if (!available) {
    return {
      label: "Unavailable",
      badgeClass:
        "border-border bg-card-2 text-muted-foreground",
      barClass: "bg-muted-foreground/40",
    };
  }
  if (pct === null) {
    return {
      label: "Measured",
      badgeClass:
        "border-primary/30 bg-primary-soft text-primary",
      barClass: "bg-primary",
    };
  }
  if (pct >= thresholds.criticalPct) {
    return {
      label: "Critical",
      badgeClass:
        "border-destructive/40 bg-destructive/10 text-destructive",
      barClass: "bg-destructive",
    };
  }
  if (pct >= thresholds.elevatedPct) {
    return {
      label: "Elevated",
      badgeClass:
        "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      barClass: "bg-amber-500",
    };
  }
  if (pct >= thresholds.warningPct) {
    return {
      label: "Warning",
      badgeClass:
        "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      barClass: "bg-amber-500",
    };
  }
  return {
    label: "Healthy",
    badgeClass:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    barClass: "bg-emerald-500",
  };
}

function formatFrequencyLabel(freq: string): string {
  switch (freq) {
    case "daily":
      return "Auto-refreshes once every 24 hours (daily job)";
    case "hourly_12":
      return "Auto-refreshes every 12 hours";
    case "hourly_6":
      return "Auto-refreshes every 6 hours";
    case "manual":
      return "Manual refresh only";
    default:
      return "Auto-refreshes once every 24 hours";
  }
}

export function OverviewResourceCards({
  resources,
  onRefreshed,
}: {
  resources?: OverviewSupabaseResources | null;
  onRefreshed: () => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);
  const inFlightRef = useRef(false);

  const handleManualRefresh = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    setRefreshError(null);

    try {
      const res = await fetch("/api/super-admin/usage/measure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = await res.json().catch(() => null);

      if (!res.ok) {
        if (body?.code === "REAUTH_REQUIRED") {
          setReauthOpen(true);
          return;
        }
        setRefreshError(
          body?.error || "Failed to refresh resource usage. Showing last cached snapshot.",
        );
        return;
      }

      await onRefreshed();
    } catch {
      setRefreshError(
        "Network error while refreshing resource usage. Showing last cached snapshot.",
      );
    } finally {
      inFlightRef.current = false;
      setRefreshing(false);
    }
  };

  const thresholds = resources?.thresholds ?? {
    warningPct: 70,
    elevatedPct: 85,
    criticalPct: 95,
  };

  const items: Array<{
    key: string;
    title: string;
    icon: typeof Database;
    metric: OverviewResourceMetric;
  }> = [
    {
      key: "database",
      title: "Database Usage",
      icon: Database,
      metric: resources?.database ?? {
        available: false,
        usedBytes: null,
        limitBytes: null,
        note: "Not yet measured. Click Refresh Usage or wait for the daily job.",
      },
    },
    {
      key: "ram",
      title: "RAM Usage",
      icon: Cpu,
      metric: resources?.ram ?? {
        available: false,
        usedBytes: null,
        usedPct: null,
        limitBytes: null,
        note: "Unavailable on Supabase Free Plan (host RAM not exposed).",
      },
    },
    {
      key: "disk",
      title: "Physical Disk Usage",
      icon: HardDrive,
      metric: resources?.physicalDisk ?? {
        available: false,
        usedBytes: null,
        limitBytes: null,
        note: "Unavailable on Supabase Free Plan (host disk volume not exposed).",
      },
    },
    {
      key: "storage",
      title: "File Storage",
      icon: FolderOpen,
      metric: resources?.fileStorage ?? {
        available: false,
        usedBytes: null,
        limitBytes: null,
        note: "Not yet measured. Click Refresh Usage or wait for the daily job.",
      },
    },
  ];

  return (
    <section className="rounded-xl border border-border bg-card p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">
              Supabase Resource Usage
            </h3>
            <span className="rounded-full border border-border bg-card-2 px-2 py-0.5 text-[11px] text-muted-foreground">
              Cached Snapshot
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5 text-primary" />
              Last fetched:{" "}
              {resources?.lastSuccessAt
                ? new Date(resources.lastSuccessAt).toLocaleString()
                : "Not yet measured"}
            </span>
            <span>
              {formatFrequencyLabel(resources?.measurementFrequency ?? "daily")}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/super-admin/usage"
            className="text-xs font-medium text-primary hover:underline px-2 py-1"
          >
            Resource Usage Details →
          </Link>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={() => void handleManualRefresh()}
          >
            <RefreshCw
              className={`mr-2 h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            {refreshing ? "Refreshing..." : "Refresh Usage"}
          </Button>
        </div>
      </div>

      {refreshError && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{refreshError}</span>
        </div>
      )}

      {!refreshError && resources?.lastFailureAt && resources.lastError && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Latest scheduled run failed ({new Date(resources.lastFailureAt).toLocaleString()}): {resources.lastError}. Displaying last successful snapshot.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {items.map((item) => {
          const Icon = item.icon;
          const { metric } = item;

          const hasByteQuota =
            metric.available &&
            metric.usedBytes !== null &&
            metric.limitBytes !== null &&
            metric.limitBytes > 0;

          const pct = hasByteQuota
            ? Math.round((metric.usedBytes! / metric.limitBytes!) * 1000) / 10
            : metric.available &&
                typeof metric.usedPct === "number" &&
                Number.isFinite(metric.usedPct)
              ? Math.round(metric.usedPct * 10) / 10
              : null;

          const remainingBytes = hasByteQuota
            ? Math.max(0, metric.limitBytes! - metric.usedBytes!)
            : null;

          const health = getHealthBadge(pct, metric.available, thresholds);

          return (
            <div
              key={item.key}
              className="rounded-xl border border-border bg-card-2 p-4 flex flex-col justify-between space-y-3"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <Icon className="h-3.5 w-3.5 text-primary" />
                    {item.title}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${health.badgeClass}`}
                  >
                    {health.label}
                  </span>
                </div>

                {metric.available ? (
                  <div>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono text-xl font-bold text-foreground">
                        {metric.usedBytes !== null
                          ? formatBytes(metric.usedBytes)
                          : pct !== null
                            ? `${pct}%`
                            : "Unavailable"}
                      </span>
                      {pct !== null && (
                        <span className="font-mono text-xs font-semibold text-foreground">
                          {pct.toFixed(1)}%
                        </span>
                      )}
                    </div>

                    {pct !== null && (
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-border">
                        <div
                          className={`h-full transition-all ${health.barClass}`}
                          style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="font-mono text-lg font-semibold text-muted-foreground">
                    Unavailable
                  </div>
                )}
              </div>

              <div className="space-y-1 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
                {metric.available ? (
                  <>
                    <div className="flex justify-between gap-2">
                      <span>Total capacity</span>
                      <span className="font-mono text-foreground">
                        {metric.limitBytes !== null
                          ? formatBytes(metric.limitBytes)
                          : "Not configured"}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span>Remaining</span>
                      <span className="font-mono text-foreground">
                        {remainingBytes !== null
                          ? formatBytes(remainingBytes)
                          : "—"}
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="leading-relaxed">{metric.note}</p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <ReauthDialog
        open={reauthOpen}
        onOpenChange={setReauthOpen}
        onSuccess={() => {
          void handleManualRefresh();
        }}
      />
    </section>
  );
}
