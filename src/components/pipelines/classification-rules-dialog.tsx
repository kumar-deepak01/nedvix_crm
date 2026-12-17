"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  LeadFollowupPriority,
  LeadIntelligenceRule,
  LeadRuleTriggerEvent,
  LeadTemperature,
  PipelineStage,
} from "@/types";
import { createClient } from "@/lib/supabase/client";
import { INDUSTRY_RULE_TEMPLATES } from "@/lib/pipelines/rule-templates";
import {
  buildRuleSummary,
  durationPartsToMinutes,
  formatDurationLabel,
  getTriggerEventMeta,
  minutesToDurationParts,
  TRIGGER_EVENT_OPTIONS,
  type DurationUnit,
} from "@/lib/pipelines/pipeline-templates";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
  ArrowDown,
  ArrowUp,
  Bell,
  ChevronDown,
  ChevronRight,
  Copy,
  FlaskConical,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { LeadTemperatureBadge, LeadScoreBadge } from "./lead-temperature-badge";

interface ClassificationRulesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pipelineId: string;
  stages: PipelineStage[];
  canEdit: boolean;
}

interface ChipInputProps {
  label: string;
  helper?: string;
  placeholder: string;
  values: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}

function KeywordChipInput({
  label,
  helper,
  placeholder,
  values,
  onChange,
  disabled,
}: ChipInputProps) {
  const [draft, setDraft] = useState("");

  function commitDraft(raw: string) {
    const parts = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const existingLower = new Set(values.map((v) => v.toLowerCase()));
    const next = [...values];
    for (const p of parts) {
      if (!existingLower.has(p.toLowerCase())) {
        existingLower.add(p.toLowerCase());
        next.push(p);
      }
    }
    onChange(next);
    setDraft("");
  }

  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium text-foreground">{label}</Label>
      {helper && <p className="text-[11px] text-muted-foreground">{helper}</p>}
      <div className="flex gap-2">
        <Input
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              commitDraft(draft);
            }
          }}
          placeholder={placeholder}
          className="h-8 text-xs"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || !draft.trim()}
          onClick={() => commitDraft(draft)}
          className="h-8 shrink-0 text-xs"
        >
          Add
        </Button>
      </div>
      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {values.map((chip) => (
            <span
              key={chip}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-xs text-foreground"
            >
              <span>{chip}</span>
              {!disabled && (
                <button
                  type="button"
                  aria-label={`Remove ${chip}`}
                  onClick={() => onChange(values.filter((v) => v !== chip))}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

interface SimResultState {
  resultingTemperature: LeadTemperature;
  resultingScore: number | null;
  proposedStageId: string | null;
  explanation: string;
  matchedRules: Array<{ ruleName: string; priority: number; matchedTerms: string[] }>;
  excludedRules: Array<{ ruleName: string; priority: number; reason: string }>;
  followups?: Array<{
    ruleName: string;
    title: string;
    delayMinutes: number;
    priority: string;
  }>;
  notifications?: Array<{
    ruleName: string;
    notifyAssignedAgent: boolean;
    notifyAdmins: boolean;
  }>;
  whatsappFollowups?: Array<{
    ruleName: string;
    delayMinutes: number;
    templateName: string | null;
    messageText: string | null;
  }>;
}

export function ClassificationRulesDialog({
  open,
  onOpenChange,
  pipelineId,
  stages,
  canEdit,
}: ClassificationRulesDialogProps) {
  const supabase = useMemo(() => createClient(), []);
  const [rules, setRules] = useState<LeadIntelligenceRule[]>([]);
  const [flows, setFlows] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState("rules");

  // Editor state (Simple + Advanced preserved)
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState<string | null>(null);
  const [triggerEvent, setTriggerEvent] = useState<LeadRuleTriggerEvent>("customer_message");
  const [conditionLogic, setConditionLogic] = useState<"AND" | "OR">("OR");
  const [keywords, setKeywords] = useState<string[]>([]);
  const [exactPhrases, setExactPhrases] = useState<string[]>([]);
  const [excludedKeywords, setExcludedKeywords] = useState<string[]>([]);
  const [flowIdInput, setFlowIdInput] = useState("");
  const [nodeKeyInput, setNodeKeyInput] = useState("");
  const [replyIdInput, setReplyIdInput] = useState("");
  const [wholeWord, setWholeWord] = useState(true);
  const [isGreetingRule, setIsGreetingRule] = useState(false);
  const [setTemp, setSetTemp] = useState<LeadTemperature | "none">("warm");
  const [scoreDelta, setScoreDelta] = useState("15");
  const [moveStageId, setMoveStageId] = useState<string>("none");

  // Section 4: Follow-ups & Notifications
  const [followupEnabled, setFollowupEnabled] = useState(false);
  const [createFollowupTitle, setCreateFollowupTitle] = useState("");
  const [followupDurationVal, setFollowupDurationVal] = useState("1");
  const [followupDurationUnit, setFollowupDurationUnit] = useState<DurationUnit>("hours");
  const [createFollowupPriority, setCreateFollowupPriority] =
    useState<LeadFollowupPriority>("medium");
  const [notifyAssignedAgent, setNotifyAssignedAgent] = useState(false);
  const [notifyAdmins, setNotifyAdmins] = useState(false);
  const [waFollowupEnabled, setWaFollowupEnabled] = useState(false);
  const [waTemplateName, setWaTemplateName] = useState("");
  const [waMessageText, setWaMessageText] = useState("");
  const [waDelayMins, setWaDelayMins] = useState("60");

  // Advanced Settings (collapsed by default)
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [priority, setPriority] = useState("50");
  const [stopOnMatch, setStopOnMatch] = useState(true);
  const [savingRule, setSavingRule] = useState(false);

  // Template import state
  const [selectedTemplateId, setSelectedTemplateId] = useState(INDUSTRY_RULE_TEMPLATES[0].id);
  const [hotStageId, setHotStageId] = useState<string>("none");
  const [warmStageId, setWarmStageId] = useState<string>("none");
  const [coldStageId, setColdStageId] = useState<string>("none");
  const [importingTemplate, setImportingTemplate] = useState(false);

  // Simulator state
  const [simEvent, setSimEvent] = useState<LeadRuleTriggerEvent>("customer_message");
  const [simMessage, setSimMessage] = useState("Hi, I want to book a demo and know the price");
  const [simTemp, setSimTemp] = useState<LeadTemperature>("unclassified");
  const [simScore, setSimScore] = useState("");
  const [simStageId, setSimStageId] = useState<string>("none");
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<SimResultState | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const [rulesRes, flowsRes] = await Promise.all([
        fetch("/api/pipelines/rules"),
        supabase.from("flows").select("id, name").order("name"),
      ]);
      if (rulesRes.ok) {
        const json = await rulesRes.json();
        setRules(json.rules ?? []);
      }
      if (!flowsRes.error && flowsRes.data) {
        setFlows(flowsRes.data as Array<{ id: string; name: string }>);
      }
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => {
    if (open) {
      loadRules();
    }
  }, [open, loadRules]);

  function resetEditor() {
    setEditingRuleId(null);
    setName("");
    setDescription(null);
    setTriggerEvent("customer_message");
    setConditionLogic("OR");
    setKeywords([]);
    setExactPhrases([]);
    setExcludedKeywords([]);
    setFlowIdInput("");
    setNodeKeyInput("");
    setReplyIdInput("");
    setWholeWord(true);
    setIsGreetingRule(false);
    setSetTemp("warm");
    setScoreDelta("15");
    setMoveStageId("none");
    setFollowupEnabled(false);
    setCreateFollowupTitle("");
    setFollowupDurationVal("1");
    setFollowupDurationUnit("hours");
    setCreateFollowupPriority("medium");
    setNotifyAssignedAgent(false);
    setNotifyAdmins(false);
    setWaFollowupEnabled(false);
    setWaTemplateName("");
    setWaMessageText("");
    setWaDelayMins("60");
    setPriority("50");
    setStopOnMatch(true);
    setAdvancedOpen(false);
  }

  function startEdit(rule: LeadIntelligenceRule) {
    setEditingRuleId(rule.id);
    setName(rule.name);
    setDescription(rule.description ?? null);
    setTriggerEvent(rule.trigger_event);
    setConditionLogic(rule.condition_logic);
    setKeywords(rule.conditions.keywords ?? []);
    setExactPhrases(rule.conditions.exact_phrases ?? []);
    setExcludedKeywords(rule.conditions.excluded_keywords ?? []);
    setWholeWord(rule.conditions.whole_word !== false);
    setIsGreetingRule(Boolean(rule.is_greeting_rule));
    setSetTemp(rule.actions.set_temperature ?? "none");
    setScoreDelta(
      typeof rule.actions.score_delta === "number" ? String(rule.actions.score_delta) : "",
    );
    setMoveStageId(rule.actions.move_stage_id ?? "none");
    setFlowIdInput(rule.conditions.flow_id ?? "");
    setNodeKeyInput(rule.conditions.node_key ?? "");
    setReplyIdInput(rule.conditions.reply_id ?? "");

    const hasFollowup = Boolean(rule.actions.create_followup?.title);
    setFollowupEnabled(hasFollowup);
    setCreateFollowupTitle(rule.actions.create_followup?.title ?? "");
    const parts = minutesToDurationParts(rule.actions.create_followup?.delay_minutes ?? 60);
    setFollowupDurationVal(String(parts.value));
    setFollowupDurationUnit(parts.unit);
    setCreateFollowupPriority(rule.actions.create_followup?.priority ?? "medium");

    setNotifyAssignedAgent(Boolean(rule.actions.notify_assigned_agent));
    setNotifyAdmins(Boolean(rule.actions.notify_admins));

    const hasWa = Boolean(
      rule.actions.send_whatsapp_followup?.template_name ||
        rule.actions.send_whatsapp_followup?.message_text,
    );
    setWaFollowupEnabled(hasWa);
    setWaTemplateName(rule.actions.send_whatsapp_followup?.template_name ?? "");
    setWaMessageText(rule.actions.send_whatsapp_followup?.message_text ?? "");
    setWaDelayMins(String(rule.actions.send_whatsapp_followup?.delay_minutes ?? 60));

    setPriority(String(rule.priority));
    setStopOnMatch(rule.stop_on_match);
    setAdvancedOpen(false);
    setActiveTab("editor");
  }

  const eventMeta = getTriggerEventMeta(triggerEvent);
  const followupDelayMinutes = followupEnabled
    ? durationPartsToMinutes(Number(followupDurationVal) || 0, followupDurationUnit)
    : 0;

  const stageMap = new Map(stages.map((s) => [s.id, s.name]));
  const ruleSummary = buildRuleSummary({
    triggerEvent,
    keywords,
    exactPhrases,
    excludedKeywords,
    conditionLogic,
    temperature: setTemp,
    scoreDelta,
    stageName: moveStageId !== "none" ? (stageMap.get(moveStageId) ?? null) : null,
    followupTitle: followupEnabled ? createFollowupTitle : "",
    followupDelayMinutes,
    notifyAssignedAgent,
    notifyAdmins,
    waEnabled: waFollowupEnabled && Boolean(waTemplateName.trim() || waMessageText.trim()),
  });

  async function handleSaveRule() {
    if (!canEdit || savingRule) return;
    if (!name.trim()) {
      toast.error("Rule name is required");
      return;
    }
    const isMessageTrigger =
      triggerEvent === "customer_message" || triggerEvent === "new_enquiry";
    if (isMessageTrigger && keywords.length === 0 && exactPhrases.length === 0) {
      toast.error("Add at least one keyword or exact phrase for message rules");
      return;
    }

    const parsedPriority = Math.max(1, Number(priority) || 100);
    const parsedDelta = scoreDelta.trim() === "" ? null : Number(scoreDelta);

    const payload = {
      name: name.trim(),
      description,
      trigger_event: triggerEvent,
      condition_logic: conditionLogic,
      conditions: {
        keywords,
        exact_phrases: exactPhrases,
        excluded_keywords: excludedKeywords,
        whole_word: wholeWord,
        ...(flowIdInput.trim() && flowIdInput !== "none" ? { flow_id: flowIdInput.trim() } : {}),
        ...(nodeKeyInput.trim() ? { node_key: nodeKeyInput.trim() } : {}),
        ...(replyIdInput.trim() ? { reply_id: replyIdInput.trim() } : {}),
      },
      actions: {
        ...(setTemp !== "none" ? { set_temperature: setTemp } : {}),
        ...(parsedDelta !== null && Number.isFinite(parsedDelta)
          ? { score_delta: Math.round(parsedDelta) }
          : {}),
        move_stage_id: moveStageId !== "none" ? moveStageId : null,
        ...(followupEnabled && createFollowupTitle.trim()
          ? {
              create_followup: {
                title: createFollowupTitle.trim(),
                delay_minutes: followupDelayMinutes,
                priority: createFollowupPriority,
              },
            }
          : {}),
        notify_assigned_agent: notifyAssignedAgent,
        notify_admins: notifyAdmins,
        ...(waFollowupEnabled && (waTemplateName.trim() || waMessageText.trim())
          ? {
              send_whatsapp_followup: {
                delay_minutes: Math.max(0, Number(waDelayMins) || 0),
                template_name: waTemplateName.trim() || null,
                message_text: waMessageText.trim() || null,
              },
            }
          : {}),
      },
      priority: parsedPriority,
      stop_on_match: stopOnMatch,
      is_greeting_rule: isGreetingRule,
    };

    setSavingRule(true);
    try {
      const url = editingRuleId
        ? `/api/pipelines/rules/${encodeURIComponent(editingRuleId)}`
        : "/api/pipelines/rules";
      const res = await fetch(url, {
        method: editingRuleId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Failed to save rule");
      toast.success(editingRuleId ? "Rule updated" : "Rule created");
      resetEditor();
      await loadRules();
      setActiveTab("rules");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save rule");
    } finally {
      setSavingRule(false);
    }
  }

  async function handleToggleActive(rule: LeadIntelligenceRule, next: boolean) {
    if (!canEdit) return;
    const res = await fetch(`/api/pipelines/rules/${encodeURIComponent(rule.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_active: next }),
    });
    if (res.ok) {
      setRules((prev) =>
        prev.map((r) => (r.id === rule.id ? { ...r, is_active: next } : r)),
      );
    }
  }

  async function handleDuplicate(rule: LeadIntelligenceRule) {
    if (!canEdit) return;
    const res = await fetch("/api/pipelines/rules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${rule.name} (Copy)`,
        description: rule.description,
        trigger_event: rule.trigger_event,
        condition_logic: rule.condition_logic,
        conditions: rule.conditions,
        actions: rule.actions,
        priority: rule.priority + 1,
        stop_on_match: rule.stop_on_match,
        is_active: false,
        is_greeting_rule: rule.is_greeting_rule,
      }),
    });
    if (res.ok) {
      toast.success("Rule duplicated");
      loadRules();
    }
  }

  async function handleDelete(ruleId: string) {
    if (!canEdit) return;
    const res = await fetch(`/api/pipelines/rules/${encodeURIComponent(ruleId)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      toast.success("Rule deleted");
      setRules((prev) => prev.filter((r) => r.id !== ruleId));
    }
  }

  async function handleNudgePriority(rule: LeadIntelligenceRule, delta: number) {
    if (!canEdit) return;
    const nextPriority = Math.max(1, rule.priority + delta);
    const res = await fetch(`/api/pipelines/rules/${encodeURIComponent(rule.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ priority: nextPriority }),
    });
    if (res.ok) loadRules();
  }

  async function handleImportTemplate() {
    if (!canEdit || importingTemplate) return;
    setImportingTemplate(true);
    try {
      const res = await fetch("/api/pipelines/rules/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          templateId: selectedTemplateId,
          hotStageId: hotStageId !== "none" ? hotStageId : null,
          warmStageId: warmStageId !== "none" ? warmStageId : null,
          coldStageId: coldStageId !== "none" ? coldStageId : null,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Failed to import template");
      toast.success(`Imported ${(json.rules ?? []).length} editable rules`);
      await loadRules();
      setActiveTab("rules");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to import");
    } finally {
      setImportingTemplate(false);
    }
  }

  async function handleRunSimulation() {
    setSimRunning(true);
    try {
      const parsedScore =
        simScore.trim() === "" ? null : Math.min(100, Math.max(0, Number(simScore) || 0));
      const res = await fetch("/api/pipelines/rules/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messageText: simMessage,
          triggerEvent: simEvent,
          pipelineId: pipelineId || undefined,
          stageId: simStageId !== "none" ? simStageId : null,
          temperature: simTemp,
          score: parsedScore,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Simulation failed");
      setSimResult(json.simulation);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Simulation failed");
    } finally {
      setSimRunning(false);
    }
  }

  const filteredRules = rules.filter((r) =>
    !search.trim()
      ? true
      : r.name.toLowerCase().includes(search.toLowerCase()) ||
        (r.conditions.keywords ?? []).some((k) =>
          k.toLowerCase().includes(search.toLowerCase()),
        ),
  );

  const showConditionsSection =
    eventMeta.supportsKeywords ||
    keywords.length > 0 ||
    exactPhrases.length > 0 ||
    excludedKeywords.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[88vh] flex flex-col overflow-hidden bg-card border-border p-0">
        <DialogHeader className="px-6 pt-5 pb-3 border-b border-border shrink-0">
          <DialogTitle className="text-foreground">
            Classification Rules & Simulator
          </DialogTitle>
        </DialogHeader>

        <Tabs
          value={activeTab}
          onValueChange={setActiveTab}
          className="flex flex-col flex-1 min-h-0"
        >
          <div className="px-6 pt-3 shrink-0">
            <TabsList className="grid w-full grid-cols-4">
              <TabsTrigger value="rules">Rules ({rules.length})</TabsTrigger>
              <TabsTrigger value="editor" disabled={!canEdit}>
                {editingRuleId ? "Edit Rule" : "New Rule"}
              </TabsTrigger>
              <TabsTrigger value="templates" disabled={!canEdit}>
                Rule Packs
              </TabsTrigger>
              <TabsTrigger value="simulator">
                <FlaskConical className="size-3.5 mr-1" />
                Simulator
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-4">
            {/* Rules List */}
            <TabsContent value="rules" className="space-y-3 mt-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search rules or keywords..."
                    className="h-8 pl-8 text-xs"
                  />
                </div>
                {canEdit && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      resetEditor();
                      setActiveTab("editor");
                    }}
                    className="h-8 bg-primary text-primary-foreground"
                  >
                    <Plus className="size-3.5 mr-1" />
                    Create Rule
                  </Button>
                )}
              </div>

              {loading ? (
                <div className="py-8 text-center text-xs text-muted-foreground">
                  Loading rules...
                </div>
              ) : filteredRules.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                  No classification rules configured yet. Create a rule or import a rule pack.
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredRules.map((rule) => (
                    <div
                      key={rule.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
                            P{rule.priority}
                          </span>
                          <span className="text-sm font-medium text-foreground">
                            {rule.name}
                          </span>
                          {rule.actions.set_temperature && (
                            <LeadTemperatureBadge
                              temperature={rule.actions.set_temperature}
                            />
                          )}
                          {typeof rule.actions.score_delta === "number" && (
                            <span className="text-[11px] font-medium text-primary">
                              {rule.actions.score_delta > 0
                                ? `+${rule.actions.score_delta}`
                                : rule.actions.score_delta}{" "}
                              pts
                            </span>
                          )}
                          {rule.actions.move_stage_id && (
                            <span className="text-[11px] text-muted-foreground">
                              → {stageMap.get(rule.actions.move_stage_id) ?? "Stage"}
                            </span>
                          )}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {getTriggerEventMeta(rule.trigger_event).label}
                          {((rule.conditions.keywords ?? []).length > 0 ||
                            (rule.conditions.exact_phrases ?? []).length > 0) &&
                            ` · Keywords: ${[
                              ...(rule.conditions.keywords ?? []),
                              ...(rule.conditions.exact_phrases ?? []),
                            ].join(", ")}`}
                        </p>
                      </div>

                      <div className="flex items-center gap-1">
                        <Switch
                          checked={rule.is_active}
                          onCheckedChange={(v) => handleToggleActive(rule, v)}
                          disabled={!canEdit}
                        />
                        {canEdit && (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              onClick={() => handleNudgePriority(rule, -5)}
                              title="Higher priority"
                            >
                              <ArrowUp className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              onClick={() => handleNudgePriority(rule, 5)}
                              title="Lower priority"
                            >
                              <ArrowDown className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => startEdit(rule)}
                            >
                              Edit
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              onClick={() => handleDuplicate(rule)}
                              title="Duplicate"
                            >
                              <Copy className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7 text-red-500 hover:text-red-600"
                              onClick={() => handleDelete(rule.id)}
                              title="Delete"
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>

            {/* Simple + Advanced Rule Builder */}
            <TabsContent value="editor" className="space-y-4 mt-0 pb-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-foreground">
                  Rule Name *
                </Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Demo Class Request or Fee Enquiry"
                  className="h-9"
                />
              </div>

              {/* 1. When should this rule run? */}
              <div className="rounded-xl border border-border bg-muted/15 p-3.5 space-y-3">
                <div>
                  <p className="text-xs font-semibold text-primary">
                    1. When should this rule run?
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {eventMeta.description}
                  </p>
                </div>
                <Select
                  value={triggerEvent}
                  onValueChange={(v) => setTriggerEvent(v as LeadRuleTriggerEvent)}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TRIGGER_EVENT_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {eventMeta.isFlowEvent && (
                  <div className="space-y-1.5 pt-1">
                    <Label className="text-xs text-muted-foreground">
                      Specific Flow (optional)
                    </Label>
                    <Select
                      value={flowIdInput || "none"}
                      onValueChange={(v) => setFlowIdInput(v === "none" || !v ? "" : v)}
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue placeholder="Any flow" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Any flow</SelectItem>
                        {flows.map((f) => (
                          <SelectItem key={f.id} value={f.id}>
                            {f.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              {/* 2. What should we look for? */}
              {showConditionsSection && (
                <div className="rounded-xl border border-border bg-muted/15 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-primary">
                        2. What should we look for?
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Supports English, Hindi (डेमो), and Hinglish (demo chahiye). Press Enter or comma to add.
                      </p>
                    </div>
                    <Select
                      value={conditionLogic}
                      onValueChange={(v) => setConditionLogic(v as "AND" | "OR")}
                    >
                      <SelectTrigger className="h-7 w-40 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="OR">Match any keyword</SelectItem>
                        <SelectItem value="AND">Match all keywords</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <KeywordChipInput
                    label="Keywords"
                    helper="Example: book demo, fees, demo chahiye, डेमो चाहिए"
                    placeholder="Type a keyword and press Enter..."
                    values={keywords}
                    onChange={setKeywords}
                  />

                  <KeywordChipInput
                    label="Exact phrases (optional)"
                    helper="Matches the exact phrase as written (e.g. hi, hello, namaste)"
                    placeholder="Type an exact phrase..."
                    values={exactPhrases}
                    onChange={setExactPhrases}
                  />

                  <KeywordChipInput
                    label="Excluded keywords (optional)"
                    helper="Rule will NOT match if any of these appear (e.g. cancel, not interested, nahi chahiye)"
                    placeholder="Type an exclusion keyword..."
                    values={excludedKeywords}
                    onChange={setExcludedKeywords}
                  />
                </div>
              )}

              {/* 3. What should happen? */}
              <div className="rounded-xl border border-border bg-muted/15 p-3.5 space-y-3">
                <p className="text-xs font-semibold text-primary">
                  3. What should happen?
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Lead Temperature</Label>
                    <Select
                      value={setTemp}
                      onValueChange={(v) => setSetTemp(v as LeadTemperature | "none")}
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Keep current</SelectItem>
                        <SelectItem value="hot">Hot Lead</SelectItem>
                        <SelectItem value="warm">Warm Lead</SelectItem>
                        <SelectItem value="cold">Cold Lead</SelectItem>
                        <SelectItem value="unclassified">Unclassified</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Move to Stage</Label>
                    <Select
                      value={moveStageId}
                      onValueChange={(v) => setMoveStageId(v ?? "none")}
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Keep current stage</SelectItem>
                        {stages.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">
                      Score Adjustment (+/-)
                    </Label>
                    <Input
                      type="number"
                      value={scoreDelta}
                      onChange={(e) => setScoreDelta(e.target.value)}
                      placeholder="15"
                      className="h-8 text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* 4. Follow-ups and Notifications */}
              <div className="rounded-xl border border-border bg-muted/15 p-3.5 space-y-3">
                <p className="text-xs font-semibold text-primary">
                  4. Follow-ups & Notifications
                </p>

                {/* Internal Follow-up */}
                <div className="rounded-lg border border-border/70 bg-card/50 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium text-foreground">
                        Create automatic internal follow-up task
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Internal reminder for your team (never sent to the customer).
                      </p>
                    </div>
                    <Switch
                      checked={followupEnabled}
                      onCheckedChange={setFollowupEnabled}
                    />
                  </div>

                  {followupEnabled && (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-4 pt-1">
                      <div className="space-y-1 sm:col-span-2">
                        <Label className="text-[11px] text-muted-foreground">
                          Follow-up Title
                        </Label>
                        <Input
                          value={createFollowupTitle}
                          onChange={(e) => setCreateFollowupTitle(e.target.value)}
                          placeholder="e.g. Call student to confirm demo"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">
                          When to create
                        </Label>
                        <div className="flex gap-1">
                          <Input
                            type="number"
                            min={0}
                            value={followupDurationVal}
                            onChange={(e) => setFollowupDurationVal(e.target.value)}
                            className="h-8 w-16 text-xs"
                          />
                          <Select
                            value={followupDurationUnit}
                            onValueChange={(v) => setFollowupDurationUnit(v as DurationUnit)}
                          >
                            <SelectTrigger className="h-8 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="minutes">Minutes</SelectItem>
                              <SelectItem value="hours">Hours</SelectItem>
                              <SelectItem value="days">Days</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px] text-muted-foreground">Priority</Label>
                        <Select
                          value={createFollowupPriority}
                          onValueChange={(v) =>
                            setCreateFollowupPriority(v as LeadFollowupPriority)
                          }
                        >
                          <SelectTrigger className="h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="low">Low</SelectItem>
                            <SelectItem value="medium">Medium</SelectItem>
                            <SelectItem value="high">High</SelectItem>
                            <SelectItem value="urgent">Urgent</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  )}
                </div>

                {/* Internal Team Notifications */}
                <div className="flex flex-wrap gap-4 text-xs px-1">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <Switch
                      checked={notifyAssignedAgent}
                      onCheckedChange={setNotifyAssignedAgent}
                    />
                    <Bell className="size-3.5 text-muted-foreground" />
                    Notify assigned agent
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <Switch checked={notifyAdmins} onCheckedChange={setNotifyAdmins} />
                    <Bell className="size-3.5 text-muted-foreground" />
                    Notify organization admins
                  </label>
                </div>

                {/* Customer-facing WhatsApp Follow-up (Opt-in) */}
                <div className="rounded-lg border border-border/70 bg-card/50 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
                        <MessageSquare className="size-3.5 text-primary" />
                        Send customer WhatsApp follow-up (opt-in)
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Customer-facing WhatsApp message or approved template. Only sends if WhatsApp follow-ups are enabled in Settings.
                      </p>
                    </div>
                    <Switch
                      checked={waFollowupEnabled}
                      onCheckedChange={setWaFollowupEnabled}
                    />
                  </div>

                  {waFollowupEnabled && (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 pt-1">
                      <Input
                        value={waTemplateName}
                        onChange={(e) => setWaTemplateName(e.target.value)}
                        placeholder="Approved template name (optional)"
                        className="h-8 text-xs"
                      />
                      <Input
                        value={waMessageText}
                        onChange={(e) => setWaMessageText(e.target.value)}
                        placeholder="Or 24h window message text"
                        className="h-8 text-xs"
                      />
                      <Input
                        type="number"
                        min={0}
                        value={waDelayMins}
                        onChange={(e) => setWaDelayMins(e.target.value)}
                        placeholder="Delay (minutes)"
                        className="h-8 text-xs"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Expandable Advanced Settings */}
              <div className="rounded-xl border border-border bg-card">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((v) => !v)}
                  className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-foreground hover:bg-muted/30"
                >
                  <span className="inline-flex items-center gap-2">
                    <SlidersHorizontal className="size-3.5 text-muted-foreground" />
                    Advanced Settings
                  </span>
                  {advancedOpen ? (
                    <ChevronDown className="size-4 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-4 text-muted-foreground" />
                  )}
                </button>
                {advancedOpen && (
                  <div className="border-t border-border p-3.5 space-y-3 text-xs">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-xs text-muted-foreground">
                          Rule Priority (lower number runs first)
                        </Label>
                        <Input
                          type="number"
                          min={1}
                          value={priority}
                          onChange={(e) => setPriority(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </div>
                      {eventMeta.isFlowEvent && (
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <Label className="text-xs text-muted-foreground">
                              Flow Node Key
                            </Label>
                            <Input
                              value={nodeKeyInput}
                              onChange={(e) => setNodeKeyInput(e.target.value)}
                              placeholder="Optional"
                              className="h-8 text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs text-muted-foreground">
                              Button / List Reply ID
                            </Label>
                            <Input
                              value={replyIdInput}
                              onChange={(e) => setReplyIdInput(e.target.value)}
                              placeholder="Optional"
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-4 pt-1">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <Switch checked={wholeWord} onCheckedChange={setWholeWord} />
                        Whole-word matching
                      </label>
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <Switch
                          checked={isGreetingRule}
                          onCheckedChange={setIsGreetingRule}
                        />
                        Greeting protection (never downgrade Hot/Warm)
                      </label>
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <Switch checked={stopOnMatch} onCheckedChange={setStopOnMatch} />
                        Stop evaluating lower-priority rules after match
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {/* Human-readable Rule Summary */}
              <div className="rounded-lg border border-primary/25 bg-primary/5 px-3.5 py-2.5 text-xs text-foreground">
                <span className="font-semibold text-primary">Rule Summary: </span>
                {ruleSummary}
              </div>
            </TabsContent>

            {/* Rule Packs (existing industry classification rule templates) */}
            <TabsContent value="templates" className="space-y-4 mt-0">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Industry Rule Pack</Label>
                <Select
                  value={selectedTemplateId}
                  onValueChange={(v) => {
                    if (v) setSelectedTemplateId(v);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INDUSTRY_RULE_TEMPLATES.map((tpl) => (
                      <SelectItem key={tpl.id} value={tpl.id}>
                        {tpl.name} — {tpl.description}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">
                    Map Hot Rules to Stage
                  </Label>
                  <Select value={hotStageId} onValueChange={(v) => setHotStageId(v ?? "none")}>
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Do not move stage</SelectItem>
                      {stages.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">
                    Map Warm Rules to Stage
                  </Label>
                  <Select
                    value={warmStageId}
                    onValueChange={(v) => setWarmStageId(v ?? "none")}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Do not move stage</SelectItem>
                      {stages.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">
                    Map Cold Rules to Stage
                  </Label>
                  <Select
                    value={coldStageId}
                    onValueChange={(v) => setColdStageId(v ?? "none")}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Do not move stage</SelectItem>
                      {stages.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex justify-end">
                <Button
                  type="button"
                  onClick={handleImportTemplate}
                  disabled={importingTemplate}
                  className="bg-primary text-primary-foreground"
                >
                  {importingTemplate ? (
                    <Loader2 className="size-4 animate-spin mr-1.5" />
                  ) : (
                    <Sparkles className="size-4 mr-1.5" />
                  )}
                  Import Editable Rules
                </Button>
              </div>
            </TabsContent>

            {/* Improved Safe Simulator */}
            <TabsContent value="simulator" className="space-y-4 mt-0">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Event to Simulate</Label>
                  <Select
                    value={simEvent}
                    onValueChange={(v) => setSimEvent(v as LeadRuleTriggerEvent)}
                  >
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {TRIGGER_EVENT_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">
                    Sample Customer Message
                  </Label>
                  <Input
                    value={simMessage}
                    onChange={(e) => setSimMessage(e.target.value)}
                    placeholder="Type a test WhatsApp message..."
                    className="h-9 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">
                    Current Temperature
                  </Label>
                  <Select
                    value={simTemp}
                    onValueChange={(v) => setSimTemp(v as LeadTemperature)}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unclassified">Unclassified</SelectItem>
                      <SelectItem value="cold">Cold</SelectItem>
                      <SelectItem value="warm">Warm</SelectItem>
                      <SelectItem value="hot">Hot</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Current Score</Label>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    value={simScore}
                    onChange={(e) => setSimScore(e.target.value)}
                    placeholder="Unscored"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Current Stage</Label>
                  <Select
                    value={simStageId}
                    onValueChange={(v) => setSimStageId(v ?? "none")}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">None</SelectItem>
                      {stages.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-muted-foreground">
                  Read-only simulation: creates no deals, sends no WhatsApp messages, and modifies no customer data.
                </p>
                <Button
                  type="button"
                  onClick={handleRunSimulation}
                  disabled={simRunning}
                  className="bg-primary text-primary-foreground"
                >
                  {simRunning ? (
                    <Loader2 className="size-4 animate-spin mr-1.5" />
                  ) : (
                    <FlaskConical className="size-4 mr-1.5" />
                  )}
                  Run Simulation
                </Button>
              </div>

              {simResult && (
                <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">Result:</span>
                    <LeadTemperatureBadge temperature={simResult.resultingTemperature} />
                    <LeadScoreBadge score={simResult.resultingScore} />
                    {simResult.proposedStageId && (
                      <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-foreground">
                        Stage: {stageMap.get(simResult.proposedStageId) ?? "Moved"}
                      </span>
                    )}
                  </div>
                  <p className="text-muted-foreground">{simResult.explanation}</p>

                  {simResult.matchedRules.length > 0 && (
                    <div className="border-t border-border pt-2 space-y-1">
                      <p className="font-medium text-foreground">Matched Rules:</p>
                      {simResult.matchedRules.map((m, i) => (
                        <p key={i} className="text-muted-foreground">
                          • {m.ruleName} (P{m.priority})
                          {m.matchedTerms.length > 0
                            ? ` — matched: ${m.matchedTerms.join(", ")}`
                            : ""}
                        </p>
                      ))}
                    </div>
                  )}

                  {(simResult.followups?.length ||
                    simResult.notifications?.length ||
                    simResult.whatsappFollowups?.length) ? (
                    <div className="border-t border-border pt-2 space-y-1">
                      <p className="font-medium text-foreground">Triggered Actions (Simulated):</p>
                      {simResult.followups?.map((f, i) => (
                        <p key={`fu-${i}`} className="text-muted-foreground">
                          • Internal Follow-up: &ldquo;{f.title}&rdquo; ({formatDurationLabel(f.delayMinutes)}, priority: {f.priority})
                        </p>
                      ))}
                      {simResult.notifications?.map((n, i) => (
                        <p key={`nt-${i}`} className="text-muted-foreground">
                          • Notification:{" "}
                          {[
                            n.notifyAssignedAgent ? "Assigned agent" : null,
                            n.notifyAdmins ? "Organization admins" : null,
                          ]
                            .filter(Boolean)
                            .join(" & ")}
                        </p>
                      ))}
                      {simResult.whatsappFollowups?.map((w, i) => (
                        <p key={`wa-${i}`} className="text-muted-foreground">
                          • WhatsApp Follow-up ({formatDurationLabel(w.delayMinutes)}):{" "}
                          {w.templateName
                            ? `Template "${w.templateName}"`
                            : `"${w.messageText ?? ""}"`}
                        </p>
                      ))}
                    </div>
                  ) : null}

                  {simResult.excludedRules.length > 0 && (
                    <div className="border-t border-border pt-2 space-y-1">
                      <p className="font-medium text-amber-500">Excluded Rules:</p>
                      {simResult.excludedRules.map((ex, i) => (
                        <p key={i} className="text-muted-foreground">
                          • {ex.ruleName} (P{ex.priority}): {ex.reason}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </TabsContent>
          </div>

          {activeTab === "editor" && (
            <div className="flex items-center justify-end gap-2 border-t border-border bg-card px-6 py-3 shrink-0">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  resetEditor();
                  setActiveTab("rules");
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={handleSaveRule}
                disabled={savingRule}
                className="bg-primary text-primary-foreground"
              >
                {savingRule && <Loader2 className="size-4 animate-spin mr-1.5" />}
                {editingRuleId ? "Update Rule" : "Save Rule"}
              </Button>
            </div>
          )}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
