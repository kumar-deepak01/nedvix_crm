"use client";

import { useMemo } from "react";
import dynamic from "next/dynamic";
import type { Deal, PipelineStage } from "@/types";
import {
  DollarSign,
  TrendingUp,
  Target,
  BarChart3,
  Trophy,
  XCircle,
  Info,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAuth } from "@/hooks/use-auth";
import { formatCurrency } from "@/lib/currency";
import { useTranslations } from "next-intl";
import type { SalesIntelligenceResult } from "@/lib/pipelines/analytics-engine";
import type { ExportReportType } from "@/lib/pipelines/csv-export";

const SalesIntelligenceView = dynamic(
  () =>
    import("./sales-intelligence-view").then((m) => m.SalesIntelligenceView),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted-foreground">
        Loading charts...
      </div>
    ),
  },
);

export interface PipelineAnalyticsData {
  totalValue: number;
  avgValue: number;
  weightedValue: number;
  wonCount: number;
  wonValue: number;
  lostCount: number;
  lostValue: number;
  conversionRate: number;
  leadsByDay: Array<{ date: string; count: number }>;
  aging: { under1d: number; days1to3: number; days3to7: number; over7d: number };
  sources: Array<{ source: string; count: number; won: number; value: number }>;
  temperatureDistribution: {
    hot: number;
    warm: number;
    cold: number;
    unclassified: number;
  };
  stageDistribution: Array<{
    stageId: string;
    name: string;
    color: string;
    count: number;
    value: number;
  }>;
}

interface PipelineAnalyticsProps {
  stages: PipelineStage[];
  deals: Deal[];
  analytics?: PipelineAnalyticsData | null;
  intelligence?: SalesIntelligenceResult | null;
  intelligenceLoading?: boolean;
  compareEnabled?: boolean;
  onToggleCompare?: (next: boolean) => void;
  onExportCsv?: (report: ExportReportType) => void;
  onOpenDealInsights?: (dealId: string) => void;
  showDetailed?: boolean;
}

/**
 * Weighted pipeline value: value × per-stage probability.
 * First stage ≈ 10%, stages interpolate up to 90% before the final stage,
 * final stage (Won) = 100%. Lost deals excluded.
 */
function computeStageProbability(
  stage: PipelineStage,
  sortedStages: PipelineStage[],
): number {
  const n = sortedStages.length;
  if (n <= 1) return 1;
  const index = sortedStages.findIndex((s) => s.id === stage.id);
  if (index < 0) return 0;
  if (index === n - 1) return 1;
  const slots = n - 1;
  if (slots <= 1) return 0.1;
  const t = index / (slots - 1);
  return 0.1 + t * (0.9 - 0.1);
}

