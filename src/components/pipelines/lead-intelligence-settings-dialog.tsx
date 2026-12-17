"use client";

import { useEffect, useMemo, useState } from "react";
import type { LeadIntelligenceSettings, Pipeline, PipelineStage } from "@/types";
import { createClient } from "@/lib/supabase/client";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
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
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

interface LeadIntelligenceSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: LeadIntelligenceSettings | null;
  pipelines: Pipeline[];
  stages: PipelineStage[];
  canEdit: boolean;
  onSaved: (next: LeadIntelligenceSettings) => void;
}

export function LeadIntelligenceSettingsDialog({
  open,
  onOpenChange,
  settings,
  pipelines,
  stages,
  canEdit,
  onSaved,
}: LeadIntelligenceSettingsDialogProps) {
  const supabase = useMemo(() => createClient(), []);
  const [allStages, setAllStages] = useState<PipelineStage[]>(stages);
  const [isEnabled, setIsEnabled] = useState(false);
  const [autoCreateDeals, setAutoCreateDeals] = useState(false);
  const [autoCreatePipelineId, setAutoCreatePipelineId] = useState<string>("none");
  const [autoCreateStageId, setAutoCreateStageId] = useState<string>("none");
  const [autoMoveStages, setAutoMoveStages] = useState(false);
  const [autoScoringEnabled, setAutoScoringEnabled] = useState(true);
  const [respectManualOverride, setRespectManualOverride] = useState(true);
  const [defaultDateRange, setDefaultDateRange] = useState("today");
  const [defaultDateBasis, setDefaultDateBasis] = useState<
    LeadIntelligenceSettings["default_date_basis"]
  >("created_at");
  const [defaultView, setDefaultView] =
    useState<LeadIntelligenceSettings["default_view"]>("board");
  const [timezone, setTimezone] = useState("");
  const [autoFollowupsEnabled, setAutoFollowupsEnabled] = useState(false);
  const [defaultFollowupDueMinutes, setDefaultFollowupDueMinutes] = useState("1440");
  const [decayEnabled, setDecayEnabled] = useState(false);
  const [hotToWarmDays, setHotToWarmDays] = useState("3");
  const [warmToColdDays, setWarmToColdDays] = useState("7");
  const [decaySkipAppointment, setDecaySkipAppointment] = useState(true);
  const [decaySkipFollowup, setDecaySkipFollowup] = useState(true);
  const [reengagementAlertsEnabled, setReengagementAlertsEnabled] = useState(true);
  const [autoWhatsappFollowupsEnabled, setAutoWhatsappFollowupsEnabled] = useState(false);
  const [waMaxAttempts, setWaMaxAttempts] = useState("2");
  const [waMinIntervalHours, setWaMinIntervalHours] = useState("24");
  const [waBusinessHoursOnly, setWaBusinessHoursOnly] = useState(true);
  const [waStopOnReply, setWaStopOnReply] = useState(true);
  const [waStopOnConversion, setWaStopOnConversion] = useState(true);
  const [internalNotificationsEnabled, setInternalNotificationsEnabled] = useState(true);
  const [notifyHotLead, setNotifyHotLead] = useState(true);
  const [notifyFollowupDue, setNotifyFollowupDue] = useState(true);
  const [notifyFollowupOverdue, setNotifyFollowupOverdue] = useState(true);
  const [notifyReengagement, setNotifyReengagement] = useState(true);
  const [notifyNoShow, setNotifyNoShow] = useState(true);
  const [aiClassificationEnabled, setAiClassificationEnabled] = useState(false);
  const [classificationMode, setClassificationMode] = useState<"rule_based" | "hybrid" | "full_ai">("rule_based");
  const [aiWindowMinutes, setAiWindowMinutes] = useState("15");
  const [aiSuggestionOnly, setAiSuggestionOnly] = useState(false);
  const [aiMinConfidence, setAiMinConfidence] = useState("0.65");
  const [aiDailyLimit, setAiDailyLimit] = useState("100");
  const [aiMonthlyLimit, setAiMonthlyLimit] = useState("2000");
  const [aiProviderInfo, setAiProviderInfo] = useState<{
    configured: boolean;
    provider: string | null;
    model: string | null;
    dailyUsed: number;
    monthlyUsed: number;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !settings) return;
    setIsEnabled(Boolean(settings.is_enabled));
    setAutoCreateDeals(Boolean(settings.auto_create_deals));
    setAutoCreatePipelineId(settings.auto_create_pipeline_id || "none");
    setAutoCreateStageId(settings.auto_create_stage_id || "none");
    setAutoMoveStages(Boolean(settings.auto_move_stages));
    setAutoScoringEnabled(settings.auto_scoring_enabled !== false);
    setRespectManualOverride(settings.respect_manual_override !== false);
    setDefaultDateRange(settings.default_date_range || "today");
    setDefaultDateBasis(settings.default_date_basis || "created_at");
    setDefaultView(settings.default_view || "board");
    setTimezone(
      settings.timezone ||
        (typeof Intl !== "undefined"
          ? Intl.DateTimeFormat().resolvedOptions().timeZone
          : "UTC"),
    );
    setAutoFollowupsEnabled(Boolean(settings.auto_followups_enabled));
    setDefaultFollowupDueMinutes(String(settings.default_followup_due_minutes ?? 1440));
    setDecayEnabled(Boolean(settings.decay_enabled));
    setHotToWarmDays(String(settings.hot_to_warm_days ?? 3));
    setWarmToColdDays(String(settings.warm_to_cold_days ?? 7));
    setDecaySkipAppointment(settings.decay_skip_if_upcoming_appointment !== false);
    setDecaySkipFollowup(settings.decay_skip_if_pending_followup !== false);
    setReengagementAlertsEnabled(settings.reengagement_alerts_enabled !== false);
    setAutoWhatsappFollowupsEnabled(Boolean(settings.auto_whatsapp_followups_enabled));
    setWaMaxAttempts(String(settings.whatsapp_followup_max_attempts ?? 2));
    setWaMinIntervalHours(String(settings.whatsapp_followup_min_interval_hours ?? 24));
    setWaBusinessHoursOnly(settings.whatsapp_followup_business_hours_only !== false);
    setWaStopOnReply(settings.whatsapp_followup_stop_on_reply !== false);
    setWaStopOnConversion(settings.whatsapp_followup_stop_on_conversion !== false);
    setInternalNotificationsEnabled(settings.internal_notifications_enabled !== false);
    setNotifyHotLead(settings.notify_on_hot_lead !== false);
    setNotifyFollowupDue(settings.notify_on_followup_due !== false);
    setNotifyFollowupOverdue(settings.notify_on_followup_overdue !== false);
    setNotifyReengagement(settings.notify_on_reengagement !== false);
    setNotifyNoShow(settings.notify_on_no_show !== false);
    setAiClassificationEnabled(Boolean(settings.ai_classification_enabled));
    setClassificationMode(settings.classification_mode || "rule_based");
    setAiWindowMinutes(String(settings.ai_analysis_window_minutes ?? 15));
    setAiSuggestionOnly(Boolean(settings.ai_suggestion_only));
    setAiMinConfidence(String(settings.ai_min_confidence ?? 0.65));
    setAiDailyLimit(String(settings.ai_daily_limit ?? 100));
    setAiMonthlyLimit(String(settings.ai_monthly_limit ?? 2000));
    setAllStages(stages);

    if (pipelines.length > 0) {
      supabase
        .from("pipeline_stages")
        .select("id, pipeline_id, name, position, color, is_won, is_lost, sla_hours, created_at")
        .in("pipeline_id", pipelines.map((p) => p.id))
        .order("position", { ascending: true })
        .then(({ data }) => {
          if (data && data.length > 0) {
            setAllStages(data as PipelineStage[]);
          }
        });
    }

    fetch("/api/pipelines/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.aiProviderStatus) setAiProviderInfo(d.aiProviderStatus);
      })
      .catch(() => {});
  }, [open, settings, pipelines, stages, supabase]);

  async function handleSave() {
    if (!canEdit || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/pipelines/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          is_enabled: isEnabled,
          auto_create_deals: autoCreateDeals,
          auto_create_pipeline_id:
            autoCreatePipelineId !== "none" ? autoCreatePipelineId : null,
          auto_create_stage_id:
            autoCreateStageId !== "none" ? autoCreateStageId : null,
          auto_move_stages: autoMoveStages,
          auto_scoring_enabled: autoScoringEnabled,
          respect_manual_override: respectManualOverride,
          default_date_range: defaultDateRange,
          default_date_basis: defaultDateBasis,
          default_view: defaultView,
          timezone: timezone.trim() || null,
          auto_followups_enabled: autoFollowupsEnabled,
          default_followup_due_minutes: Math.max(5, Number(defaultFollowupDueMinutes) || 1440),
          decay_enabled: decayEnabled,
          hot_to_warm_days: Math.max(1, Number(hotToWarmDays) || 3),
          warm_to_cold_days: Math.max(1, Number(warmToColdDays) || 7),
          decay_skip_if_upcoming_appointment: decaySkipAppointment,
          decay_skip_if_pending_followup: decaySkipFollowup,
          reengagement_alerts_enabled: reengagementAlertsEnabled,
          auto_whatsapp_followups_enabled: autoWhatsappFollowupsEnabled,
          whatsapp_followup_max_attempts: Math.min(10, Math.max(1, Number(waMaxAttempts) || 2)),
          whatsapp_followup_min_interval_hours: Math.max(1, Number(waMinIntervalHours) || 24),
          whatsapp_followup_business_hours_only: waBusinessHoursOnly,
          whatsapp_followup_stop_on_reply: waStopOnReply,
          whatsapp_followup_stop_on_conversion: waStopOnConversion,
          internal_notifications_enabled: internalNotificationsEnabled,
          notify_on_hot_lead: notifyHotLead,
          notify_on_followup_due: notifyFollowupDue,
          notify_on_followup_overdue: notifyFollowupOverdue,
          notify_on_reengagement: notifyReengagement,
          notify_on_no_show: notifyNoShow,
          ai_classification_enabled: aiClassificationEnabled,
          classification_mode: aiClassificationEnabled ? classificationMode : "rule_based",
          ai_analysis_window_minutes: Math.max(1, Number(aiWindowMinutes) || 15),
          ai_suggestion_only: aiSuggestionOnly,
          ai_min_confidence: Math.min(1, Math.max(0, Number(aiMinConfidence) || 0.65)),
          ai_daily_limit: Math.max(1, Number(aiDailyLimit) || 100),
          ai_monthly_limit: Math.max(1, Number(aiMonthlyLimit) || 2000),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.settings) {
        throw new Error(json?.error || "Failed to save Lead Intelligence settings");
      }
      toast.success("Lead Intelligence settings saved");
      onSaved(json.settings);
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[88vh] overflow-y-auto bg-card border-border">
        <DialogHeader>
          <DialogTitle className="text-foreground">
            Lead Intelligence Settings
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2 max-h-[68vh] overflow-y-auto pr-1">
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
            <div>
              <p className="text-sm font-medium text-foreground">
                Enable Smart Lead Intelligence
              </p>
              <p className="text-xs text-muted-foreground">
                Run deterministic rule-based classification on incoming WhatsApp enquiries.
              </p>
            </div>
            <Switch
              checked={isEnabled}
              onCheckedChange={setIsEnabled}
              disabled={!canEdit || saving}
            />
          </div>

          <div className="space-y-3 rounded-lg border border-border p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-primary">
              Automatic Lead Creation &amp; Routing
            </p>
            {!isEnabled && (
              <p className="rounded-md bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                Enable Smart Lead Intelligence above to activate automatic lead creation, classification, and stage movement.
              </p>
            )}
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-foreground">
                  Automatic Deal Creation
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Create a deal automatically for new eligible WhatsApp enquiries.
                </p>
              </div>
              <Switch
                checked={autoCreateDeals}
                onCheckedChange={setAutoCreateDeals}
                disabled={!canEdit || saving || !isEnabled}
              />
            </div>

            {autoCreateDeals && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Target Pipeline</Label>
                  <Select
                    value={autoCreatePipelineId}
                    onValueChange={(v) => {
                      setAutoCreatePipelineId(v ?? "none");
                      setAutoCreateStageId("none");
                    }}
                    disabled={!canEdit || saving}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">First available pipeline</SelectItem>
                      {pipelines.map((p) => (
                        <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Initial Stage</Label>
                  <Select
                    value={autoCreateStageId}
                    onValueChange={(v) => setAutoCreateStageId(v ?? "none")}
                    disabled={!canEdit || saving}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">First stage (automatic)</SelectItem>
                      {allStages
                        .filter((s) =>
                          autoCreatePipelineId === "none"
                            ? true
                            : s.pipeline_id === autoCreatePipelineId,
                        )
                        .map((s) => (
                          <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-4 pt-1">
              <p className="text-xs text-foreground">Automatic Stage Movement</p>
              <Switch
                checked={autoMoveStages}
                onCheckedChange={setAutoMoveStages}
                disabled={!canEdit || saving || !isEnabled}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-foreground">Rule-Based Lead Scoring</p>
              <Switch
                checked={autoScoringEnabled}
                onCheckedChange={setAutoScoringEnabled}
                disabled={!canEdit || saving || !isEnabled}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-foreground">Respect Manual Overrides</p>
              <Switch
                checked={respectManualOverride}
                onCheckedChange={setRespectManualOverride}
                disabled={!canEdit || saving || !isEnabled}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Default Date Range</Label>
            <Select
              value={defaultDateRange}
              onValueChange={(v) => {
                if (v) setDefaultDateRange(v);
              }}
              disabled={!canEdit || saving}
            >
              <SelectTrigger>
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
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Default Date Basis</Label>
            <Select
              value={defaultDateBasis}
              onValueChange={(v) =>
                setDefaultDateBasis(v as LeadIntelligenceSettings["default_date_basis"])
              }
              disabled={!canEdit || saving}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="created_at">Lead Created Date</SelectItem>
                <SelectItem value="last_customer_activity_at">Last Customer Activity</SelectItem>
                <SelectItem value="stage_entered_at">Stage Changed Date</SelectItem>
                <SelectItem value="closed_at">Conversion Date</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Default View</Label>
            <Select
              value={defaultView}
              onValueChange={(v) =>
                setDefaultView(v as LeadIntelligenceSettings["default_view"])
              }
              disabled={!canEdit || saving}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="board">Board View</SelectItem>
                <SelectItem value="list">List View</SelectItem>
                <SelectItem value="analytics">Analytics View</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              Organization Timezone (IANA)
            </Label>
            <Input
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="Asia/Kolkata"
              disabled={!canEdit || saving}
            />
          </div>

          <div className="space-y-2.5 rounded-lg border border-border p-3">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
              L3 Smart Follow-ups & Decay
            </p>
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-foreground">Automatic Rule Follow-ups</p>
              <Switch
                checked={autoFollowupsEnabled}
                onCheckedChange={setAutoFollowupsEnabled}
                disabled={!canEdit || saving || !isEnabled}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <Label className="text-xs text-muted-foreground">Default Follow-up Due (mins)</Label>
              <Input
                type="number"
                min={5}
                value={defaultFollowupDueMinutes}
                onChange={(e) => setDefaultFollowupDueMinutes(e.target.value)}
                disabled={!canEdit || saving}
                className="h-7 w-24 text-xs"
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-foreground">Inactivity Temperature Decay</p>
              <Switch
                checked={decayEnabled}
                onCheckedChange={setDecayEnabled}
                disabled={!canEdit || saving || !isEnabled}
              />
            </div>
            {decayEnabled && (
              <div className="grid grid-cols-2 gap-2 pl-2">
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Hot → Warm (days)</Label>
                  <Input
                    type="number"
                    min={1}
                    value={hotToWarmDays}
                    onChange={(e) => setHotToWarmDays(e.target.value)}
                    className="h-7 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Warm → Cold (days)</Label>
                  <Input
                    type="number"
                    min={1}
                    value={warmToColdDays}
                    onChange={(e) => setWarmToColdDays(e.target.value)}
                    className="h-7 text-xs"
                  />
                </div>
                <label className="col-span-2 flex items-center justify-between text-xs">
                  <span>Skip if upcoming appointment</span>
                  <Switch checked={decaySkipAppointment} onCheckedChange={setDecaySkipAppointment} />
                </label>
                <label className="col-span-2 flex items-center justify-between text-xs">
                  <span>Skip if scheduled follow-up</span>
                  <Switch checked={decaySkipFollowup} onCheckedChange={setDecaySkipFollowup} />
                </label>
              </div>
            )}
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-foreground">Re-engagement Alerts</p>
              <Switch
                checked={reengagementAlertsEnabled}
                onCheckedChange={setReengagementAlertsEnabled}
                disabled={!canEdit || saving || !isEnabled}
              />
            </div>
          </div>

          <div className="space-y-2.5 rounded-lg border border-border p-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-foreground">
                  Automatic WhatsApp Follow-ups
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Disabled by default. Respects 24h window, templates, opt-out & reply stop.
                </p>
              </div>
              <Switch
                checked={autoWhatsappFollowupsEnabled}
                onCheckedChange={setAutoWhatsappFollowupsEnabled}
                disabled={!canEdit || saving || !isEnabled}
              />
            </div>
            {autoWhatsappFollowupsEnabled && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Max Attempts</Label>
                  <Input
                    type="number"
                    min={1}
                    max={10}
                    value={waMaxAttempts}
                    onChange={(e) => setWaMaxAttempts(e.target.value)}
                    className="h-7 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Min Interval (hrs)</Label>
                  <Input
                    type="number"
                    min={1}
                    value={waMinIntervalHours}
                    onChange={(e) => setWaMinIntervalHours(e.target.value)}
                    className="h-7 text-xs"
                  />
                </div>
                <label className="col-span-2 flex items-center justify-between text-xs">
                  <span>Business hours only</span>
                  <Switch checked={waBusinessHoursOnly} onCheckedChange={setWaBusinessHoursOnly} />
                </label>
                <label className="col-span-2 flex items-center justify-between text-xs">
                  <span>Stop on customer reply</span>
                  <Switch checked={waStopOnReply} onCheckedChange={setWaStopOnReply} />
                </label>
                <label className="col-span-2 flex items-center justify-between text-xs">
                  <span>Stop on Won/Lost conversion</span>
                  <Switch checked={waStopOnConversion} onCheckedChange={setWaStopOnConversion} />
                </label>
              </div>
            )}
          </div>

          <div className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs font-medium text-foreground">Internal Lead Notifications</p>
              <Switch
                checked={internalNotificationsEnabled}
                onCheckedChange={setInternalNotificationsEnabled}
                disabled={!canEdit || saving}
              />
            </div>
            {internalNotificationsEnabled && (
              <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                <label className="flex items-center justify-between gap-2">
                  <span>Hot lead</span>
                  <Switch checked={notifyHotLead} onCheckedChange={setNotifyHotLead} />
                </label>
                <label className="flex items-center justify-between gap-2">
                  <span>Follow-up due</span>
                  <Switch checked={notifyFollowupDue} onCheckedChange={setNotifyFollowupDue} />
                </label>
                <label className="flex items-center justify-between gap-2">
                  <span>Overdue</span>
                  <Switch checked={notifyFollowupOverdue} onCheckedChange={setNotifyFollowupOverdue} />
                </label>
                <label className="flex items-center justify-between gap-2">
                  <span>Re-engaged</span>
                  <Switch checked={notifyReengagement} onCheckedChange={setNotifyReengagement} />
                </label>
                <label className="flex items-center justify-between gap-2">
                  <span>No-show</span>
                  <Switch checked={notifyNoShow} onCheckedChange={setNotifyNoShow} />
                </label>
              </div>
            )}
          </div>

          <div className="space-y-2.5 rounded-lg border border-border p-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-foreground">
                  L5 Optional AI Classification
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {aiProviderInfo?.configured
                    ? `Using CRM AI Provider: ${aiProviderInfo.provider} (${aiProviderInfo.model}) · Today: ${aiProviderInfo.dailyUsed}/${aiDailyLimit}`
                    : "No AI provider configured in AI Agents → Setup (Rule-Based continues working)."}
                </p>
              </div>
              <Switch
                checked={aiClassificationEnabled}
                onCheckedChange={(v) => {
                  setAiClassificationEnabled(v);
                  if (v && classificationMode === "rule_based") {
                    setClassificationMode("hybrid");
                  }
                }}
                disabled={!canEdit || saving || !isEnabled}
              />
            </div>

            {aiClassificationEnabled && (
              <div className="space-y-2.5 pt-1">
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Classification Mode</Label>
                  <Select
                    value={classificationMode}
                    onValueChange={(v) =>
                      setClassificationMode(v as "rule_based" | "hybrid" | "full_ai")
                    }
                    disabled={!canEdit || saving}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="rule_based">Rule-Based (Default, 0 AI calls)</SelectItem>
                      <SelectItem value="hybrid">Hybrid (Rules first, AI on ambiguity)</SelectItem>
                      <SelectItem value="full_ai">Full AI (With deterministic guardrails)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Analysis Window (mins)</Label>
                    <Input
                      type="number"
                      min={1}
                      max={1440}
                      value={aiWindowMinutes}
                      onChange={(e) => setAiWindowMinutes(e.target.value)}
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Min Confidence (0–1)</Label>
                    <Input
                      type="number"
                      step="0.05"
                      min={0}
                      max={1}
                      value={aiMinConfidence}
                      onChange={(e) => setAiMinConfidence(e.target.value)}
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Daily AI Limit</Label>
                    <Input
                      type="number"
                      min={1}
                      value={aiDailyLimit}
                      onChange={(e) => setAiDailyLimit(e.target.value)}
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Monthly AI Limit</Label>
                    <Input
                      type="number"
                      min={1}
                      value={aiMonthlyLimit}
                      onChange={(e) => setAiMonthlyLimit(e.target.value)}
                      className="h-7 text-xs"
                    />
                  </div>
                </div>

                <label className="flex items-center justify-between text-xs">
                  <span>Suggestion-only mode (require approval)</span>
                  <Switch checked={aiSuggestionOnly} onCheckedChange={setAiSuggestionOnly} />
                </label>
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          {canEdit && (
            <Button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {saving && <Loader2 className="size-4 animate-spin mr-1.5" />}
              Save Settings
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
