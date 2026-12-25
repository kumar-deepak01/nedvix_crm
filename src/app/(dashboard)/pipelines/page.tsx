"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import dynamic from "next/dynamic";
import { createClient } from "@/lib/supabase/client";
import type {
  Pipeline,
  PipelineStage,
  Deal,
  LeadIntelligenceSettings,
  LeadTemperature,
  Profile,
} from "@/types";
import { PipelineBoard } from "@/components/pipelines/pipeline-board";
import { PipelineSettings } from "@/components/pipelines/pipeline-settings";
import { DealForm } from "@/components/pipelines/deal-form";
import type { PipelineAnalyticsData } from "@/components/pipelines/pipeline-analytics";

const PipelineAnalytics = dynamic(
  () =>
    import("@/components/pipelines/pipeline-analytics").then(
      (m) => m.PipelineAnalytics,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted-foreground">
        Loading analytics...
      </div>
    ),
  },
);
import { PipelineListView } from "@/components/pipelines/pipeline-list-view";
import { LeadInsightsDrawer } from "@/components/pipelines/lead-insights-drawer";
import { LeadIntelligenceSettingsDialog } from "@/components/pipelines/lead-intelligence-settings-dialog";
import { ClassificationRulesDialog } from "@/components/pipelines/classification-rules-dialog";
import { FollowupsView } from "@/components/pipelines/followups-view";
import { AnalyzeExistingLeadsDialog } from "@/components/pipelines/analyze-existing-leads-dialog";
import { PipelineTemplateGalleryDialog } from "@/components/pipelines/pipeline-template-gallery-dialog";
import type {
  DateBasis,
  DateRangePreset,
  QuickView,
} from "@/lib/pipelines/date-range";
import type { SalesIntelligenceResult } from "@/lib/pipelines/analytics-engine";
import type { ExportReportType } from "@/lib/pipelines/csv-export";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  GitBranch,
  Plus,
  ChevronDown,
  Settings,
  Flame,
  Sun,
  Snowflake,
  HelpCircle,
  Users,
  LayoutGrid,
  List,
  BarChart2,
  Search,
  SlidersHorizontal,
  Calendar,
  AlertCircle,
  Layers,
  Star,
} from "lucide-react";
import { toast } from "sonner";
import { useCan } from "@/hooks/use-can";
import { useAuth } from "@/hooks/use-auth";
import { GatedButton } from "@/components/ui/gated-button";
import { useTranslations } from "next-intl";

// Pipeline creation is admin-class (settings-tier write under
// the new RLS); deal creation is operational and only requires
// agent+. The two CTAs gate on different `useCan` capabilities,
// not on different copy.

// Spec-defined seed — name and color per the product spec. Names are
// message keys under `Pipelines.page.defaultStages` so the seeded
// stages come out in the UI language.
const SPEC_DEFAULT_STAGES = [
  { nameKey: "newLead", color: "#3b82f6", position: 0 }, // blue
  { nameKey: "qualified", color: "#eab308", position: 1 }, // yellow
  { nameKey: "proposalSent", color: "#f97316", position: 2 }, // orange
  { nameKey: "negotiation", color: "#8b5cf6", position: 3 }, // purple
  { nameKey: "won", color: "#22c55e", position: 4 }, // green
] as const;

