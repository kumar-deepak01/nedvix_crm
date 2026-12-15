"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertCircle,
  Building2,
  Crown,
  Database,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/platform/resource-monitoring";

interface OverviewResponse {
  metrics: {
    totalOrganizations: number;
    activeOrganizations: number;
    suspendedOrganizations: number;
    expiredOrganizations: number;
    archivedOrganizations: number;
    expiringWithin7Days: number;
    expiringWithin30Days: number;
    totalUsers: number;
    totalOwners: number;
    totalAdmins: number;
    activeAdmins: number;
    activeOwners: number;
  };
  resourceSummary?: {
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
  };
  recentOrganizations: Array<{
    id: string;
    name: string;
    ownerName: string | null;
    ownerEmail: string | null;
    createdAt: string;
  }>;
  recentActivity: Array<{
    id: string;
    action: string;
    actorEmail: string | null;
    actorName: string | null;
    targetEmail: string | null;
    requestId: string | null;
    createdAt: string;
  }>;
}

export default function SuperAdminOverviewPage() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/super-admin/overview", { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error || "Failed to load Control Center overview.");
        setLoading(false);
        return;
      }
      setData(body as OverviewResponse);
    } catch {
      setError("Network error while loading Control Center overview.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-28 animate-pulse rounded-xl border border-border bg-card"
            />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="h-72 animate-pulse rounded-xl border border-border bg-card" />
          <div className="h-72 animate-pulse rounded-xl border border-border bg-card" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-destructive/30 bg-card p-6">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 text-destructive" />
          <div className="flex-1">
            <h2 className="text-base font-semibold text-foreground">
              Unable to load overview
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {error ?? "Unknown error"}
            </p>
            <Button onClick={load} variant="outline" size="sm" className="mt-4">
              <RefreshCw className="mr-2 h-4 w-4" />
              Retry
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const cards = [
    {
      label: "Total Organizations",
      value: data.metrics.totalOrganizations,
      sub: "Existing CRM accounts",
      icon: Building2,
    },
    {
      label: "Total Organization Users",
      value: data.metrics.totalUsers,
      sub: "Profiles across all organizations",
      icon: Users,
    },
    {
      label: "Organization Owners",
      value: data.metrics.totalOwners,
      sub: "Primary account owners",
      icon: Crown,
    },
    {
      label: "Platform Administrators",
      value: `${data.metrics.activeAdmins} active`,
      sub: `${data.metrics.activeOwners} active owner(s) · ${data.metrics.totalAdmins} total`,
      icon: ShieldCheck,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">
            Platform Overview
          </h2>
          <p className="text-sm text-muted-foreground">
            Live database metrics for NEDVIXCRM organizations and platform administrators.
          </p>
        </div>
        <Button onClick={load} variant="outline" size="sm">
          <RefreshCw className="mr-2 h-4 w-4" />
          Refresh
        </Button>
      </div>

      {/* Live DB KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="rounded-xl border border-border bg-card p-5"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">
                  {card.label}
                </span>
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-soft text-primary">
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              <div className="mt-3 text-2xl font-bold text-foreground">
                {card.value}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{card.sub}</p>
            </div>
          );
        })}
      </div>

      {/* Lifecycle & Expiry Overview Cards (clickable filters) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {[
          { label: "Active Orgs", value: data.metrics.activeOrganizations, filter: "active" },
          { label: "Suspended", value: data.metrics.suspendedOrganizations, filter: "suspended" },
          { label: "Expired", value: data.metrics.expiredOrganizations, filter: "expired" },
          { label: "Archived", value: data.metrics.archivedOrganizations, filter: "archived" },
          { label: "Expiring ≤ 7d", value: data.metrics.expiringWithin7Days, filter: "expiring_soon" },
          { label: "Expiring ≤ 30d", value: data.metrics.expiringWithin30Days, filter: "expiring_soon" },
        ].map((item) => (
          <Link
            key={item.label}
            href={`/super-admin/organizations?statusFilter=${item.filter}`}
            className="rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/40 hover:bg-card-2"
          >
            <div className="text-xs font-medium text-muted-foreground">
              {item.label}
            </div>
            <div className="mt-1.5 text-xl font-bold text-foreground">
              {item.value}
            </div>
          </Link>
        ))}
      </div>

      {/* Unavailable Metrics Notice (No Fabricated Data) */}
      <div className="rounded-xl border border-border bg-card-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Metrics Planned in Phase SA5
          </p>
        </div>
        <div className="mt-2 grid grid-cols-1 gap-2 text-xs text-muted-foreground sm:grid-cols-2">
          <div>• Organization DB Storage &amp; Attributed Media — Planned in SA5</div>
          <div>• Project-level Supabase &amp; Vercel Infrastructure — Planned in SA5</div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Recently Created Organizations */}
        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-foreground">
              Recently Created Organizations
            </h3>
            <span className="text-xs text-muted-foreground">
              Latest {data.recentOrganizations.length}
            </span>
          </div>

          {data.recentOrganizations.length === 0 ? (
            <p className="mt-6 text-center text-sm text-muted-foreground">
              No organizations found in the database.
            </p>
          ) : (
            <div className="mt-4 divide-y divide-border">
              {data.recentOrganizations.map((org) => (
                <div
                  key={org.id}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">
                      {org.name}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      Owner: {org.ownerName || org.ownerEmail || "Unknown"}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {new Date(org.createdAt).toLocaleDateString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Recent Platform Administrative Activity */}
        <section className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Activity className="h-4 w-4 text-primary" />
              Recent Platform Activity
            </h3>
            <Link
              href="/super-admin/audit-logs"
              className="text-xs font-medium text-primary hover:underline"
            >
              View all
            </Link>
          </div>

          {data.recentActivity.length === 0 ? (
            <p className="mt-6 text-center text-sm text-muted-foreground">
              No platform administrative events recorded yet.
            </p>
          ) : (
            <div className="mt-4 divide-y divide-border">
              {data.recentActivity.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs font-semibold text-foreground">
                      {item.action}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      By {item.actorEmail || item.actorName || "System"}
                      {item.targetEmail ? ` → ${item.targetEmail}` : ""}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {new Date(item.createdAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Cached Resource Usage Summary */}
      {data.resourceSummary && (
        <section className="rounded-xl border border-border bg-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Database className="h-4 w-4 text-primary" />
                Platform Resource Summary (Cached)
              </h3>
              <p className="text-xs text-muted-foreground">
                Latest measurement: {data.resourceSummary.measuredAt ? new Date(data.resourceSummary.measuredAt).toLocaleString() : "Not yet measured"} ({data.resourceSummary.measurementStatus})
              </p>
            </div>
            <Link
              href="/super-admin/usage"
              className="text-xs font-medium text-primary hover:underline"
            >
              Open Resource Monitor →
            </Link>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-border bg-card-2 p-3">
              <div className="text-xs text-muted-foreground">Est. Tenant DB</div>
              <div className="mt-1 font-mono text-base font-bold text-foreground">
                {formatBytes(data.resourceSummary.totalEstimatedDbBytes)}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card-2 p-3">
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                <HardDrive className="h-3 w-3" /> Attributed Media
              </div>
              <div className="mt-1 font-mono text-base font-bold text-foreground">
                {formatBytes(data.resourceSummary.totalAttributedMediaBytes)}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card-2 p-3">
              <div className="text-xs text-muted-foreground">Tracked Messages</div>
              <div className="mt-1 font-mono text-base font-bold text-foreground">
                {data.resourceSummary.totalTrackedMessages.toLocaleString()}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card-2 p-3">
              <div className="text-xs text-muted-foreground">Total AI Requests</div>
              <div className="mt-1 font-mono text-base font-bold text-foreground">
                {data.resourceSummary.totalAiRequests.toLocaleString()}
              </div>
            </div>
          </div>

          {data.resourceSummary.topOrganizations.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Largest by storage:</span>
              {data.resourceSummary.topOrganizations.map((t) => (
                <span
                  key={t.accountId}
                  className="rounded-full border border-border bg-card-2 px-2.5 py-0.5 font-mono text-[11px] text-foreground"
                >
                  {t.name}: {formatBytes(t.totalTrackedBytes)}
                </span>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
