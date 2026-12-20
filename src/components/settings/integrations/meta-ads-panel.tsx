"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import MetaConnect from "./MetaConnect";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CRM_MILESTONES,
  CRM_MILESTONE_CATALOG,
  DEFAULT_META_ADS_CONFIG,
  RECOMMENDED_ENABLED_MILESTONES,
  type CrmMilestone,
  type MetaAdsConfig,
} from "@/lib/integrations/meta-ads/types";
import type { IntegrationStatus } from "@/lib/integrations/registry";

const ConversionRulesSection = dynamic(
  () =>
    import("./conversion-rules-section").then((m) => m.ConversionRulesSection),
  { ssr: false },
);

interface StageOption {
  id: string;
  pipeline_id: string;
  name: string;
  position: number;
  color: string;
}

interface PipelineOption {
  id: string;
  name: string;
}

interface DashboardSummary {
  attributedEnquiries: number;
  qualifiedLeads: number;
  demoBookings: number;
  conversionsSent: number;
  acceptedByMeta: number;
  failedEvents: number;
  pendingEvents: number;
}

interface ActivityLogRow {
  id: string;
  leadRef: string;
  crmMilestone: string;
  metaEventName: string;
  eventId: string;
  eventTime: string;
  status: string;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
}

function StatusBadge({ status }: { status: IntegrationStatus }) {
  const styles: Record<IntegrationStatus, string> = {
    connected:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    paused:
      "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
    action_required:
      "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
    not_connected:
      "border-border bg-muted text-muted-foreground",
  };
  const labels: Record<IntegrationStatus, string> = {
    connected: "Connected",
    paused: "Paused",
    action_required: "Action Required",
    not_connected: "Not Connected",
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles[status]}`}
    >
      {labels[status]}
    </span>
  );
}

export function MetaAdsPanel({
  onStatusChange,
}: {
  onStatusChange?: () => void;
}) {
  return (
    <Suspense fallback={null}>
      <MetaAdsPanelInner onStatusChange={onStatusChange} />
    </Suspense>
  );
}

function MetaAdsPanelInner({
  onStatusChange,
}: {
  onStatusChange?: () => void;
}) {
  const searchParams = useSearchParams();
  const metaMode = searchParams.get("meta");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const [status, setStatus] = useState<IntegrationStatus>("not_connected");
  const [eventSharingEnabled, setEventSharingEnabled] = useState(false);
  const [hasAccessToken, setHasAccessToken] = useState(false);
  const [accessTokenInput, setAccessTokenInput] = useState("");
  const [config, setConfig] = useState<MetaAdsConfig>(DEFAULT_META_ADS_CONFIG);
  const [existingWaWabaId, setExistingWaWabaId] = useState<string | null>(null);
  const [lastVerifiedAt, setLastVerifiedAt] = useState<string | null>(null);
  const [lastSuccessfulEventAt, setLastSuccessfulEventAt] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);

  const [pipelines, setPipelines] = useState<PipelineOption[]>([]);
  const [stages, setStages] = useState<StageOption[]>([]);

  const [range, setRange] = useState<"today" | "7d" | "30d" | "custom">("7d");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [eventsLoading, setEventsLoading] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [summary, setSummary] = useState<DashboardSummary>({
    attributedEnquiries: 0,
    qualifiedLeads: 0,
    demoBookings: 0,
    conversionsSent: 0,
    acceptedByMeta: 0,
    failedEvents: 0,
    pendingEvents: 0,
  });
  const [logs, setLogs] = useState<ActivityLogRow[]>([]);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/integrations/meta-ads");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load Meta Ads");
      setStatus(json.integration.status);
      setEventSharingEnabled(json.integration.event_sharing_enabled);
      setHasAccessToken(json.integration.has_access_token);
      setConfig(json.integration.config);
      setLastVerifiedAt(json.integration.last_verified_at);
      setLastSuccessfulEventAt(json.integration.last_successful_event_at);
      setLastError(json.integration.last_error);
      setExistingWaWabaId(json.existing_whatsapp_waba_id);
      setPipelines(json.pipelines ?? []);
      setStages(json.stages ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load Meta Ads");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDashboard = useCallback(async () => {
    setEventsLoading(true);
    try {
      const params = new URLSearchParams({ range });
      if (range === "custom" && customFrom && customTo) {
        params.set("from", customFrom);
        params.set("to", customTo);
      }
      const res = await fetch(`/api/integrations/meta-ads/events?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load activity");
      setSummary(json.summary);
      setLogs(json.logs ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load activity");
    } finally {
      setEventsLoading(false);
    }
  }, [range, customFrom, customTo]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (range !== "custom" || (customFrom && customTo)) {
      void loadDashboard();
    }
  }, [loadDashboard, range, customFrom, customTo]);

  async function handleSave(overrideSharing?: boolean) {
    setSaving(true);
    try {
      const nextSharing =
        overrideSharing !== undefined ? overrideSharing : eventSharingEnabled;
      const res = await fetch("/api/integrations/meta-ads", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...config,
          event_sharing_enabled: nextSharing,
          ...(accessTokenInput.trim()
            ? { access_token: accessTokenInput.trim() }
            : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Save failed");

      setStatus(json.integration.status);
      setEventSharingEnabled(json.integration.event_sharing_enabled);
      setHasAccessToken(json.integration.has_access_token);
      setConfig(json.integration.config);
      setLastVerifiedAt(json.integration.last_verified_at);
      setLastError(json.integration.last_error);
      setAccessTokenInput("");
      toast.success("Meta Ads settings saved.");
      onStatusChange?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function handleVerify() {
    setVerifying(true);
    try {
      const res = await fetch("/api/integrations/meta-ads/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(accessTokenInput.trim()
            ? { access_token: accessTokenInput.trim() }
            : {}),
          waba_id: config.waba_id,
          dataset_id: config.dataset_id,
          meta_business_id: config.meta_business_id,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Verification failed");
      }
      setAccessTokenInput("");
      toast.success(
        `Verified Dataset "${json.datasetName}" with WABA "${json.wabaName}".`,
      );
      await loadConfig();
      onStatusChange?.();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Connection test failed",
      );
      await loadConfig();
    } finally {
      setVerifying(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      const res = await fetch("/api/integrations/meta-ads", {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to disconnect");
      setStatus("not_connected");
      setEventSharingEnabled(false);
      setHasAccessToken(false);
      setAccessTokenInput("");
      setLastVerifiedAt(null);
      setLastError(null);
      toast.success("Meta Ads disconnected.");
      onStatusChange?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Disconnect failed");
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleRetry(eventRowId: string) {
    setRetryingId(eventRowId);
    try {
      const res = await fetch("/api/integrations/meta-ads/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventRowId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Retry failed");
      if (json.delivered) {
        toast.success("Conversion event delivered to Meta.");
      } else {
        toast.error(json.error || `Retry finished with status: ${json.status}`);
      }
      await loadDashboard();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Retry failed");
    } finally {
      setRetryingId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex h-48 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Health */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-border bg-card p-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-base font-semibold text-foreground">
              Meta Conversions API for Business Messaging
            </h3>
            <StatusBadge status={status} />
          </div>
          <p className="text-xs text-muted-foreground">
            Share verified WhatsApp lead and demo conversions with Meta using
            Click-to-WhatsApp attribution (<code className="text-[11px]">ctwa_clid</code>).
          </p>
          <div className="flex flex-wrap gap-4 pt-1 text-[11px] text-muted-foreground">
            <span>
              Last verified:{" "}
              <strong className="text-foreground">
                {lastVerifiedAt
                  ? new Date(lastVerifiedAt).toLocaleString()
                  : "Never"}
              </strong>
            </span>
            <span>
              Last successful event:{" "}
              <strong className="text-foreground">
                {lastSuccessfulEventAt
                  ? new Date(lastSuccessfulEventAt).toLocaleString()
                  : "None yet"}
              </strong>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 px-3.5 py-2">
          <div className="text-right">
            <p className="text-xs font-medium text-foreground">Event Sharing</p>
            <p className="text-[11px] text-muted-foreground">
              {eventSharingEnabled ? "Active" : "Off by default"}
            </p>
          </div>
          <Switch
            checked={eventSharingEnabled}
            disabled={saving || status !== "connected"}
            onCheckedChange={(checked) => {
              setEventSharingEnabled(checked);
              void handleSave(checked);
            }}
            aria-label="Toggle Meta event sharing"
          />
        </div>
      </div>

      {lastError && (
        <div className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-600 dark:text-red-400">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Connection Attention Required</p>
            <p className="mt-0.5">{lastError}</p>
          </div>
        </div>
      )}

      {/* Connection & Credentials */}
      {(() => {
        const manualCredentialForm = (
          <div className="space-y-4 rounded-xl border border-border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-foreground">
                  1. Meta Dataset &amp; Credential Setup
                </h4>
                <p className="text-xs text-muted-foreground">
                  Credentials are encrypted server-side with AES-256-GCM and
                  never exposed after saving.
                </p>
              </div>
              {existingWaWabaId && config.waba_id !== existingWaWabaId && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setConfig((prev) => ({ ...prev, waba_id: existingWaWabaId }))
                  }
                >
                  Use Connected WABA ({existingWaWabaId})
                </Button>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="meta-business-id">Meta Business Account ID</Label>
                <Input
                  id="meta-business-id"
                  name="meta_business_numeric_id"
                  autoComplete="off"
                  placeholder="e.g. 123456789012345"
                  value={config.meta_business_id}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, meta_business_id: e.target.value }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meta-waba-id">
                  WhatsApp Business Account ID (WABA) *
                </Label>
                <Input
                  id="meta-waba-id"
                  name="meta_waba_numeric_id"
                  autoComplete="off"
                  placeholder="e.g. 100234567890456"
                  value={config.waba_id}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, waba_id: e.target.value }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meta-dataset-id">Meta Dataset ID *</Label>
                <Input
                  id="meta-dataset-id"
                  name="meta_dataset_numeric_id"
                  autoComplete="off"
                  placeholder="Dataset ID from Events Manager"
                  value={config.dataset_id}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, dataset_id: e.target.value }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meta-ad-account-id">Ad Account ID (Optional)</Label>
                <Input
                  id="meta-ad-account-id"
                  name="meta_ad_account_numeric_id"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  placeholder="Numeric ID e.g. 123456789"
                  value={config.ad_account_id}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      ad_account_id: e.target.value.replace(/\D/g, ""),
                    }))
                  }
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="meta-access-token">
                    Meta System User Access Token *
                  </Label>
                  {hasAccessToken && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Token saved (encrypted)
                    </span>
                  )}
                </div>
                <Input
                  id="meta-access-token"
                  name="meta_system_user_token"
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    hasAccessToken
                      ? "Enter a new token only to replace the saved credential"
                      : "Paste System User token with whatsapp_business_manage_events"
                  }
                  value={accessTokenInput}
                  onChange={(e) => setAccessTokenInput(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meta-test-code">
                  Test Event Code (Events Manager)
                </Label>
                <Input
                  id="meta-test-code"
                  autoComplete="off"
                  placeholder="Optional e.g. TEST12345"
                  value={config.test_event_code}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, test_event_code: e.target.value }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meta-attr-window">Attribution Window (Days)</Label>
                <Input
                  id="meta-attr-window"
                  type="number"
                  min={1}
                  max={28}
                  value={config.attribution_window_days}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      attribution_window_days: Number(e.target.value) || 7,
                    }))
                  }
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-primary"
                checked={config.consent_confirmed}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    consent_confirmed: e.target.checked,
                  }))
                }
              />
              <span>
                I confirm our organization has user consent and complies with
                Meta Business Tools Terms. NEDVIXCRM only sends minimal
                conversion milestones (<code className="text-[11px]">ctwa_clid</code>
                , <code className="text-[11px]">waba_id</code>, event name) and
                never shares chat transcripts, AI prompts, student details, or
                minors&apos; personal information.
              </span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={verifying || saving}
                  onClick={handleVerify}
                >
                  {verifying ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-1.5 h-4 w-4" />
                  )}
                  Test Connection
                </Button>
                <Button
                  type="button"
                  disabled={saving || verifying}
                  onClick={() => handleSave()}
                >
                  {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                  Save Settings
                </Button>
              </div>
              {status !== "not_connected" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disconnecting}
                  onClick={handleDisconnect}
                  className="text-red-500 hover:bg-red-500/10 hover:text-red-600"
                >
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  Disconnect
                </Button>
              )}
            </div>
          </div>
        );

        const showOAuthOnboarding =
          status !== "connected" ||
          metaMode === "select" ||
          metaMode === "failed" ||
          metaMode === "cancelled";

        return showOAuthOnboarding ? (
          <MetaConnect
            manual={manualCredentialForm}
            onSaved={() => {
              void loadConfig();
              onStatusChange?.();
            }}
          />
        ) : (
          manualCredentialForm
        );
      })()}

      {/* Conversion Events & Stage Mapping */}
      <div className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-foreground">
              2. Conversion Events
            </h4>
            <p className="text-xs text-muted-foreground">
              Select which verified CRM milestones emit official Meta Business
              Messaging events.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setConfig((p) => ({
                ...p,
                enabled_milestones: { ...RECOMMENDED_ENABLED_MILESTONES },
              }))
            }
          >
            <Sparkles className="mr-1.5 h-3.5 w-3.5 text-primary" />
            Apply Recommended Defaults
          </Button>
        </div>

        <div className="divide-y divide-border rounded-lg border border-border">
          {CRM_MILESTONES.map((milestoneKey) => {
            const spec = CRM_MILESTONE_CATALOG[milestoneKey];
            const enabled = config.enabled_milestones[milestoneKey];
            return (
              <div
                key={milestoneKey}
                className="flex items-center justify-between gap-4 px-4 py-3"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {spec.label}
                    </span>
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                      {spec.metaEventName}
                    </span>
                    {spec.recommendedDefault && (
                      <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary">
                        Recommended
                      </span>
                    )}
                    <span className="text-[10px] text-muted-foreground">
                      {spec.optimizationEligible
                        ? "Optimization & Reporting"
                        : "Reporting Only"}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {spec.description}
                  </p>
                </div>
                <Switch
                  checked={enabled}
                  onCheckedChange={(checked) =>
                    setConfig((p) => ({
                      ...p,
                      enabled_milestones: {
                        ...p.enabled_milestones,
                        [milestoneKey]: checked,
                      },
                    }))
                  }
                  aria-label={`Toggle ${spec.label}`}
                />
              </div>
            );
          })}
        </div>

        {/* Explicit Pipeline Stage Mapping */}
        {stages.length > 0 && (
          <div className="space-y-2.5 pt-2">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Pipeline Stage Mapping (Optional)
            </h5>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {stages.map((st) => {
                const pipeName =
                  pipelines.find((p) => p.id === st.pipeline_id)?.name ??
                  "Pipeline";
                const mapped = config.stage_mapping[st.id] ?? "";
                return (
                  <div
                    key={st.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-foreground">
                        {st.name}
                      </p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {pipeName}
                      </p>
                    </div>
                    <Select
                      value={mapped || "none"}
                      onValueChange={(val) =>
                        setConfig((p) => ({
                          ...p,
                          stage_mapping: {
                            ...p.stage_mapping,
                            [st.id]:
                              val === "none" ? "" : (val as CrmMilestone),
                          },
                        }))
                      }
                    >
                      <SelectTrigger className="h-8 w-[160px] text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No event</SelectItem>
                        {CRM_MILESTONES.map((m) => (
                          <SelectItem key={m} value={m}>
                            {CRM_MILESTONE_CATALOG[m].label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Conversion Rules & AI Conversation Goals */}
      <ConversionRulesSection
        pipelines={pipelines}
        stages={stages}
        wabaId={config.waba_id}
        datasetId={config.dataset_id}
      />

      {/* Lightweight Meta Integration Dashboard & Activity Log */}
      <div className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-foreground">
              3. Conversion Delivery Dashboard
            </h4>
            <p className="text-xs text-muted-foreground">
              CRM-recorded Click-to-WhatsApp attributions and Meta CAPI delivery
              outcomes. View ROAS & ad spend inside Meta Ads Manager.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={range}
              onValueChange={(v) =>
                setRange(v as "today" | "7d" | "30d" | "custom")
              }
            >
              <SelectTrigger className="h-8 w-[130px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="today">Today</SelectItem>
                <SelectItem value="7d">Last 7 Days</SelectItem>
                <SelectItem value="30d">Last 30 Days</SelectItem>
                <SelectItem value="custom">Custom Range</SelectItem>
              </SelectContent>
            </Select>
            {range === "custom" && (
              <>
                <Input
                  type="date"
                  className="h-8 w-[130px] text-xs"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
                <Input
                  type="date"
                  className="h-8 w-[130px] text-xs"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={loadDashboard}
              disabled={eventsLoading}
            >
              <RefreshCw
                className={`mr-1.5 h-3.5 w-3.5 ${eventsLoading ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          {[
            { label: "CTWA Enquiries", val: summary.attributedEnquiries },
            { label: "Qualified Leads", val: summary.qualifiedLeads },
            { label: "Demo Bookings", val: summary.demoBookings },
            { label: "Conversions Sent", val: summary.conversionsSent },
            { label: "Accepted by Meta", val: summary.acceptedByMeta },
            { label: "Pending", val: summary.pendingEvents },
            { label: "Failed", val: summary.failedEvents },
          ].map((stat) => (
            <div
              key={stat.label}
              className="rounded-lg border border-border bg-muted/30 p-3"
            >
              <p className="text-[11px] text-muted-foreground">{stat.label}</p>
              <p className="mt-1 text-lg font-semibold text-foreground">
                {stat.val}
              </p>
            </div>
          ))}
        </div>

        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Date & Time</th>
                <th className="px-3 py-2 font-medium">CRM Lead</th>
                <th className="px-3 py-2 font-medium">Milestone</th>
                <th className="px-3 py-2 font-medium">Meta Event</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {logs.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-3 py-6 text-center text-muted-foreground"
                  >
                    No Meta conversion events recorded in this date range.
                  </td>
                </tr>
              ) : (
                logs.map((row) => (
                  <tr key={row.id}>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                      {new Date(row.eventTime).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] text-foreground">
                      {row.leadRef}
                    </td>
                    <td className="px-3 py-2 text-foreground">
                      {CRM_MILESTONE_CATALOG[row.crmMilestone as CrmMilestone]
                        ?.label ?? row.crmMilestone}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] text-foreground">
                      {row.metaEventName}
                    </td>
                    <td className="px-3 py-2">
                      <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] capitalize text-foreground">
                        {row.status.replace("_", " ")}
                      </span>
                      {row.lastError && (
                        <p className="mt-0.5 max-w-[220px] truncate text-[10px] text-red-500">
                          {row.lastError}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {(row.status === "failed" ||
                        row.status === "retry_scheduled") && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={retryingId === row.id}
                          onClick={() => handleRetry(row.id)}
                          className="h-7 px-2 text-xs"
                        >
                          <RotateCcw className="mr-1 h-3 w-3" />
                          Retry
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-end">
          <a
            href="https://business.facebook.com/events_manager2"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            Open Meta Events Manager
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
    </div>
  );
}
