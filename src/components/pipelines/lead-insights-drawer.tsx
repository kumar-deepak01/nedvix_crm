"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type {
  Deal,
  LeadClassificationHistoryItem,
  LeadFollowup,
  LeadFollowupPriority,
  LeadTemperature,
  PipelineStage,
} from "@/types";
import { computeDealAging } from "@/lib/pipelines/aging-and-decay";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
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
import { LeadTemperatureBadge, LeadScoreBadge } from "./lead-temperature-badge";
import { CreatePaymentLinkDialog } from "@/components/integrations/create-payment-link-dialog";
import { formatCurrency } from "@/lib/currency";
import { useAuth } from "@/hooks/use-auth";
import { toast } from "sonner";
import {
  Clock,
  CreditCard,
  ExternalLink,
  Loader2,
  Pencil,
  ShieldCheck,
  Sparkles,
  User,
} from "lucide-react";

interface LeadInsightsDrawerProps {
  deal: Deal | null;
  stages: PipelineStage[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDealUpdated: (deal: Deal) => void;
  onEditDeal: (deal: Deal) => void;
  canWrite: boolean;
}

function formatDurationSince(iso?: string | null): string {
  if (!iso) return "—";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "Just now";
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return `${Math.max(1, Math.floor(ms / 60_000))}m`;
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

export function LeadInsightsDrawer({
  deal,
  stages,
  open,
  onOpenChange,
  onDealUpdated,
  onEditDeal,
  canWrite,
}: LeadInsightsDrawerProps) {
  const { defaultCurrency } = useAuth();
  const [temperature, setTemperature] = useState<LeadTemperature>("unclassified");
  const [scoreInput, setScoreInput] = useState<string>("");
  const [stageId, setStageId] = useState<string>("");
  const [reason, setReason] = useState<string>("");
  const [manualOverride, setManualOverride] = useState<boolean>(false);
  const [saving, setSaving] = useState(false);

  const [history, setHistory] = useState<LeadClassificationHistoryItem[]>([]);
  const [timeline, setTimeline] = useState<
    Array<{
      id: string;
      kind: string;
      title: string;
      description: string | null;
      source: string;
      actorName: string | null;
      timestamp: string;
    }>
  >([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [followups, setFollowups] = useState<LeadFollowup[]>([]);
  const [fuTitle, setFuTitle] = useState("");
  const [fuDueAt, setFuDueAt] = useState("");
  const [fuPriority, setFuPriority] = useState<LeadFollowupPriority>("medium");
  const [creatingFu, setCreatingFu] = useState(false);
  const [analyzingAi, setAnalyzingAi] = useState(false);
  const [decidingSuggestion, setDecidingSuggestion] = useState(false);
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false);

  useEffect(() => {
    if (!deal || !open) return;
    setTemperature(deal.lead_temperature ?? "unclassified");
    setScoreInput(
      typeof deal.lead_score === "number" ? String(deal.lead_score) : "",
    );
    setStageId(deal.stage_id);
    setReason(deal.classification_reason ?? "");
    setManualOverride(Boolean(deal.manual_override));

    setLoadingHistory(true);
    Promise.all([
      fetch(`/api/pipelines/leads/${encodeURIComponent(deal.id)}/history`).then((r) =>
        r.ok ? r.json() : null,
      ),
      fetch(`/api/pipelines/followups?dealId=${encodeURIComponent(deal.id)}`).then((r) =>
        r.ok ? r.json() : null,
      ),
    ])
      .then(([histData, fuData]) => {
        setHistory(histData?.history ?? []);
        setTimeline(histData?.timeline ?? []);
        setFollowups(fuData?.followups ?? []);
      })
      .catch(() => {})
      .finally(() => setLoadingHistory(false));
  }, [deal, open]);

  if (!deal) return null;

  const currentStage = stages.find((s) => s.id === deal.stage_id);
  const stageMap = new Map(stages.map((s) => [s.id, s.name]));
  const aging = computeDealAging(deal, currentStage);

  async function refreshDealFollowups() {
    if (!deal) return;
    const res = await fetch(`/api/pipelines/followups?dealId=${encodeURIComponent(deal.id)}`);
    if (res.ok) {
      const json = await res.json();
      setFollowups(json.followups ?? []);
    }
  }

  async function handleCreateFollowup() {
    if (!deal || !fuTitle.trim() || !fuDueAt || creatingFu) return;
    const dt = new Date(fuDueAt);
    if (Number.isNaN(dt.getTime())) {
      toast.error("Select a valid due date & time");
      return;
    }
    setCreatingFu(true);
    try {
      const res = await fetch("/api/pipelines/followups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deal_id: deal.id,
          title: fuTitle.trim(),
          due_at: dt.toISOString(),
          priority: fuPriority,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to create follow-up");
        return;
      }
      if (json.duplicate) {
        toast.info("A matching pending follow-up already exists for this lead");
      } else {
        toast.success("Follow-up scheduled");
      }
      setFuTitle("");
      setFuDueAt("");
      await refreshDealFollowups();
    } finally {
      setCreatingFu(false);
    }
  }

  async function handleFollowupAction(id: string, action: "complete" | "cancel") {
    const res = await fetch(`/api/pipelines/followups/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (res.ok) {
      toast.success(action === "complete" ? "Follow-up completed" : "Follow-up cancelled");
      await refreshDealFollowups();
    }
  }

  async function handleAnalyzeAi() {
    if (!deal || !canWrite || analyzingAi) return;
    setAnalyzingAi(true);
    try {
      const res = await fetch(`/api/pipelines/leads/${encodeURIComponent(deal.id)}/analyze`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "AI analysis failed");
        return;
      }
      if (json.status === "skipped") {
        toast.info(`AI analysis skipped: ${json.reason}`);
      } else if (json.status === "failed") {
        toast.error(`AI analysis failed: ${json.reason}`);
      } else {
        toast.success(
          json.status === "suggested"
            ? "AI suggestion ready for review"
            : "AI classification applied",
        );
      }
      if (json.deal) onDealUpdated(json.deal);
    } finally {
      setAnalyzingAi(false);
    }
  }

  async function handleSuggestionDecision(decision: "accept" | "reject") {
    if (!deal || !canWrite || decidingSuggestion) return;
    setDecidingSuggestion(true);
    try {
      const res = await fetch(`/api/pipelines/leads/${encodeURIComponent(deal.id)}/suggestion`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        toast.error(j?.error || "Failed to process suggestion");
        return;
      }
      toast.success(decision === "accept" ? "AI suggestion accepted" : "AI suggestion rejected");
      onDealUpdated({
        ...deal,
        ...(decision === "accept" && deal.ai_pending_suggestion
          ? {
              lead_temperature: deal.ai_pending_suggestion.temperature,
              lead_score: deal.ai_pending_suggestion.score,
              classification_source: "ai",
              classification_reason: deal.ai_pending_suggestion.reason,
            }
          : {}),
        ai_pending_suggestion: null,
        ai_analysis_status: "completed",
      });
    } finally {
      setDecidingSuggestion(false);
    }
  }

  async function handleSaveManualClassification() {
    if (!deal || !canWrite || saving) return;
    let parsedScore: number | null = null;
    if (scoreInput.trim() !== "") {
      const n = Number(scoreInput);
      if (!Number.isInteger(n) || n < 0 || n > 100) {
        toast.error("Lead score must be an integer between 0 and 100 (or blank for Unscored).");
        return;
      }
      parsedScore = n;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/pipelines/leads/${encodeURIComponent(deal.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lead_temperature: temperature,
          lead_score: parsedScore,
          stage_id: stageId || deal.stage_id,
          classification_reason: reason.trim() || null,
          manual_override: manualOverride,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.deal) {
        throw new Error(json?.error || "Failed to update classification");
      }
      toast.success("Lead classification updated");
      onDealUpdated(json.deal);
      const histRes = await fetch(
        `/api/pipelines/leads/${encodeURIComponent(deal.id)}/history`,
      );
      if (histRes.ok) {
        const hJson = await histRes.json();
        setHistory(hJson.history ?? []);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-lg overflow-y-auto bg-card border-border">
        <SheetHeader className="border-b border-border pb-3">
          <div className="flex items-start justify-between gap-2 pr-6">
            <div>
              <SheetTitle className="text-base font-semibold text-foreground">
                {deal.contact?.name || deal.title}
              </SheetTitle>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {deal.title} ·{" "}
                {formatCurrency(
                  Number(deal.value || 0),
                  deal.currency || defaultCurrency,
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <LeadTemperatureBadge temperature={deal.lead_temperature} />
              <LeadScoreBadge score={deal.lead_score} />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {deal.conversation_id && (
              <Link href={`/inbox?c=${encodeURIComponent(deal.conversation_id)}`}>
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs">
                  <ExternalLink className="size-3 mr-1" />
                  Open Conversation
                </Button>
              </Link>
            )}
            {canWrite && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => onEditDeal(deal)}
              >
                <Pencil className="size-3 mr-1" />
                Edit Deal
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => setPaymentDialogOpen(true)}
            >
              <CreditCard className="size-3 mr-1" />
              Payment Link
            </Button>
          </div>
          <CreatePaymentLinkDialog
            open={paymentDialogOpen}
            onOpenChange={setPaymentDialogOpen}
            contactId={deal.contact_id}
            contactName={deal.contact?.name ?? null}
            contactPhone={deal.contact?.phone ?? null}
            contactEmail={deal.contact?.email ?? null}
            dealId={deal.id}
            conversationId={deal.conversation_id}
            defaultAmount={Number(deal.value || 1000) || 1000}
            defaultDescription={deal.title}
          />
        </SheetHeader>

        <div className="space-y-5 py-4 px-1">
          {/* Metadata Grid */}
          <div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <div>
              <p className="text-muted-foreground">Phone</p>
              <p className="font-medium text-foreground tabular-nums">
                {deal.contact?.phone || "—"}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Current Stage</p>
              <p className="font-medium text-foreground">
                {currentStage?.name || "—"}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Assigned Agent</p>
              <p className="font-medium text-foreground inline-flex items-center gap-1">
                <User className="size-3 text-muted-foreground" />
                {deal.assignee?.full_name || "Unassigned"}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Lead Source</p>
              <p className="font-medium text-foreground capitalize">
                {deal.source || "manual"}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Stage Duration</p>
              <p className="font-medium text-foreground inline-flex items-center gap-1">
                <Clock className="size-3 text-muted-foreground" />
                {formatDurationSince(deal.stage_entered_at ?? deal.created_at)}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Classification Method</p>
              <p className="font-medium text-foreground capitalize">
                {deal.classification_source || "unclassified"}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Lead Created</p>
              <p className="font-medium text-foreground">
                {formatTimestamp(deal.created_at)}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Last Customer Activity</p>
              <p className="font-medium text-foreground">
                {formatTimestamp(deal.last_customer_activity_at)}
              </p>
            </div>
            {deal.matched_rule_name && (
              <div className="col-span-2">
                <p className="text-muted-foreground">Matched Rule</p>
                <p className="font-medium text-foreground">{deal.matched_rule_name}</p>
              </div>
            )}
            <div className="col-span-2 flex flex-wrap items-center gap-2 pt-1">
              <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                Age: {aging.daysSinceCreated}d
              </span>
              <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                Stage: {aging.hoursInStage}h
              </span>
              {aging.slaBreached && (
                <span className="rounded-md bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-500">
                  Stage SLA Breached
                </span>
              )}
              {aging.isStale && (
                <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  Inactive {aging.daysSinceCustomerActivity ?? aging.daysSinceCreated}d
                </span>
              )}
            </div>
          </div>

          {/* L5 AI Lead Analysis & Suggestion */}
          <div className="space-y-2.5 rounded-lg border border-border p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className="size-4 text-primary" />
                <h4 className="text-sm font-medium text-foreground">AI Lead Analysis</h4>
              </div>
              {canWrite && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 text-xs"
                  disabled={analyzingAi}
                  onClick={handleAnalyzeAi}
                >
                  {analyzingAi && <Loader2 className="size-3 animate-spin" />}
                  Analyze with AI
                </Button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <p className="text-muted-foreground">Status</p>
                <p className="font-medium capitalize text-foreground">
                  {(deal.ai_analysis_status ?? "not_analyzed").replace(/_/g, " ")}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Last Analyzed</p>
                <p className="font-medium text-foreground">
                  {formatTimestamp(deal.ai_last_analyzed_at)}
                </p>
              </div>
            </div>

            {deal.ai_intent_summary && (
              <div className="text-xs space-y-1">
                <p className="text-muted-foreground">Intent Summary</p>
                <p className="text-foreground">{deal.ai_intent_summary}</p>
              </div>
            )}
            {deal.ai_suggested_action && (
              <div className="text-xs space-y-1">
                <p className="text-muted-foreground">Suggested Next Action</p>
                <p className="text-foreground">{deal.ai_suggested_action}</p>
              </div>
            )}
            {Array.isArray(deal.ai_evidence) && deal.ai_evidence.length > 0 && (
              <div className="text-xs space-y-1">
                <p className="text-muted-foreground">Evidence</p>
                <ul className="list-disc pl-4 text-foreground space-y-0.5">
                  {deal.ai_evidence.map((ev, idx) => (
                    <li key={idx}>{ev}</li>
                  ))}
                </ul>
              </div>
            )}

            {deal.ai_pending_suggestion && (
              <div className="rounded-md border border-primary/40 bg-primary/5 p-2.5 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-primary">AI Suggestion Awaiting Review</span>
                  <span className="text-[11px] text-muted-foreground">
                    Confidence: {Math.round(deal.ai_pending_suggestion.confidence * 100)}%
                  </span>
                </div>
                <p className="text-foreground">
                  Temp: <strong className="uppercase">{deal.ai_pending_suggestion.temperature}</strong> · Score:{" "}
                  <strong>{deal.ai_pending_suggestion.score}</strong>
                </p>
                <p className="text-muted-foreground">{deal.ai_pending_suggestion.reason}</p>
                {canWrite && (
                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      disabled={decidingSuggestion}
                      onClick={() => handleSuggestionDecision("accept")}
                    >
                      Accept Suggestion
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={decidingSuggestion}
                      onClick={() => handleSuggestionDecision("reject")}
                    >
                      Reject
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Follow-ups for this deal */}
          <div className="space-y-2.5 rounded-lg border border-border p-3">
            <h4 className="text-sm font-medium text-foreground">
              Follow-ups ({followups.filter((f) => f.status === "pending").length} pending)
            </h4>
            {canWrite && (
              <div className="space-y-2 rounded-md bg-muted/40 p-2">
                <Input
                  value={fuTitle}
                  onChange={(e) => setFuTitle(e.target.value)}
                  placeholder="New follow-up title (e.g. Call back with fee details)"
                  className="h-8 text-xs"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    type="datetime-local"
                    value={fuDueAt}
                    onChange={(e) => setFuDueAt(e.target.value)}
                    className="h-8 flex-1 min-w-[160px] text-xs"
                  />
                  <Select
                    value={fuPriority}
                    onValueChange={(v) => setFuPriority(v as LeadFollowupPriority)}
                  >
                    <SelectTrigger className="h-8 w-[100px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="urgent">Urgent</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button
                    size="sm"
                    className="h-8 text-xs"
                    disabled={creatingFu || !fuTitle.trim() || !fuDueAt}
                    onClick={handleCreateFollowup}
                  >
                    Add
                  </Button>
                </div>
              </div>
            )}
            {followups.length === 0 ? (
              <p className="text-xs text-muted-foreground">No follow-ups scheduled yet.</p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {followups.map((fu) => (
                  <div
                    key={fu.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-foreground truncate">
                        {fu.title}{" "}
                        <span className="text-[10px] uppercase text-muted-foreground">
                          [{fu.status}]
                        </span>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Due {new Date(fu.due_at).toLocaleString()} · {fu.priority}
                      </p>
                    </div>
                    {canWrite && fu.status === "pending" && (
                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-[11px] text-emerald-600"
                          onClick={() => handleFollowupAction(fu.id, "complete")}
                        >
                          Done
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-[11px] text-red-500"
                          onClick={() => handleFollowupAction(fu.id, "cancel")}
                        >
                          Cancel
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Manual Classification Controls */}
          <div className="space-y-3 rounded-lg border border-border p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <ShieldCheck className="size-4 text-primary" />
                <h4 className="text-sm font-medium text-foreground">
                  Manual Classification & Override
                </h4>
              </div>
              <div className="flex items-center gap-2">
                <Label htmlFor="manual-override-switch" className="text-xs text-muted-foreground">
                  Lock Override
                </Label>
                <Switch
                  id="manual-override-switch"
                  checked={manualOverride}
                  onCheckedChange={setManualOverride}
                  disabled={!canWrite || saving}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Temperature</Label>
                <Select
                  value={temperature}
                  onValueChange={(v) => setTemperature(v as LeadTemperature)}
                  disabled={!canWrite || saving}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hot">Hot</SelectItem>
                    <SelectItem value="warm">Warm</SelectItem>
                    <SelectItem value="cold">Cold</SelectItem>
                    <SelectItem value="unclassified">Unclassified</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Score (0–100)</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  placeholder="Unscored"
                  value={scoreInput}
                  onChange={(e) => setScoreInput(e.target.value)}
                  disabled={!canWrite || saving}
                  className="h-8 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Pipeline Stage</Label>
              <Select
                value={stageId}
                onValueChange={(v) => {
                  if (v) setStageId(v);
                }}
                disabled={!canWrite || saving}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {stages.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Classification Reason</Label>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Verified pricing inquiry on WhatsApp"
                disabled={!canWrite || saving}
                className="h-8 text-xs"
              />
            </div>

            {canWrite && (
              <Button
                type="button"
                size="sm"
                onClick={handleSaveManualClassification}
                disabled={saving}
                className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {saving && <Loader2 className="size-3.5 animate-spin mr-1.5" />}
                Save Classification
              </Button>
            )}
          </div>

          {/* Customer Journey Timeline */}
          <div className="space-y-2">
            <h4 className="text-sm font-medium text-foreground">
              Customer Journey Timeline ({timeline.length})
            </h4>
            {loadingHistory ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground py-3">
                <Loader2 className="size-3.5 animate-spin" />
                Loading timeline...
              </div>
            ) : timeline.length === 0 ? (
              <p className="text-xs text-muted-foreground rounded-lg border border-dashed border-border p-3">
                No journey events recorded yet.
              </p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {timeline.map((ev) => (
                  <div
                    key={ev.id}
                    className="rounded-lg border border-border/70 bg-muted/20 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{ev.title}</span>
                      <span className="text-[11px] text-muted-foreground shrink-0">
                        {formatTimestamp(ev.timestamp)}
                      </span>
                    </div>
                    {ev.description && (
                      <p className="mt-1 text-muted-foreground">{ev.description}</p>
                    )}
                    <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                      <span className="capitalize">Source: {ev.source}</span>
                      {ev.actorName && <span>· By: {ev.actorName}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Classification & Stage Movement History */}
          <div className="space-y-2">
            <h4 className="text-sm font-medium text-foreground">
              Classification & Stage History
            </h4>
            {loadingHistory ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground py-3">
                <Loader2 className="size-3.5 animate-spin" />
                Loading history...
              </div>
            ) : history.length === 0 ? (
              <p className="text-xs text-muted-foreground rounded-lg border border-dashed border-border p-3">
                No classification or stage transitions recorded yet.
              </p>
            ) : (
              <div className="space-y-2">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-border/70 bg-muted/20 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium capitalize text-foreground">
                        {item.event_type.replace(/_/g, " ")}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {formatTimestamp(item.created_at)}
                      </span>
                    </div>
                    {item.reason && (
                      <p className="mt-1 text-muted-foreground">{item.reason}</p>
                    )}
                    <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                      {item.previous_temperature !== item.new_temperature && (
                        <span>
                          Temp: {item.previous_temperature ?? "—"} →{" "}
                          {item.new_temperature ?? "—"}
                        </span>
                      )}
                      {item.previous_score !== item.new_score && (
                        <span>
                          Score: {item.previous_score ?? "Unscored"} →{" "}
                          {item.new_score ?? "Unscored"}
                        </span>
                      )}
                      {item.previous_stage_id !== item.new_stage_id && (
                        <span>
                          Stage:{" "}
                          {stageMap.get(item.previous_stage_id ?? "") ?? "—"} →{" "}
                          {stageMap.get(item.new_stage_id ?? "") ?? "—"}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
