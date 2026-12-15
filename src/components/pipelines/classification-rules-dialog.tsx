"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  LeadFollowupPriority,
  LeadIntelligenceRule,
  LeadRuleTriggerEvent,
  LeadTemperature,
  PipelineStage,
} from "@/types";
import { INDUSTRY_RULE_TEMPLATES } from "@/lib/pipelines/rule-templates";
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
  Copy,
  FlaskConical,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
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

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ClassificationRulesDialog({
  open,
  onOpenChange,
  pipelineId,
  stages,
  canEdit,
}: ClassificationRulesDialogProps) {
  const [rules, setRules] = useState<LeadIntelligenceRule[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState("rules");

  // Editor state
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [triggerEvent, setTriggerEvent] = useState<LeadRuleTriggerEvent>("customer_message");
  const [conditionLogic, setConditionLogic] = useState<"AND" | "OR">("OR");
  const [keywordsText, setKeywordsText] = useState("");
  const [exactPhrasesText, setExactPhrasesText] = useState("");
  const [excludedText, setExcludedText] = useState("");
  const [flowIdInput, setFlowIdInput] = useState("");
  const [nodeKeyInput, setNodeKeyInput] = useState("");
  const [replyIdInput, setReplyIdInput] = useState("");
  const [wholeWord, setWholeWord] = useState(true);
  const [isGreetingRule, setIsGreetingRule] = useState(false);
  const [setTemp, setSetTemp] = useState<LeadTemperature | "none">("warm");
  const [scoreDelta, setScoreDelta] = useState("15");
  const [moveStageId, setMoveStageId] = useState<string>("none");
  const [createFollowupTitle, setCreateFollowupTitle] = useState("");
  const [createFollowupDelayMins, setCreateFollowupDelayMins] = useState("0");
  const [createFollowupPriority, setCreateFollowupPriority] = useState<LeadFollowupPriority>("medium");
  const [notifyAssignedAgent, setNotifyAssignedAgent] = useState(false);
  const [notifyAdmins, setNotifyAdmins] = useState(false);
  const [waTemplateName, setWaTemplateName] = useState("");
  const [waMessageText, setWaMessageText] = useState("");
  const [waDelayMins, setWaDelayMins] = useState("60");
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
  const [simMessage, setSimMessage] = useState("Hi, I want to book a demo and know the price");
  const [simTemp, setSimTemp] = useState<LeadTemperature>("unclassified");
  const [simScore, setSimScore] = useState("");
  const [simStageId, setSimStageId] = useState<string>("none");
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<{
    resultingTemperature: LeadTemperature;
    resultingScore: number | null;
    proposedStageId: string | null;
    explanation: string;
    matchedRules: Array<{ ruleName: string; priority: number; matchedTerms: string[] }>;
    excludedRules: Array<{ ruleName: string; priority: number; reason: string }>;
  } | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/pipelines/rules");
      if (res.ok) {
        const json = await res.json();
        setRules(json.rules ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      loadRules();
    }
  }, [open, loadRules]);

  function resetEditor() {
    setEditingRuleId(null);
    setName("");
    setTriggerEvent("customer_message");
    setConditionLogic("OR");
    setKeywordsText("");
    setExactPhrasesText("");
    setExcludedText("");
    setWholeWord(true);
    setIsGreetingRule(false);
    setSetTemp("warm");
    setScoreDelta("15");
    setMoveStageId("none");
    setPriority("50");
    setStopOnMatch(true);
  }

  function startEdit(rule: LeadIntelligenceRule) {
    setEditingRuleId(rule.id);
    setName(rule.name);
    setTriggerEvent(rule.trigger_event);
    setConditionLogic(rule.condition_logic);
    setKeywordsText((rule.conditions.keywords ?? []).join(", "));
    setExactPhrasesText((rule.conditions.exact_phrases ?? []).join(", "));
    setExcludedText((rule.conditions.excluded_keywords ?? []).join(", "));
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
    setCreateFollowupTitle(rule.actions.create_followup?.title ?? "");
    setCreateFollowupDelayMins(String(rule.actions.create_followup?.delay_minutes ?? 0));
    setCreateFollowupPriority(rule.actions.create_followup?.priority ?? "medium");
    setNotifyAssignedAgent(Boolean(rule.actions.notify_assigned_agent));
    setNotifyAdmins(Boolean(rule.actions.notify_admins));
    setWaTemplateName(rule.actions.send_whatsapp_followup?.template_name ?? "");
    setWaMessageText(rule.actions.send_whatsapp_followup?.message_text ?? "");
    setWaDelayMins(String(rule.actions.send_whatsapp_followup?.delay_minutes ?? 60));
    setPriority(String(rule.priority));
    setStopOnMatch(rule.stop_on_match);
    setActiveTab("editor");
  }

  async function handleSaveRule() {
    if (!canEdit || savingRule) return;
    if (!name.trim()) {
      toast.error("Rule name is required");
      return;
    }
    const keywords = splitCsv(keywordsText);
    const exactPhrases = splitCsv(exactPhrasesText);
    const isMessageTrigger =
      triggerEvent === "customer_message" || triggerEvent === "new_enquiry";
    if (isMessageTrigger && keywords.length === 0 && exactPhrases.length === 0) {
      toast.error("Enter at least one keyword or exact phrase for message rules");
      return;
    }

    const parsedPriority = Math.max(1, Number(priority) || 100);
    const parsedDelta =
      scoreDelta.trim() === "" ? null : Number(scoreDelta);

    const payload = {
      name: name.trim(),
      trigger_event: triggerEvent,
      condition_logic: conditionLogic,
      conditions: {
        keywords,
        exact_phrases: exactPhrases,
        excluded_keywords: splitCsv(excludedText),
        whole_word: wholeWord,
        ...(flowIdInput.trim() ? { flow_id: flowIdInput.trim() } : {}),
        ...(nodeKeyInput.trim() ? { node_key: nodeKeyInput.trim() } : {}),
        ...(replyIdInput.trim() ? { reply_id: replyIdInput.trim() } : {}),
      },
      actions: {
        ...(setTemp !== "none" ? { set_temperature: setTemp } : {}),
        ...(parsedDelta !== null && Number.isFinite(parsedDelta)
          ? { score_delta: Math.round(parsedDelta) }
          : {}),
        move_stage_id: moveStageId !== "none" ? moveStageId : null,
        ...(createFollowupTitle.trim()
          ? {
              create_followup: {
                title: createFollowupTitle.trim(),
                delay_minutes: Math.max(0, Number(createFollowupDelayMins) || 0),
                priority: createFollowupPriority,
              },
            }
          : {}),
        notify_assigned_agent: notifyAssignedAgent,
        notify_admins: notifyAdmins,
        ...(waTemplateName.trim() || waMessageText.trim()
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

  const stageMap = new Map(stages.map((s) => [s.id, s.name]));
  const filteredRules = rules.filter((r) =>
    !search.trim()
      ? true
      : r.name.toLowerCase().includes(search.toLowerCase()) ||
        (r.conditions.keywords ?? []).some((k) =>
          k.toLowerCase().includes(search.toLowerCase()),
        ),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[88vh] overflow-y-auto bg-card border-border">
        <DialogHeader>
          <DialogTitle className="text-foreground">
            Classification Rules & Simulator
          </DialogTitle>
        </DialogHeader>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="mt-2">
          <TabsList className="grid w-full grid-cols-4">
            <TabsTrigger value="rules">Rules ({rules.length})</TabsTrigger>
            <TabsTrigger value="editor" disabled={!canEdit}>
              {editingRuleId ? "Edit Rule" : "New Rule"}
            </TabsTrigger>
            <TabsTrigger value="templates" disabled={!canEdit}>
              Templates
            </TabsTrigger>
            <TabsTrigger value="simulator">
              <FlaskConical className="size-3.5 mr-1" />
              Simulator
            </TabsTrigger>
          </TabsList>

          {/* Rules List */}
          <TabsContent value="rules" className="space-y-3 pt-3">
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
                No classification rules configured yet. Create a rule or import an industry template.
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
                        Keywords:{" "}
                        {[
                          ...(rule.conditions.keywords ?? []),
                          ...(rule.conditions.exact_phrases ?? []),
                        ].join(", ") || "—"}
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

          {/* WHEN / IF / THEN Editor */}
          <TabsContent value="editor" className="space-y-4 pt-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Rule Name *</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Demo Class Request"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Priority (lower runs first)</Label>
                <Input
                  type="number"
                  min={1}
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                />
              </div>
            </div>

            <div className="rounded-lg border border-border p-3 space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                WHEN
              </p>
              <Select
                value={triggerEvent}
                onValueChange={(v) => setTriggerEvent(v as LeadRuleTriggerEvent)}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="customer_message">Incoming customer message</SelectItem>
                  <SelectItem value="new_enquiry">New eligible WhatsApp enquiry</SelectItem>
                  <SelectItem value="appointment_created">Calendar: Appointment created</SelectItem>
                  <SelectItem value="appointment_confirmed">Calendar: Appointment confirmed</SelectItem>
                  <SelectItem value="appointment_rescheduled">Calendar: Appointment rescheduled</SelectItem>
                  <SelectItem value="appointment_cancelled">Calendar: Appointment cancelled</SelectItem>
                  <SelectItem value="appointment_completed">Calendar: Appointment completed</SelectItem>
                  <SelectItem value="appointment_no_show">Calendar: Appointment no-show</SelectItem>
                  <SelectItem value="flow_completed">Flow: Completed</SelectItem>
                  <SelectItem value="flow_button_clicked">Flow: Button clicked</SelectItem>
                  <SelectItem value="flow_list_selected">Flow: List option selected</SelectItem>
                  <SelectItem value="lead_reengaged">Lead: Re-engaged after inactivity</SelectItem>
                </SelectContent>
              </Select>
              {triggerEvent.startsWith("flow_") && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 pt-1">
                  <Input
                    value={flowIdInput}
                    onChange={(e) => setFlowIdInput(e.target.value)}
                    placeholder="Flow ID (UUID, optional)"
                    className="h-7 text-xs"
                  />
                  <Input
                    value={nodeKeyInput}
                    onChange={(e) => setNodeKeyInput(e.target.value)}
                    placeholder="Node key (optional)"
                    className="h-7 text-xs"
                  />
                  <Input
                    value={replyIdInput}
                    onChange={(e) => setReplyIdInput(e.target.value)}
                    placeholder="Button / List reply ID (optional)"
                    className="h-7 text-xs"
                  />
                </div>
              )}
            </div>

            <div className="rounded-lg border border-border p-3 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                  IF
                </p>
                <Select
                  value={conditionLogic}
                  onValueChange={(v) => setConditionLogic(v as "AND" | "OR")}
                >
                  <SelectTrigger className="h-7 w-40 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="OR">Match ANY condition</SelectItem>
                    <SelectItem value="AND">Match ALL conditions</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  Contains keywords (comma-separated, supports Hindi/English/Hinglish)
                </Label>
                <Input
                  value={keywordsText}
                  onChange={(e) => setKeywordsText(e.target.value)}
                  placeholder="book demo, demo chahiye, fees, pricing"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  Exact phrases (comma-separated)
                </Label>
                <Input
                  value={exactPhrasesText}
                  onChange={(e) => setExactPhrasesText(e.target.value)}
                  placeholder="hi, hello, namaste"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  Excluded keywords (never match if present)
                </Label>
                <Input
                  value={excludedText}
                  onChange={(e) => setExcludedText(e.target.value)}
                  placeholder="cancel, not interested, already booked"
                />
              </div>
              <div className="flex flex-wrap gap-4 pt-1 text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <Switch checked={wholeWord} onCheckedChange={setWholeWord} />
                  Whole-word matching
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <Switch checked={isGreetingRule} onCheckedChange={setIsGreetingRule} />
                  Greeting rule (never downgrade Hot/Warm)
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <Switch checked={stopOnMatch} onCheckedChange={setStopOnMatch} />
                  Stop after match
                </label>
              </div>
            </div>

            <div className="rounded-lg border border-border p-3 space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                THEN
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Set Temperature</Label>
                  <Select
                    value={setTemp}
                    onValueChange={(v) => setSetTemp(v as LeadTemperature | "none")}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No change</SelectItem>
                      <SelectItem value="hot">Hot</SelectItem>
                      <SelectItem value="warm">Warm</SelectItem>
                      <SelectItem value="cold">Cold</SelectItem>
                      <SelectItem value="unclassified">Unclassified</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Score Delta (+/-)</Label>
                  <Input
                    type="number"
                    value={scoreDelta}
                    onChange={(e) => setScoreDelta(e.target.value)}
                    placeholder="25"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Move Stage (optional)</Label>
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
              </div>

              <div className="border-t border-border pt-3 space-y-2.5">
                <p className="text-xs font-medium text-foreground">L3 Follow-up & Notification Actions</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <Input
                    value={createFollowupTitle}
                    onChange={(e) => setCreateFollowupTitle(e.target.value)}
                    placeholder="Auto follow-up title (optional)"
                    className="h-8 text-xs sm:col-span-2"
                  />
                  <Input
                    type="number"
                    min={0}
                    value={createFollowupDelayMins}
                    onChange={(e) => setCreateFollowupDelayMins(e.target.value)}
                    placeholder="Delay mins"
                    className="h-8 text-xs"
                  />
                  <Select
                    value={createFollowupPriority}
                    onValueChange={(v) => setCreateFollowupPriority(v as LeadFollowupPriority)}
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

                <div className="flex flex-wrap gap-4 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <Switch checked={notifyAssignedAgent} onCheckedChange={setNotifyAssignedAgent} />
                    Notify assigned agent
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <Switch checked={notifyAdmins} onCheckedChange={setNotifyAdmins} />
                    Notify admins
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Input
                    value={waTemplateName}
                    onChange={(e) => setWaTemplateName(e.target.value)}
                    placeholder="WA template name (optional)"
                    className="h-8 text-xs"
                  />
                  <Input
                    value={waMessageText}
                    onChange={(e) => setWaMessageText(e.target.value)}
                    placeholder="Or 24h window WA text (optional)"
                    className="h-8 text-xs"
                  />
                  <Input
                    type="number"
                    min={0}
                    value={waDelayMins}
                    onChange={(e) => setWaDelayMins(e.target.value)}
                    placeholder="WA delay (mins)"
                    className="h-8 text-xs"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2">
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
          </TabsContent>

          {/* Industry Templates */}
          <TabsContent value="templates" className="space-y-4 pt-3">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Industry Template</Label>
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
                <Label className="text-xs text-muted-foreground">Map Hot Rules to Stage</Label>
                <Select value={hotStageId} onValueChange={(v) => setHotStageId(v ?? "none")}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Do not move stage</SelectItem>
                    {stages.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Map Warm Rules to Stage</Label>
                <Select value={warmStageId} onValueChange={(v) => setWarmStageId(v ?? "none")}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Do not move stage</SelectItem>
                    {stages.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Map Cold Rules to Stage</Label>
                <Select value={coldStageId} onValueChange={(v) => setColdStageId(v ?? "none")}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Do not move stage</SelectItem>
                    {stages.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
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

          {/* Safe Rule Simulator */}
          <TabsContent value="simulator" className="space-y-4 pt-3">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                Sample Customer Message (read-only simulation — modifies no data)
              </Label>
              <Input
                value={simMessage}
                onChange={(e) => setSimMessage(e.target.value)}
                placeholder="Type a test WhatsApp message..."
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Existing Temperature</Label>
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
                <Label className="text-xs text-muted-foreground">Existing Score</Label>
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
                <Label className="text-xs text-muted-foreground">Existing Stage</Label>
                <Select value={simStageId} onValueChange={(v) => setSimStageId(v ?? "none")}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    {stages.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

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

            {simResult && (
              <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-foreground">Result:</span>
                  <LeadTemperatureBadge temperature={simResult.resultingTemperature} />
                  <LeadScoreBadge score={simResult.resultingScore} />
                  {simResult.proposedStageId && (
                    <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-foreground">
                      Stage: {stageMap.get(simResult.proposedStageId) ?? simResult.proposedStageId}
                    </span>
                  )}
                </div>
                <p className="text-muted-foreground">{simResult.explanation}</p>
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
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