export function PipelineAnalytics({
  stages,
  deals,
  analytics,
  intelligence,
  intelligenceLoading,
  compareEnabled = false,
  onToggleCompare,
  onExportCsv,
  onOpenDealInsights,
  showDetailed = false,
}: PipelineAnalyticsProps) {
  const t = useTranslations("Pipelines.analytics");
  const { defaultCurrency } = useAuth();
  const sortedStages = useMemo(
    () => [...stages].sort((a, b) => a.position - b.position),
    [stages],
  );

  const stats = useMemo(() => {
    const active = deals.filter((d) => d.status !== "lost");
    const openDeals = active.filter((d) => d.status !== "won");

    const totalCount = active.length;
    const totalValue = active.reduce((sum, d) => sum + Number(d.value || 0), 0);
    const avgValue = totalCount > 0 ? totalValue / totalCount : 0;

    const stageById = new Map(sortedStages.map((s) => [s.id, s]));
    const weightedValue = openDeals.reduce((sum, d) => {
      const stage = stageById.get(d.stage_id);
      if (!stage) return sum;
      const prob = computeStageProbability(stage, sortedStages);
      return sum + Number(d.value || 0) * prob;
    }, 0);

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const thisMonth = (d: Deal) => {
      const ts = d.updated_at ?? d.created_at;
      return ts ? new Date(ts) >= monthStart : false;
    };
    const wonThisMonth = deals.filter(
      (d) => d.status === "won" && thisMonth(d),
    ).length;
    const lostThisMonth = deals.filter(
      (d) => d.status === "lost" && thisMonth(d),
    ).length;

    return {
      totalCount,
      totalValue,
      avgValue,
      weightedValue,
      wonThisMonth,
      lostThisMonth,
    };
  }, [deals, sortedStages]);

  return (
    <TooltipProvider>
      <div className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-card/60 p-4 sm:grid-cols-3 xl:grid-cols-6">
        <Metric
          icon={<BarChart3 className="h-4 w-4 text-muted-foreground" />}
          label={t("totalDeals")}
          value={String(stats.totalCount)}
          tooltip={t("totalDealsTooltip")}
          t={t}
        />
        <Metric
          icon={<DollarSign className="h-4 w-4 text-primary" />}
          label={t("pipelineValue")}
          value={formatCurrency(stats.totalValue, defaultCurrency)}
          tooltip={t("pipelineValueTooltip")}
          t={t}
        />
        <Metric
          icon={<Target className="h-4 w-4 text-blue-400" />}
          label={t("avgDealSize")}
          value={formatCurrency(stats.avgValue, defaultCurrency)}
          tooltip={t("avgDealSizeTooltip")}
          t={t}
        />
        <Metric
          icon={<TrendingUp className="h-4 w-4 text-purple-400" />}
          label={t("weightedValue")}
          value={formatCurrency(stats.weightedValue, defaultCurrency)}
          tooltip={t("weightedValueTooltip")}
          t={t}
        />
        <Metric
          icon={<Trophy className="h-4 w-4 text-primary" />}
          label={t("wonThisMonth")}
          value={String(stats.wonThisMonth)}
          tooltip={t("wonThisMonthTooltip")}
          t={t}
        />
        <Metric
          icon={<XCircle className="h-4 w-4 text-red-400" />}
          label={t("lostThisMonth")}
          value={String(stats.lostThisMonth)}
          tooltip={t("lostThisMonthTooltip")}
          t={t}
        />
      </div>

      {showDetailed && (intelligence || intelligenceLoading) ? (
        <SalesIntelligenceView
          intelligence={intelligence ?? null}
          loading={intelligenceLoading}
          compareEnabled={compareEnabled}
          onToggleCompare={(next) => onToggleCompare?.(next)}
          onExportCsv={(report) => onExportCsv?.(report)}
          onOpenDealInsights={onOpenDealInsights}
        />
      ) : (
        showDetailed && analytics && (
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Temperature Distribution */}
          <div className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-sm font-semibold text-foreground">
              Lead Temperature Distribution
            </h3>
            <div className="mt-3 space-y-2.5 text-xs">
              {(
                [
                  { label: "Hot", count: analytics.temperatureDistribution.hot, bar: "bg-red-500" },
                  { label: "Warm", count: analytics.temperatureDistribution.warm, bar: "bg-amber-500" },
                  { label: "Cold", count: analytics.temperatureDistribution.cold, bar: "bg-blue-500" },
                  { label: "Unclassified", count: analytics.temperatureDistribution.unclassified, bar: "bg-muted-foreground" },
                ] as const
              ).map((row) => {
                const total = Math.max(
                  1,
                  analytics.temperatureDistribution.hot +
                    analytics.temperatureDistribution.warm +
                    analytics.temperatureDistribution.cold +
                    analytics.temperatureDistribution.unclassified,
                );
                const pct = Math.round((row.count / total) * 100);
                return (
                  <div key={row.label} className="space-y-1">
                    <div className="flex justify-between">
                      <span className="font-medium text-foreground">{row.label}</span>
                      <span className="text-muted-foreground tabular-nums">
                        {row.count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                      <div className={`h-full ${row.bar}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Stage Distribution */}
          <div className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-sm font-semibold text-foreground">
              Stage-Wise Lead Distribution
            </h3>
            <div className="mt-3 space-y-2.5 text-xs">
              {analytics.stageDistribution.length === 0 ? (
                <p className="text-muted-foreground">No stages configured.</p>
              ) : (
                analytics.stageDistribution.map((st) => {
                  const total = Math.max(
                    1,
                    analytics.stageDistribution.reduce((s, x) => s + x.count, 0),
                  );
                  const pct = Math.round((st.count / total) * 100);
                  return (
                    <div key={st.stageId} className="space-y-1">
                      <div className="flex justify-between">
                        <span className="font-medium text-foreground">{st.name}</span>
                        <span className="text-muted-foreground tabular-nums">
                          {st.count} · {formatCurrency(st.value, defaultCurrency)}
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                        <div
                          className="h-full"
                          style={{ width: `${pct}%`, backgroundColor: st.color }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Lead Aging & Conversion */}
          <div className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-sm font-semibold text-foreground">
              Open Lead Aging & Conversion
            </h3>
            <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg bg-muted/40 p-2.5">
                <p className="text-muted-foreground">Under 24h</p>
                <p className="mt-0.5 text-base font-semibold text-foreground tabular-nums">
                  {analytics.aging.under1d}
                </p>
              </div>
              <div className="rounded-lg bg-muted/40 p-2.5">
                <p className="text-muted-foreground">1–3 Days</p>
                <p className="mt-0.5 text-base font-semibold text-foreground tabular-nums">
                  {analytics.aging.days1to3}
                </p>
              </div>
              <div className="rounded-lg bg-muted/40 p-2.5">
                <p className="text-muted-foreground">3–7 Days</p>
                <p className="mt-0.5 text-base font-semibold text-amber-500 tabular-nums">
                  {analytics.aging.days3to7}
                </p>
              </div>
              <div className="rounded-lg bg-muted/40 p-2.5">
                <p className="text-muted-foreground">7+ Days</p>
                <p className="mt-0.5 text-base font-semibold text-red-500 tabular-nums">
                  {analytics.aging.over7d}
                </p>
              </div>
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-xs">
              <span className="text-muted-foreground">Closed Win Rate</span>
              <span className="font-semibold text-foreground tabular-nums">
                {analytics.conversionRate.toFixed(1)}% ({analytics.wonCount} won /{" "}
                {analytics.lostCount} lost)
              </span>
            </div>
          </div>

          {/* Source & Date-Wise Generation */}
          <div className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-sm font-semibold text-foreground">
              Lead Sources & Daily Volume
            </h3>
            <div className="mt-3 space-y-2 text-xs">
              {analytics.sources.length === 0 ? (
                <p className="text-muted-foreground">No leads in the selected period.</p>
              ) : (
                analytics.sources.map((src) => (
                  <div
                    key={src.source}
                    className="flex items-center justify-between rounded-lg bg-muted/30 px-2.5 py-1.5"
                  >
                    <span className="font-medium capitalize text-foreground">
                      {src.source}
                    </span>
                    <span className="text-muted-foreground tabular-nums">
                      {src.count} leads · {src.won} won ·{" "}
                      {formatCurrency(src.value, defaultCurrency)}
                    </span>
                  </div>
                ))
              )}
              {analytics.leadsByDay.length > 0 && (
                <div className="mt-3 border-t border-border pt-2.5">
                  <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                    Date-wise Lead Generation (Latest)
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {analytics.leadsByDay.slice(-7).map((d) => (
                      <span
                        key={d.date}
                        className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[11px] tabular-nums text-foreground"
                      >
                        {d.date}: <strong>{d.count}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        )
      )}
    </TooltipProvider>
  );
}

function Metric({
  icon,
  label,
  value,
  tooltip,
  t,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tooltip: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any;
}) {
  return (
    <div className="rounded-lg bg-muted/50 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {icon}
        <span>{label}</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={t("howCalculated", { label })}
                className="ml-auto text-muted-foreground hover:text-foreground focus:outline-none"
              />
            }
          >
            <Info className="h-3 w-3" />
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs text-left">
            {tooltip}
          </TooltipContent>
        </Tooltip>
      </div>
      <p className="mt-1 text-base font-semibold text-foreground">{value}</p>
    </div>
  );
}
