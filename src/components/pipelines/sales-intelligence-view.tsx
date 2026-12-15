"use client";

import { useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Download,
  Flame,
  Info,
  Minus,
  Sparkles,
  TrendingUp,
  Users,
} from "lucide-react";
import type {
  PeriodDelta,
  SalesIntelligenceResult,
} from "@/lib/pipelines/analytics-engine";
import type { ExportReportType } from "@/lib/pipelines/csv-export";
import { formatCurrency } from "@/lib/currency";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface SalesIntelligenceViewProps {
  intelligence: SalesIntelligenceResult | null;
  loading?: boolean;
  compareEnabled: boolean;
  onToggleCompare: (next: boolean) => void;
  onExportCsv: (report: ExportReportType) => void;
  onOpenDealInsights?: (dealId: string) => void;
}

const TEMP_COLORS = {
  hot: "#ef4444",
  warm: "#f59e0b",
  cold: "#3b82f6",
  unclassified: "#64748b",
} as const;

function DeltaBadge({ delta }: { delta?: PeriodDelta | null }) {
  if (!delta) return null;
  const Icon =
    delta.direction === "up"
      ? ArrowUpRight
      : delta.direction === "down"
        ? ArrowDownRight
        : Minus;
  const tone =
    delta.direction === "up"
      ? "text-emerald-600 dark:text-emerald-400"
      : delta.direction === "down"
        ? "text-red-500"
        : "text-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-0.5 text-[11px] font-medium ${tone}`}>
      <Icon className="size-3" />
      {delta.absolute >= 0 ? "+" : ""}
      {delta.absolute}
      {delta.percent !== null ? ` (${delta.percent >= 0 ? "+" : ""}${delta.percent}%)` : ""}
    </span>
  );
}