export default function PipelinesPage() {
  const t = useTranslations("Pipelines.page");
  const tGate = useTranslations("GatedButton");
  const supabase = createClient();
  const canEditSettings = useCan("edit-settings");
  const canCreateDeals = useCan("send-messages");
  const { accountId } = useAuth();

  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [selectedPipelineId, setSelectedPipelineId] = useState<string>("");
  const [stages, setStages] = useState<PipelineStage[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [summary, setSummary] = useState({
    total: 0,
    hot: 0,
    warm: 0,
    cold: 0,
    unclassified: 0,
  });
  const [analytics, setAnalytics] = useState<PipelineAnalyticsData | null>(null);
  const [salesIntelligence, setSalesIntelligence] = useState<SalesIntelligenceResult | null>(null);
  const [intelligenceLoading, setIntelligenceLoading] = useState(false);
  const [compareEnabled, setCompareEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [settingsReadyForAccount, setSettingsReadyForAccount] = useState<string | null>(null);
  const [leadsLoading, setLeadsLoading] = useState(false);
  const [leadsError, setLeadsError] = useState<string | null>(null);

  // Smart Pipeline L1 filters & view
  const [viewMode, setViewMode] = useState<"board" | "list" | "followups" | "analytics">("board");
  const [dateRange, setDateRange] = useState<DateRangePreset>("today");
  const [dateBasis, setDateBasis] = useState<DateBasis>("created_at");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [appliedFrom, setAppliedFrom] = useState("");
  const [appliedTo, setAppliedTo] = useState("");
  const [quickView, setQuickView] = useState<QuickView>("none");
  const [temperatureFilter, setTemperatureFilter] = useState<"all" | LeadTemperature>("all");
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [assignedFilter, setAssignedFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState("created_at");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const pageSize = 50;

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [intelSettings, setIntelSettings] = useState<LeadIntelligenceSettings | null>(null);
  const [intelSettingsOpen, setIntelSettingsOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [analyzeBatchOpen, setAnalyzeBatchOpen] = useState(false);
  const [templateGalleryOpen, setTemplateGalleryOpen] = useState(false);
  const [setDefaultOpen, setSetDefaultOpen] = useState(false);
  const [alsoUpdateRouting, setAlsoUpdateRouting] = useState(false);
  const [savingDefault, setSavingDefault] = useState(false);
  const [insightsDeal, setInsightsDeal] = useState<Deal | null>(null);
  const [insightsOpen, setInsightsOpen] = useState(false);

  // Dialog / sheet state
  const [newPipelineOpen, setNewPipelineOpen] = useState(false);
  const [newPipelineName, setNewPipelineName] = useState("");
  const [creating, setCreating] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Deal form state is lifted here so both the top-bar "Add Deal" and
  // the per-column "+" trigger the same Sheet.
  const [dealFormOpen, setDealFormOpen] = useState(false);
  const [editingDeal, setEditingDeal] = useState<Deal | null>(null);
  const [defaultStageId, setDefaultStageId] = useState<string>("");

  // Guard against double-seeding (React StrictMode double-effect in dev).
  const seedAttempted = useRef(false);
  const userSelectedPipeline = useRef(false);

  const loadPipelines = useCallback(async () => {
    const { data, error } = await supabase
      .from("pipelines")
      .select("*")
      .order("created_at");
    if (error) {
      console.error("Failed to load pipelines:", error.message);
      return [];
    }
    return data ?? [];
  }, [supabase]);

  const loadStages = useCallback(
    async (pipelineId: string) => {
      const { data } = await supabase
        .from("pipeline_stages")
        .select("*")
        .eq("pipeline_id", pipelineId)
        .order("position");
      return data ?? [];
    },
    [supabase],
  );

  const loadDeals = useCallback(
    async (pipelineId: string) => {
      setLeadsLoading(true);
      setLeadsError(null);
      try {
        const tz =
          intelSettings?.timezone ||
          (typeof Intl !== "undefined"
            ? Intl.DateTimeFormat().resolvedOptions().timeZone
            : "UTC") ||
          "UTC";
        const params = new URLSearchParams({
          pipelineId,
          dateRange,
          dateBasis,
          quickView,
          temperature: temperatureFilter,
          stageId: stageFilter,
          assignedTo: assignedFilter,
          source: sourceFilter,
          search: searchQuery.trim(),
          sortBy,
          sortDir,
          page: String(page),
          pageSize: String(pageSize),
          tz,
        });
        if (dateRange === "custom") {
          if (appliedFrom) params.set("from", appliedFrom);
          if (appliedTo) params.set("to", appliedTo);
        }
        const res = await fetch(`/api/pipelines/leads?${params.toString()}`);
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(json?.error || "Failed to load leads");
        }
        setTotalCount(json.totalCount ?? 0);
        setSummary(
          json.summary ?? {
            total: 0,
            hot: 0,
            warm: 0,
            cold: 0,
            unclassified: 0,
          },
        );
        setAnalytics(json.analytics ?? null);
        return (json.deals ?? []) as Deal[];
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to load leads";
        setLeadsError(msg);
        return [];
      } finally {
        setLeadsLoading(false);
      }
    },
    [
      intelSettings?.timezone,
      dateRange,
      dateBasis,
      quickView,
      temperatureFilter,
      stageFilter,
      assignedFilter,
      sourceFilter,
      searchQuery,
      sortBy,
      sortDir,
      page,
      appliedFrom,
      appliedTo,
    ],
  );

  const seedDefaultPipeline = useCallback(async (): Promise<Pipeline | null> => {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user) return null;
    // pipelines.account_id is NOT NULL post-017 with no DB default.
    if (!accountId) return null;

    const { data: pipeline, error } = await supabase
      .from("pipelines")
      .insert({ user_id: user.id, account_id: accountId, name: t("defaultPipelineName") })
      .select()
      .single();

    if (error || !pipeline) {
      console.error("Failed to seed pipeline:", error?.message);
      return null;
    }

    const stagesPayload = SPEC_DEFAULT_STAGES.map((s) => ({
      pipeline_id: pipeline.id,
      name: t(`defaultStages.${s.nameKey}`),
      color: s.color,
      position: s.position,
    }));
    await supabase.from("pipeline_stages").insert(stagesPayload);

    return pipeline as Pipeline;
  }, [supabase, accountId, t]);

  // Load organization Lead Intelligence settings & team profiles
  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    userSelectedPipeline.current = false;
    seedAttempted.current = false;
    setIntelSettings(null);
    setProfiles([]);
    setSelectedPipelineId("");
    setStages([]);
    setDeals([]);
    fetch("/api/pipelines/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.settings) {
          const s = data.settings as LeadIntelligenceSettings;
          setIntelSettings(s);
          if (s.default_date_range) setDateRange(s.default_date_range as DateRangePreset);
          if (s.default_date_basis) setDateBasis(s.default_date_basis);
          if (s.default_view) setViewMode(s.default_view);
          if (s.default_pipeline_id && !userSelectedPipeline.current) {
            setSelectedPipelineId((prev) =>
              pipelines.length === 0 || pipelines.some((p) => p.id === s.default_pipeline_id)
                ? (s.default_pipeline_id as string)
                : prev,
            );
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSettingsReadyForAccount(accountId);
      });

    supabase
      .from("profiles")
      .select("user_id, full_name, email, account_role")
      .eq("account_id", accountId)
      .order("full_name")
      .then(({ data }) => {
        if (!cancelled && data) setProfiles(data as Profile[]);
      });

    return () => {
      cancelled = true;
    };
  }, [accountId, supabase]);

  // Initial load + seed-if-empty
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      let list = await loadPipelines();

      if (list.length === 0 && accountId && !seedAttempted.current) {
        seedAttempted.current = true;
        const seeded = await seedDefaultPipeline();
        if (seeded) list = await loadPipelines();
      }

      if (cancelled) return;
      setPipelines(list);
      if (list.length > 0) {
        const preferredId =
          intelSettings?.default_pipeline_id &&
          list.some((p) => p.id === intelSettings.default_pipeline_id)
            ? intelSettings.default_pipeline_id
            : list[0].id;
        setSelectedPipelineId((prev) =>
          prev && list.some((p) => p.id === prev) ? prev : preferredId,
        );
      } else {
        setSelectedPipelineId("");
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadPipelines, seedDefaultPipeline, accountId]);

  const settingsReady = Boolean(accountId && settingsReadyForAccount === accountId);

  // Load stages + deals whenever selected pipeline changes (after org
  // intelligence settings have settled so /api/pipelines/leads does not
  // fire twice on mount with temporary defaults).
  useEffect(() => {
    if (!selectedPipelineId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStages([]);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDeals([]);
      return;
    }
    if (!settingsReady) return;
    let cancelled = false;
    (async () => {
      const [s, d] = await Promise.all([
        loadStages(selectedPipelineId),
        loadDeals(selectedPipelineId),
      ]);
      if (cancelled) return;
      setStages(s);
      setDeals(d);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedPipelineId, settingsReady, loadStages, loadDeals]);

  // Load L4 Sales Intelligence only when Analytics view is active
  useEffect(() => {
    if (viewMode !== "analytics" || !selectedPipelineId) return;
    let cancelled = false;
    setIntelligenceLoading(true);
    const tz =
      intelSettings?.timezone ||
      (typeof Intl !== "undefined"
        ? Intl.DateTimeFormat().resolvedOptions().timeZone
        : "UTC");
    const qs = new URLSearchParams({
      pipelineId: selectedPipelineId,
      dateRange,
      tz,
      compare: String(compareEnabled),
      assignedTo: assignedFilter,
      source: sourceFilter,
      stageId: stageFilter,
    });
    if (dateRange === "custom" && appliedFrom) qs.set("from", appliedFrom);
    if (dateRange === "custom" && appliedTo) qs.set("to", appliedTo);

    fetch(`/api/pipelines/analytics?${qs.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.intelligence) {
          setSalesIntelligence(data.intelligence);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIntelligenceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    viewMode,
    selectedPipelineId,
    dateRange,
    appliedFrom,
    appliedTo,
    compareEnabled,
    assignedFilter,
    sourceFilter,
    stageFilter,
    intelSettings?.timezone,
  ]);

  const handleOpenDealInsights = useCallback(
    async (dealId: string) => {
      const found = deals.find((d) => d.id === dealId);
      if (found) {
        setInsightsDeal(found);
        setInsightsOpen(true);
        return;
      }
      const res = await fetch(`/api/pipelines/leads/${encodeURIComponent(dealId)}`);
      if (res.ok) {
        const json = await res.json();
        if (json?.deal) {
          setInsightsDeal(json.deal);
          setInsightsOpen(true);
          return;
        }
      }
      toast.error("Could not load lead details");
    },
    [deals],
  );

  const handleExportCsv = useCallback(
    (report: ExportReportType) => {
      if (!selectedPipelineId) return;
      const tz =
        intelSettings?.timezone ||
        (typeof Intl !== "undefined"
          ? Intl.DateTimeFormat().resolvedOptions().timeZone
          : "UTC");
      const qs = new URLSearchParams({
        pipelineId: selectedPipelineId,
        report,
        dateRange,
        tz,
        assignedTo: assignedFilter,
        source: sourceFilter,
        stageId: stageFilter,
      });
      if (dateRange === "custom" && appliedFrom) qs.set("from", appliedFrom);
      if (dateRange === "custom" && appliedTo) qs.set("to", appliedTo);
      window.open(`/api/pipelines/export?${qs.toString()}`, "_blank", "noopener");
    },
    [
      selectedPipelineId,
      dateRange,
      appliedFrom,
      appliedTo,
      assignedFilter,
      sourceFilter,
      stageFilter,
      intelSettings?.timezone,
    ],
  );

  const refreshPipelines = useCallback(async () => {
    const list = await loadPipelines();
    setPipelines(list);
    if (list.length === 0) setSelectedPipelineId("");
    else if (!list.some((p) => p.id === selectedPipelineId))
      setSelectedPipelineId(list[0].id);
  }, [loadPipelines, selectedPipelineId]);

  const refreshStages = useCallback(async () => {
    if (!selectedPipelineId) return;
    setStages(await loadStages(selectedPipelineId));
  }, [loadStages, selectedPipelineId]);

  const refreshDeals = useCallback(async () => {
    if (!selectedPipelineId) return;
    setDeals(await loadDeals(selectedPipelineId));
  }, [loadDeals, selectedPipelineId]);

  // Real-time deal updates scoped to accountId
  useEffect(() => {
    if (!accountId || !selectedPipelineId) return;
    const channel = supabase
      .channel(`pipelines:deals:${accountId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "deals",
          filter: `account_id=eq.${accountId}`,
        },
        () => {
          refreshDeals();
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [accountId, selectedPipelineId, supabase, refreshDeals]);

  const handleDealMoved = useCallback(
    async (dealId: string, newStageId: string) => {
      // Optimistic update — board already animated; just persist.
      setDeals((prev) =>
        prev.map((d) => (d.id === dealId ? { ...d, stage_id: newStageId } : d)),
      );
      const { error } = await supabase
        .from("deals")
        .update({ stage_id: newStageId })
        .eq("id", dealId);
      if (error) {
        toast.error(t("toastFailedMoveDeal"));
        refreshDeals();
      }
    },
    [supabase, refreshDeals, t],
  );

  const handleAddDeal = useCallback(
    (stageId?: string) => {
      setEditingDeal(null);
      setDefaultStageId(stageId ?? stages[0]?.id ?? "");
      setDealFormOpen(true);
    },
    [stages],
  );

  const handleEditDeal = useCallback((deal: Deal) => {
    setEditingDeal(deal);
    setDefaultStageId(deal.stage_id);
    setDealFormOpen(true);
  }, []);

  async function handleCreatePipeline() {
    const name = newPipelineName.trim();
    if (!name) return;
    setCreating(true);

    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user) {
      setCreating(false);
      return;
    }
    // pipelines.account_id is NOT NULL post-017 with no DB default.
    if (!accountId) {
      toast.error(t("toastNotLinkedToAccount"));
      setCreating(false);
      return;
    }

    const { data: pipeline, error } = await supabase
      .from("pipelines")
      .insert({ user_id: user.id, account_id: accountId, name })
      .select()
      .single();

    if (error || !pipeline) {
      toast.error(t("toastFailedCreatePipeline"));
      setCreating(false);
      return;
    }

    const stagesPayload = SPEC_DEFAULT_STAGES.map((s) => ({
      pipeline_id: pipeline.id,
      name: t(`defaultStages.${s.nameKey}`),
      color: s.color,
      position: s.position,
    }));
    await supabase.from("pipeline_stages").insert(stagesPayload);

    setNewPipelineName("");
    setNewPipelineOpen(false);
    setSelectedPipelineId(pipeline.id);
    await refreshPipelines();
    setCreating(false);
    toast.success(t("toastPipelineCreated"));
  }

  const selectedPipeline = pipelines.find((p) => p.id === selectedPipelineId);
  const defaultPipelineId =
    intelSettings?.default_pipeline_id &&
    pipelines.some((p) => p.id === intelSettings.default_pipeline_id)
      ? intelSettings.default_pipeline_id
      : pipelines[0]?.id ?? "";
  const isViewingDefault =
    Boolean(selectedPipelineId) && selectedPipelineId === defaultPipelineId;

  async function handleConfirmSetDefault() {
    if (!canEditSettings || !selectedPipelineId || savingDefault) return;
    setSavingDefault(true);
    try {
      const entryStage = stages[0]?.id ?? null;
      const bodyPayload = alsoUpdateRouting
        ? {
            default_pipeline_id: selectedPipelineId,
            auto_create_pipeline_id: selectedPipelineId,
            auto_create_stage_id: entryStage,
          }
        : {
            default_pipeline_id: selectedPipelineId,
          };
      const res = await fetch("/api/pipelines/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Failed to update default pipeline");
      if (json?.settings) {
        setIntelSettings(json.settings as LeadIntelligenceSettings);
      }
      toast.success(
        alsoUpdateRouting
          ? `Set "${selectedPipeline?.name}" as default and updated automatic lead routing`
          : `Set "${selectedPipeline?.name}" as organization default`,
      );
      setSetDefaultOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save default pipeline");
    } finally {
      setSavingDefault(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="h-8 w-48 animate-pulse rounded bg-muted" />
          <div className="h-9 w-28 animate-pulse rounded-lg bg-muted" />
        </div>
        <div className="flex gap-3">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-96 w-72 animate-pulse rounded-xl bg-muted/50" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {/* Pipeline selector dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground hover:bg-muted transition-colors data-[popup-open]:bg-muted"
            >
              <GitBranch className="h-4 w-4 text-primary" />
              <span className="font-semibold">
                {selectedPipeline?.name ?? t("selectPipeline")}
              </span>
              {selectedPipeline && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    isViewingDefault
                      ? "bg-primary/15 text-primary"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {isViewingDefault ? "Default" : "Viewing"}
                </span>
              )}
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-72 border-border bg-popover text-popover-foreground"
            >
              {pipelines.length === 0 && (
                <DropdownMenuItem disabled className="text-muted-foreground">
                  {t("noPipelinesYet")}
                </DropdownMenuItem>
              )}
              {pipelines.map((p) => (
                <DropdownMenuItem
                  key={p.id}
                  onClick={() => {
                    userSelectedPipeline.current = true;
                    setSelectedPipelineId(p.id);
                  }}
                  className={`flex items-center justify-between gap-2 ${
                    p.id === selectedPipelineId
                      ? "text-primary"
                      : "text-popover-foreground"
                  }`}
                >
                  <span className="flex items-center truncate">
                    <GitBranch className="mr-2 h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{p.name}</span>
                  </span>
                  {p.id === defaultPipelineId && (
                    <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary shrink-0">
                      Default
                    </span>
                  )}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator className="bg-border" />
              {canEditSettings && selectedPipeline && !isViewingDefault && (
                <DropdownMenuItem
                  onClick={() => {
                    setAlsoUpdateRouting(false);
                    setSetDefaultOpen(true);
                  }}
                  className="text-popover-foreground"
                >
                  <Star className="mr-2 h-3.5 w-3.5 text-primary" />
                  Set as Default Pipeline
                </DropdownMenuItem>
              )}
              {canEditSettings && (
                <DropdownMenuItem
                  onClick={() => setTemplateGalleryOpen(true)}
                  className="text-popover-foreground"
                >
                  <Layers className="mr-2 h-3.5 w-3.5 text-primary" />
                  Create from Template
                </DropdownMenuItem>
              )}
              {selectedPipeline && (
                <DropdownMenuItem
                  onClick={() => setSettingsOpen(true)}
                  className="text-popover-foreground"
                >
                  <Settings className="mr-2 h-3.5 w-3.5" />
                  {t("managePipelines")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Date Range */}
          <Select
            value={dateRange}
            onValueChange={(v) => {
              const preset = v as DateRangePreset;
              setDateRange(preset);
              if (quickView === "all_active_leads" || quickView === "todays_new_leads") {
                setQuickView("none");
              }
              setPage(1);
            }}
          >
            <SelectTrigger className="h-9 w-[150px] bg-card border-border text-xs">
              <Calendar className="size-3.5 mr-1.5 text-muted-foreground shrink-0" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="today">Today</SelectItem>
              <SelectItem value="yesterday">Yesterday</SelectItem>
              <SelectItem value="last_7_days">Last 7 Days</SelectItem>
              <SelectItem value="last_14_days">Last 14 Days</SelectItem>
              <SelectItem value="last_30_days">Last 30 Days</SelectItem>
              <SelectItem value="this_week">This Week</SelectItem>
              <SelectItem value="last_week">Last Week</SelectItem>
              <SelectItem value="this_month">This Month</SelectItem>
              <SelectItem value="last_month">Last Month</SelectItem>
              <SelectItem value="this_quarter">This Quarter</SelectItem>
              <SelectItem value="this_year">This Year</SelectItem>
              <SelectItem value="all_time">All Time</SelectItem>
              <SelectItem value="custom">Custom Range</SelectItem>
            </SelectContent>
          </Select>

          {/* Date Basis */}
          <Select
            value={dateBasis}
            onValueChange={(v) => {
              setDateBasis(v as DateBasis);
              setPage(1);
            }}
          >
            <SelectTrigger className="h-9 w-[165px] bg-card border-border text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="created_at">Lead Created Date</SelectItem>
              <SelectItem value="last_customer_activity_at">Last Customer Activity</SelectItem>
              <SelectItem value="stage_entered_at">Stage Changed Date</SelectItem>
              <SelectItem value="closed_at">Conversion Date</SelectItem>
            </SelectContent>
          </Select>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRulesOpen(true)}
            className="h-9 border-border bg-card text-foreground hover:bg-muted text-xs"
          >
            <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
            Classification Rules
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setIntelSettingsOpen(true)}
            className="h-9 border-border bg-card text-foreground hover:bg-muted text-xs"
          >
            <Settings className="mr-1.5 h-3.5 w-3.5" />
            Intelligence Settings
          </Button>

          {canEditSettings && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setAnalyzeBatchOpen(true)}
              className="h-9 border-border bg-card text-foreground hover:bg-muted text-xs"
            >
              Analyze Existing Leads
            </Button>
          )}

          <GatedButton
            variant="outline"
            canAct={canEditSettings}
            gateReason={tGate("reasons.createPipelines")}
            onClick={() => setTemplateGalleryOpen(true)}
            className="border-border bg-card text-foreground hover:bg-muted"
          >
            <Layers className="mr-1.5 h-3.5 w-3.5" />
            Templates
          </GatedButton>
          <GatedButton
            variant="outline"
            canAct={canEditSettings}
            gateReason={tGate("reasons.createPipelines")}
            onClick={() => setNewPipelineOpen(true)}
            className="border-border bg-card text-foreground hover:bg-muted"
          >
            <Plus className="mr-1 h-4 w-4" />
            {t("addPipeline")}
          </GatedButton>
          <GatedButton
            canAct={canCreateDeals}
            gateReason={tGate("reasons.createDeals")}
            disabled={!selectedPipelineId || stages.length === 0}
            onClick={() => handleAddDeal()}
            className="bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Plus className="mr-1 h-4 w-4" />
            {t("addDeal")}
          </GatedButton>
        </div>
      </div>

      {/* Custom Date Range Bar */}
      {dateRange === "custom" && (
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-3">
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">From Date</Label>
            <Input
              type="date"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              className="h-8 w-40 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">To Date</Label>
            <Input
              type="date"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              className="h-8 w-40 text-xs"
            />
          </div>
          <Button
            type="button"
            size="sm"
            className="h-8 bg-primary text-primary-foreground"
            onClick={() => {
              setAppliedFrom(customFrom);
              setAppliedTo(customTo);
              setPage(1);
            }}
          >
            Apply
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8"
            onClick={() => {
              setCustomFrom("");
              setCustomTo("");
              setAppliedFrom("");
              setAppliedTo("");
              setDateRange("today");
              setPage(1);
            }}
          >
            Reset
          </Button>
        </div>
      )}

      {/* Board / List / Analytics */}
      {pipelines.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-20">
          <GitBranch className="h-12 w-12 text-muted-foreground" />
          <h3 className="mt-4 text-lg font-medium text-foreground">
            {t("noPipelinesYet")}
          </h3>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("createToStartTracking")}
          </p>
          <GatedButton
            canAct={canEditSettings}
            gateReason={tGate("reasons.createPipelines")}
            onClick={() => setNewPipelineOpen(true)}
            className="mt-4 bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Plus className="mr-1 h-4 w-4" />
            {t("createPipeline")}
          </GatedButton>
        </div>
      ) : (
        <>
          {/* Clickable Lead Summary Cards */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {(
              [
                {
                  key: "all",
                  label: "Total Leads",
                  count: summary.total,
                  Icon: Users,
                  tone: "text-foreground",
                  activeRing: "ring-2 ring-primary",
                },
                {
                  key: "hot",
                  label: "Hot Leads",
                  count: summary.hot,
                  Icon: Flame,
                  tone: "text-red-500",
                  activeRing: "ring-2 ring-red-500",
                },
                {
                  key: "warm",
                  label: "Warm Leads",
                  count: summary.warm,
                  Icon: Sun,
                  tone: "text-amber-500",
                  activeRing: "ring-2 ring-amber-500",
                },
                {
                  key: "cold",
                  label: "Cold Leads",
                  count: summary.cold,
                  Icon: Snowflake,
                  tone: "text-blue-500",
                  activeRing: "ring-2 ring-blue-500",
                },
                {
                  key: "unclassified",
                  label: "Unclassified",
                  count: summary.unclassified,
                  Icon: HelpCircle,
                  tone: "text-muted-foreground",
                  activeRing: "ring-2 ring-muted-foreground",
                },
              ] as const
            ).map((card) => {
              const isSelected =
                card.key === "all"
                  ? temperatureFilter === "all" && quickView !== "hot" && quickView !== "warm" && quickView !== "cold" && quickView !== "unclassified"
                  : temperatureFilter === card.key || quickView === card.key;
              return (
                <button
                  key={card.key}
                  type="button"
                  onClick={() => {
                    if (card.key === "all") {
                      setTemperatureFilter("all");
                      if (
                        quickView === "hot" ||
                        quickView === "warm" ||
                        quickView === "cold" ||
                        quickView === "unclassified"
                      ) {
                        setQuickView("none");
                      }
                    } else {
                      setTemperatureFilter((prev) =>
                        prev === card.key ? "all" : card.key,
                      );
                    }
                    setPage(1);
                  }}
                  className={`rounded-xl border border-border bg-card p-3.5 text-left transition-all hover:bg-muted/40 cursor-pointer ${
                    isSelected ? card.activeRing : ""
                  }`}
                >
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{card.label}</span>
                    <card.Icon className={`size-4 ${card.tone}`} />
                  </div>
                  <p className="mt-1.5 text-2xl font-bold tabular-nums text-foreground">
                    {card.count}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Quick Views + Filters + View Switcher */}
          <div className="space-y-3 rounded-xl border border-border bg-card/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "none", label: "Current Range" },
                    { id: "all_active_leads", label: "All Active Leads" },
                    { id: "todays_new_leads", label: "Today's New Leads" },
                    { id: "followup_due_today", label: "Follow-up Due Today" },
                    { id: "overdue_followup", label: "Overdue Follow-ups" },
                    { id: "unassigned", label: "Unassigned" },
                    { id: "won", label: "Won Deals" },
                    { id: "lost", label: "Lost Deals" },
                  ] as const
                ).map((qv) => (
                  <button
                    key={qv.id}
                    type="button"
                    onClick={() => {
                      setQuickView(qv.id);
                      setPage(1);
                    }}
                    className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      quickView === qv.id
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {qv.label}
                  </button>
                ))}
              </div>

              {/* View Switcher */}
              <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
                {(
                  [
                    { id: "board", label: "Board", Icon: LayoutGrid },
                    { id: "list", label: "List", Icon: List },
                    { id: "followups", label: "Follow-ups", Icon: HelpCircle },
                    { id: "analytics", label: "Analytics", Icon: BarChart2 },
                  ] as const
                ).map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setViewMode(v.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      viewMode === v.id
                        ? "bg-card text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <v.Icon className="size-3.5" />
                    {v.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
                <Input
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search lead name, phone, deal title, or reason..."
                  className="h-8 pl-8 text-xs bg-background"
                />
              </div>

              <Select
                value={stageFilter}
                onValueChange={(v) => {
                  setStageFilter(v ?? "all");
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-8 w-[150px] text-xs bg-background">
                  <SelectValue placeholder="All Stages" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Stages</SelectItem>
                  {stages.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select
                value={assignedFilter}
                onValueChange={(v) => {
                  setAssignedFilter(v ?? "all");
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-8 w-[150px] text-xs bg-background">
                  <SelectValue placeholder="All Agents" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Agents</SelectItem>
                  <SelectItem value="unassigned">Unassigned</SelectItem>
                  {profiles.map((p) => (
                    <SelectItem key={p.user_id} value={p.user_id}>
                      {p.full_name || p.email || p.user_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select
                value={sourceFilter}
                onValueChange={(v) => {
                  setSourceFilter(v ?? "all");
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-8 w-[135px] text-xs bg-background">
                  <SelectValue placeholder="All Sources" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Sources</SelectItem>
                  <SelectItem value="whatsapp">WhatsApp</SelectItem>
                  <SelectItem value="manual">Manual</SelectItem>
                  <SelectItem value="flow">Flow</SelectItem>
                  <SelectItem value="automation">Automation</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {leadsError && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-500">
              <span className="inline-flex items-center gap-1.5">
                <AlertCircle className="size-4" />
                {leadsError}
              </span>
              <Button type="button" size="sm" variant="outline" onClick={refreshDeals}>
                Retry
              </Button>
            </div>
          )}

          {leadsLoading && deals.length === 0 ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-72 animate-pulse rounded-xl bg-muted/50" />
              ))}
            </div>
          ) : viewMode === "board" ? (
            <>
              <PipelineAnalytics stages={stages} deals={deals} analytics={analytics} />
              <PipelineBoard
                stages={stages}
                deals={deals}
                onDealMoved={handleDealMoved}
                onAddDeal={handleAddDeal}
                onEditDeal={(d) => {
                  setInsightsDeal(d);
                  setInsightsOpen(true);
                }}
              />
            </>
          ) : viewMode === "list" ? (
            <PipelineListView
              deals={deals}
              stages={stages}
              totalCount={totalCount}
              page={page}
              pageSize={pageSize}
              sortBy={sortBy}
              sortDir={sortDir}
              onSortChange={(col) => {
                if (sortBy === col) {
                  setSortDir((d) => (d === "asc" ? "desc" : "asc"));
                } else {
                  setSortBy(col);
                  setSortDir("desc");
                }
                setPage(1);
              }}
              onPageChange={setPage}
              onSelectDeal={(d) => {
                setInsightsDeal(d);
                setInsightsOpen(true);
              }}
              onEditDeal={handleEditDeal}
              canWrite={canCreateDeals}
            />
          ) : viewMode === "followups" ? (
            <FollowupsView
              timeZone={intelSettings?.timezone}
              profiles={profiles}
              canEdit={canCreateDeals}
              onOpenDealInsights={handleOpenDealInsights}
            />
          ) : (
            <PipelineAnalytics
              stages={stages}
              deals={deals}
              analytics={analytics}
              intelligence={salesIntelligence}
              intelligenceLoading={intelligenceLoading}
              compareEnabled={compareEnabled}
              onToggleCompare={setCompareEnabled}
              onExportCsv={handleExportCsv}
              onOpenDealInsights={handleOpenDealInsights}
              showDetailed
            />
          )}
        </>
      )}

      {/* New Pipeline Dialog */}
      <Dialog open={newPipelineOpen} onOpenChange={setNewPipelineOpen}>
        <DialogContent className="sm:max-w-sm bg-popover border-border">
          <DialogHeader>
            <DialogTitle className="text-popover-foreground">{t("newPipeline")}</DialogTitle>
          </DialogHeader>
          <div className="py-2">
            <Label className="text-muted-foreground">{t("pipelineName")}</Label>
            <Input
              value={newPipelineName}
              onChange={(e) => setNewPipelineName(e.target.value)}
              placeholder={t("pipelineNamePlaceholder")}
              className="mt-2 bg-muted border-border text-foreground"
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreatePipeline();
              }}
            />
            <p className="mt-2 text-xs text-muted-foreground">
              {t("defaultStagesDesc")}
            </p>
          </div>
          <DialogFooter className="bg-popover/50 border-border">
            <Button
              variant="outline"
              onClick={() => setNewPipelineOpen(false)}
              className="border-border text-muted-foreground hover:bg-muted"
            >
              {t("cancel")}
            </Button>
            <Button
              onClick={handleCreatePipeline}
              disabled={creating || !newPipelineName.trim()}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {creating ? t("creating") : t("createPipelineBtn")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Pipeline Settings */}
      {selectedPipeline && (
        <PipelineSettings
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          pipeline={selectedPipeline}
          stages={stages}
          onPipelinesChanged={refreshPipelines}
          onStagesChanged={refreshStages}
          onCreateNewPipeline={() => {
            setSettingsOpen(false);
            setNewPipelineOpen(true);
          }}
        />
      )}

      {/* Deal Form (Sheet) */}
      <DealForm
        open={dealFormOpen}
        onOpenChange={setDealFormOpen}
        deal={editingDeal}
        pipelineId={selectedPipelineId}
        stages={stages}
        defaultStageId={defaultStageId}
        onSaved={refreshDeals}
      />

      {/* Lead Insights Drawer */}
      <LeadInsightsDrawer
        deal={insightsDeal}
        stages={stages}
        open={insightsOpen}
        onOpenChange={setInsightsOpen}
        onDealUpdated={(updated) => {
          setInsightsDeal(updated);
          refreshDeals();
        }}
        onEditDeal={(d) => {
          setInsightsOpen(false);
          handleEditDeal(d);
        }}
        canWrite={canCreateDeals}
      />

      {/* Lead Intelligence Settings Dialog */}
      <LeadIntelligenceSettingsDialog
        open={intelSettingsOpen}
        onOpenChange={setIntelSettingsOpen}
        settings={intelSettings}
        pipelines={pipelines}
        stages={stages}
        canEdit={canEditSettings}
        onSaved={(next) => {
          setIntelSettings(next);
          refreshDeals();
        }}
      />

      {/* Classification Rules & Simulator Dialog */}
      <ClassificationRulesDialog
        open={rulesOpen}
        onOpenChange={setRulesOpen}
        pipelineId={selectedPipelineId}
        stages={stages}
        canEdit={canEditSettings}
      />

      {/* Analyze Existing Leads Dialog */}
      <AnalyzeExistingLeadsDialog
        open={analyzeBatchOpen}
        onOpenChange={setAnalyzeBatchOpen}
        pipelineId={selectedPipelineId}
        timeZone={intelSettings?.timezone}
        onCompleted={() => refreshDeals()}
      />

      {/* Pipeline Template Gallery */}
      <PipelineTemplateGalleryDialog
        open={templateGalleryOpen}
        onOpenChange={setTemplateGalleryOpen}
        accountId={accountId}
        canEdit={canEditSettings}
        onCreated={async (created) => {
          setSelectedPipelineId(created.id);
          await refreshPipelines();
        }}
      />

      {/* Set Default Pipeline Confirmation */}
      <Dialog open={setDefaultOpen} onOpenChange={setSetDefaultOpen}>
        <DialogContent className="sm:max-w-md bg-card border-border">
          <DialogHeader>
            <DialogTitle className="text-foreground">
              Set &ldquo;{selectedPipeline?.name}&rdquo; as Default Pipeline?
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs text-muted-foreground">
            <p>
              All team members will see <span className="font-semibold text-foreground">{selectedPipeline?.name}</span> when opening Pipelines. Existing deals in other pipelines will not be moved.
            </p>
            <label className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/20 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={alsoUpdateRouting}
                onChange={(e) => setAlsoUpdateRouting(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium text-foreground">
                  Also route new automatic WhatsApp leads here
                </span>
                Updates Automatic Lead Creation to &ldquo;{selectedPipeline?.name}&rdquo; → &ldquo;{stages[0]?.name ?? "First stage"}&rdquo;.
              </span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSetDefaultOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleConfirmSetDefault}
              disabled={savingDefault}
              className="bg-primary text-primary-foreground"
            >
              {savingDefault ? "Saving..." : "Set as Default"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