function formatDurationHours(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return "—";
  if (hours < 24) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

export function SalesIntelligenceView({
  intelligence,
  loading,
  compareEnabled,
  onToggleCompare,
  onExportCsv,
  onOpenDealInsights,
}: SalesIntelligenceViewProps) {
  const { defaultCurrency } = useAuth();
  const [trendGranularity, setTrendGranularity] = useState<"daily" | "weekly" | "monthly">("daily");

  if (loading && !intelligence) {
    return (
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-24 animate-pulse rounded-xl border border-border bg-card/50" />
        ))}
      </div>
    );
  }

  if (!intelligence) {
    return (
      <div className="mt-4 rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
        No analytics data available for the selected pipeline and filters.
      </div>
    );
  }

  const { kpis, comparisons, trends, distributions, funnel, agentPerformance, sourcePerformance, opportunities } =
    intelligence;

  const activeTrendData =
    trendGranularity === "daily"
      ? trends.daily
      : trendGranularity === "weekly"
        ? trends.weekly
        : trends.monthly;

  const tempChartData = [
    { name: "Hot", value: distributions.temperature.hot, color: TEMP_COLORS.hot },
    { name: "Warm", value: distributions.temperature.warm, color: TEMP_COLORS.warm },
    { name: "Cold", value: distributions.temperature.cold, color: TEMP_COLORS.cold },
    { name: "Unclassified", value: distributions.temperature.unclassified, color: TEMP_COLORS.unclassified },
  ].filter((x) => x.value > 0);

  const agingChartData = [
    { bucket: "< 1d", count: distributions.aging.under1d },
    { bucket: "1–3d", count: distributions.aging.days1to3 },
    { bucket: "3–7d", count: distributions.aging.days3to7 },
    { bucket: "7d+", count: distributions.aging.over7d },
  ];

  const wonLostData = [
    { name: "Won", value: distributions.wonVsLost.won, color: "#22c55e" },
    { name: "Lost", value: distributions.wonVsLost.lost, color: "#ef4444" },
    { name: "Open", value: distributions.wonVsLost.open, color: "#6366f1" },
  ].filter((x) => x.value > 0);

  return (
    <div className="mt-4 space-y-5">
      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/70 p-3">
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Sales Intelligence</span>
          <span>
            Contacts: <strong className="text-foreground">{kpis.uniqueContacts}</strong> · Deals:{" "}
            <strong className="text-foreground">{kpis.totalLeads}</strong>
          </span>
          <span className="hidden sm:inline">
            Conversion basis: Won / (Won + Lost) = {kpis.conversionRate}% (Overall win:{" "}
            {kpis.overallWinRate}%)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
            <Switch checked={compareEnabled} onCheckedChange={onToggleCompare} />
            <Label className="text-xs cursor-pointer">Compare previous period</Label>
          </label>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                  <Download className="size-3.5" />
                  Export CSV
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onExportCsv("leads")}>
                Lead List (Filtered)
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onExportCsv("temperature")}>
                Temperature Report
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onExportCsv("agents")}>
                Agent Performance
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onExportCsv("followups")}>
                Follow-up Report
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onExportCsv("conversion")}>
                Conversion Funnel Report
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onExportCsv("sources")}>
                Lead Source Report
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Extended KPI Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <KpiCard
          label="New Leads"
          value={String(kpis.newLeads)}
          sub={`${kpis.uniqueContacts} unique contacts`}
          delta={comparisons?.newLeads}
          icon={<Users className="size-4 text-primary" />}
        />
        <KpiCard
          label="Hot / Warm / Cold"
          value={`${kpis.hotLeads} / ${kpis.warmLeads} / ${kpis.coldLeads}`}
          sub={`${kpis.unclassifiedLeads} unclassified`}
          icon={<Flame className="size-4 text-red-500" />}
        />
        <KpiCard
          label="Conversion Rate"
          value={`${kpis.conversionRate}%`}
          sub={`${kpis.wonDeals} won · ${kpis.lostDeals} lost · ${kpis.openDeals} open`}
          delta={comparisons?.conversionRate}
          icon={<TrendingUp className="size-4 text-emerald-500" />}
        />
        <KpiCard
          label="Pipeline Value"
          value={formatCurrency(kpis.pipelineValue, defaultCurrency)}
          sub={`Weighted: ${formatCurrency(kpis.weightedPipelineValue, defaultCurrency)}`}
          delta={comparisons?.pipelineValue}
          icon={<Sparkles className="size-4 text-primary" />}
        />
        <KpiCard
          label="Response & Close Time"
          value={
            kpis.avgFirstResponseMinutes !== null
              ? `${kpis.avgFirstResponseMinutes}m resp`
              : "— resp"
          }
          sub={`Avg close: ${formatDurationHours(kpis.avgConversionDurationHours)}`}
          icon={<Clock className="size-4 text-blue-500" />}
        />
        <KpiCard
          label="Follow-ups & Health"
          value={`${kpis.completedFollowups} done`}
          sub={`${kpis.followupsDue} due · ${kpis.overdueFollowups} overdue · ${kpis.reengagedLeads} re-engaged · ${kpis.inactiveLeads} inactive`}
          delta={comparisons?.completedFollowups}
          icon={<CheckCircle2 className="size-4 text-emerald-500" />}
        />
      </div>

      {/* Charts Row 1: Lead Trends + Historical Classification Trends */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-semibold text-foreground">Lead Generation Trends</h3>
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-[11px]">
              {(["daily", "weekly", "monthly"] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setTrendGranularity(g)}
                  className={`rounded-md px-2 py-0.5 capitalize cursor-pointer ${
                    trendGranularity === g
                      ? "bg-card text-foreground shadow-sm font-medium"
                      : "text-muted-foreground"
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>
          {activeTrendData.length === 0 ? (
            <EmptyChart message="No leads created in the selected period." />
          ) : (
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={activeTrendData}>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} />
                  <XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <RechartsTooltip />
                  <Area type="monotone" dataKey="created" name="Leads Created" stroke="#ff6a13" fill="#ff6a13" fillOpacity={0.2} />
                  <Area type="monotone" dataKey="won" name="Won" stroke="#22c55e" fill="#22c55e" fillOpacity={0.15} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-semibold text-foreground">
              Historical Classification Events
            </h3>
            <span className="text-[11px] text-muted-foreground">
              From verified classification history
            </span>
          </div>
          {trends.historicalTemperature.length === 0 ? (
            <EmptyChart message="No historical classification changes recorded in this period." />
          ) : (
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trends.historicalTemperature}>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} />
                  <XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <RechartsTooltip />
                  <Bar dataKey="hot" stackId="a" name="Hot" fill={TEMP_COLORS.hot} />
                  <Bar dataKey="warm" stackId="a" name="Warm" fill={TEMP_COLORS.warm} />
                  <Bar dataKey="cold" stackId="a" name="Cold" fill={TEMP_COLORS.cold} />
                  <Bar dataKey="unclassified" stackId="a" name="Unclassified" fill={TEMP_COLORS.unclassified} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Dynamic Conversion Funnel */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              Dynamic Pipeline Conversion Funnel
            </h3>
            <p className="text-xs text-muted-foreground">
              Stage progression computed from verified stage transitions and current pipeline stages.
            </p>
          </div>
          {funnel.hasIncompleteHistory && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] text-amber-600 dark:text-amber-400">
              <Info className="size-3.5" />
              Partial stage history: some older deals lack historical transition logs
            </span>
          )}
        </div>

        {funnel.stages.length === 0 ? (
          <EmptyChart message="No pipeline stages configured." />
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {funnel.stages.map((st) => (
              <div
                key={st.stageId}
                className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <span className="size-2.5 rounded-full" style={{ backgroundColor: st.color }} />
                    {st.name}
                  </span>
                  <span className="text-xs font-bold tabular-nums">{st.enteredCount} entered</span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>Progressed: {st.progressedCount} ({st.conversionRate}%)</span>
                  <span>Drop-off: {st.dropOffCount}</span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>Current in stage: {st.currentCount}</span>
                  <span>Avg time: {formatDurationHours(st.avgDurationHours)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Charts Row 2: Temperature Pie, Won/Lost Pie, Lead Aging, Follow-up Trends */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-sm font-semibold text-foreground mb-2">Temperature Split</h3>
          {tempChartData.length === 0 ? (
            <EmptyChart message="No leads in period." compact />
          ) : (
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={tempChartData} dataKey="value" nameKey="name" innerRadius={35} outerRadius={60}>
                    {tempChartData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <RechartsTooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-sm font-semibold text-foreground mb-2">Won vs Lost vs Open</h3>
          {wonLostData.length === 0 ? (
            <EmptyChart message="No deals in period." compact />
          ) : (
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={wonLostData} dataKey="value" nameKey="name" innerRadius={35} outerRadius={60}>
                    {wonLostData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <RechartsTooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-sm font-semibold text-foreground mb-2">Open Lead Aging</h3>
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={agingChartData}>
                <XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <RechartsTooltip />
                <Bar dataKey="count" name="Open Leads" fill="#f59e0b" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-sm font-semibold text-foreground mb-2">Follow-up Completion</h3>
          {trends.followupCompletion.length === 0 ? (
            <EmptyChart message="No follow-ups due in period." compact />
          ) : (
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trends.followupCompletion}>
                  <XAxis dataKey="bucket" tick={{ fontSize: 10 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <RechartsTooltip />
                  <Bar dataKey="completed" stackId="f" name="Completed" fill="#22c55e" />
                  <Bar dataKey="pending" stackId="f" name="Pending" fill="#64748b" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Stage Distribution & Average Stage Duration */}
      <div className="rounded-xl border border-border bg-card p-4">
        <h3 className="text-sm font-semibold text-foreground mb-3">
          Stage Distribution & Average Stage Duration
        </h3>
        {distributions.stageDistribution.length === 0 ? (
          <EmptyChart message="No stages available." compact />
        ) : (
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={distributions.stageDistribution}>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <RechartsTooltip />
                <Bar dataKey="count" name="Leads" radius={[4, 4, 0, 0]}>
                  {distributions.stageDistribution.map((s) => (
                    <Cell key={s.stageId} fill={s.color || "#6366f1"} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Sales Opportunities & Attention Required */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-foreground">
            Sales Opportunities & Attention Required ({opportunities.length})
          </h3>
          <span className="text-xs text-muted-foreground">
            Deterministic alerts based on CRM state
          </span>
        </div>
        {opportunities.length === 0 ? (
          <p className="text-xs text-muted-foreground py-4 text-center">
            No urgent sales opportunities or attention items right now.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {opportunities.slice(0, 12).map((item, idx) => (
              <button
                key={`${item.category}-${item.dealId}-${idx}`}
                type="button"
                onClick={() => onOpenDealInsights?.(item.dealId)}
                className="flex items-start justify-between gap-2 rounded-lg border border-border bg-muted/30 p-3 text-left hover:bg-muted/60 transition-colors cursor-pointer"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-semibold text-foreground truncate">{item.title}</p>
                  <p className="text-[11px] text-muted-foreground truncate">{item.contactLabel}</p>
                  <p className="text-[11px] text-amber-600 dark:text-amber-400">{item.meta}</p>
                </div>
                {item.value > 0 && (
                  <span className="shrink-0 text-[11px] font-medium text-foreground">
                    {formatCurrency(item.value, defaultCurrency)}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Agent Performance & Lead Source Tables */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-4 overflow-x-auto">
          <h3 className="text-sm font-semibold text-foreground mb-3">
            Agent Performance Analytics
          </h3>
          {agentPerformance.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4 text-center">No agent data in period.</p>
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Agent</th>
                  <th className="py-2 pr-2 font-medium">Leads</th>
                  <th className="py-2 pr-2 font-medium">H/W/C</th>
                  <th className="py-2 pr-2 font-medium">Won/Lost</th>
                  <th className="py-2 pr-2 font-medium">Conv %</th>
                  <th className="py-2 pr-2 font-medium">FU Done/Overdue</th>
                  <th className="py-2 font-medium">1st Resp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {agentPerformance.map((a) => (
                  <tr key={a.userId ?? "unassigned"}>
                    <td className="py-2 pr-3 font-medium text-foreground">{a.name}</td>
                    <td className="py-2 pr-2 tabular-nums">
                      {a.assignedLeads} ({a.openLeads} open)
                    </td>
                    <td className="py-2 pr-2 tabular-nums">
                      {a.hotLeads}/{a.warmLeads}/{a.coldLeads}
                    </td>
                    <td className="py-2 pr-2 tabular-nums">
                      {a.wonDeals}/{a.lostDeals}
                    </td>
                    <td className="py-2 pr-2 tabular-nums">{a.conversionRate}%</td>
                    <td className="py-2 pr-2 tabular-nums">
                      {a.followupsCompleted}/{a.overdueFollowups}
                    </td>
                    <td className="py-2 tabular-nums">
                      {a.avgFirstResponseMinutes !== null ? `${a.avgFirstResponseMinutes}m` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="rounded-xl border border-border bg-card p-4 overflow-x-auto">
          <h3 className="text-sm font-semibold text-foreground mb-3">
            Verified Lead Source Attribution
          </h3>
          {sourcePerformance.length === 0 ? (
            <p className="text-xs text-muted-foreground py-4 text-center">No source data in period.</p>
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Source</th>
                  <th className="py-2 pr-2 font-medium">Leads</th>
                  <th className="py-2 pr-2 font-medium">Qualified</th>
                  <th className="py-2 pr-2 font-medium">Hot</th>
                  <th className="py-2 pr-2 font-medium">Won</th>
                  <th className="py-2 pr-2 font-medium">Conv %</th>
                  <th className="py-2 font-medium">Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sourcePerformance.map((s) => (
                  <tr key={s.source}>
                    <td className="py-2 pr-3 font-medium capitalize text-foreground">{s.source}</td>
                    <td className="py-2 pr-2 tabular-nums">{s.leadsCount}</td>
                    <td className="py-2 pr-2 tabular-nums">{s.qualifiedCount}</td>
                    <td className="py-2 pr-2 tabular-nums">{s.hotCount}</td>
                    <td className="py-2 pr-2 tabular-nums">{s.wonCount}</td>
                    <td className="py-2 pr-2 tabular-nums">{s.conversionRate}%</td>
                    <td className="py-2 tabular-nums">
                      {formatCurrency(s.revenue, defaultCurrency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  delta,
  icon,
}: {
  label: string;
  value: string;
  sub: string;
  delta?: PeriodDelta | null;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3.5 space-y-1">
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span>{label}</span>
        {icon}
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-lg font-bold tabular-nums text-foreground">{value}</p>
        <DeltaBadge delta={delta} />
      </div>
      <p className="text-[11px] text-muted-foreground truncate">{sub}</p>
    </div>
  );
}

function EmptyChart({ message, compact }: { message: string; compact?: boolean }) {
  return (
    <div
      className={`flex items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted-foreground ${
        compact ? "h-44" : "h-56"
      }`}
    >
      {message}
    </div>
  );
}
