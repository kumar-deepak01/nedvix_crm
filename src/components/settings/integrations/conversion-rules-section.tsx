"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Bot,
  FlaskConical,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { INDUSTRY_GOAL_TEMPLATES } from "@/lib/integrations/conversion-engine/templates";
import type { ConversationGoalRow } from "@/lib/integrations/conversion-engine/goals";
import type {
  ConversionRuleRow,
  ConversionSourceType,
} from "@/lib/integrations/conversion-engine/engine";

interface StageOption {
  id: string;
  pipeline_id: string;
  name: string;
}

interface PipelineOption {
  id: string;
  name: string;
}

const SOURCE_LABELS: Record<ConversionSourceType, string> = {
  ai_goal: "AI Conversation Goal",
  rule_qualification: "Rule-Based Qualification",
  pipeline_stage: "Pipeline Stage Reached",
  appointment_confirmed: "Appointment Confirmed",
  appointment_completed: "Appointment Completed",
  verified_payment: "Verified Payment",
  deal_won: "Deal Won",
  manual_qualification: "Manual Qualification",
};

export function ConversionRulesSection({
  pipelines,
  stages,
  wabaId,
  datasetId,
}: {
  pipelines: PipelineOption[];
  stages: StageOption[];
  wabaId: string;
  datasetId: string;
}) {
  const [mode, setMode] = useState<"simple" | "advanced">("simple");
  const [loading, setLoading] = useState(true);
  const [goals, setGoals] = useState<ConversationGoalRow[]>([]);
  const [rules, setRules] = useState<ConversionRuleRow[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState("education_admission");
  const [applyingTemplate, setApplyingTemplate] = useState(false);

  // New rule builder state
  const [ruleName, setRuleName] = useState("");
  const [sourceType, setSourceType] = useState<ConversionSourceType>("ai_goal");
  const [selectedGoalId, setSelectedGoalId] = useState<string>("");
  const [selectedPipelineId, setSelectedPipelineId] = useState<string>("");
  const [selectedStageId, setSelectedStageId] = useState<string>("");
  const [metaEvent, setMetaEvent] = useState<
    "LeadSubmitted" | "QualifiedLead" | "Purchase"
  >("QualifiedLead");
  const [deliveryMode, setDeliveryMode] = useState<
    "automatic" | "require_approval" | "disabled"
  >("automatic");
  const [minConfidence, setMinConfidence] = useState("0.75");
  const [creatingRule, setCreatingRule] = useState(false);

  // Test Rule Simulator state
  const [simMessages, setSimMessages] = useState(
    "Hi\nI am Rahul, class 11, preparing for JEE Physics\nI want a free demo class tomorrow at 5 pm",
  );
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<Record<string, unknown> | null>(
    null,
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [gRes, rRes] = await Promise.all([
        fetch("/api/integrations/conversion-goals"),
        fetch("/api/integrations/conversion-rules"),
      ]);
      const gJson = await gRes.json();
      const rJson = await rRes.json();
      if (gRes.ok) setGoals(gJson.goals ?? []);
      if (rRes.ok) setRules(rJson.rules ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleApplyTemplate() {
    setApplyingTemplate(true);
    try {
      const res = await fetch("/api/integrations/conversion-goals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_template",
          templateId: selectedTemplate,
          target_pipeline_id: selectedPipelineId || null,
          target_stage_id: selectedStageId || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to apply template");
      toast.success(
        `Applied template (${json.applied ?? 0} new goal(s) added).`,
      );
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Template apply failed");
    } finally {
      setApplyingTemplate(false);
    }
  }

  async function handleToggleGoal(goal: ConversationGoalRow, enabled: boolean) {
    try {
      const res = await fetch("/api/integrations/conversion-goals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: goal.id, is_enabled: enabled }),
      });
      if (!res.ok) throw new Error("Failed to update goal");
      setGoals((prev) =>
        prev.map((g) => (g.id === goal.id ? { ...g, is_enabled: enabled } : g)),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Update failed");
    }
  }

  async function handleDeleteGoal(id: string) {
    try {
      const res = await fetch(
        `/api/integrations/conversion-goals?id=${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error("Delete failed");
      setGoals((prev) => prev.filter((g) => g.id !== id));
      toast.success("Conversation goal removed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    }
  }

  async function handleCreateRule() {
    if (!ruleName.trim()) {
      toast.error("Please enter a conversion rule name.");
      return;
    }
    setCreatingRule(true);
    try {
      const res = await fetch("/api/integrations/conversion-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: ruleName.trim(),
          source_type: sourceType,
          goal_id: selectedGoalId || null,
          pipeline_id: selectedPipelineId || null,
          stage_id: selectedStageId || null,
          provider: "meta_ads",
          provider_event_name: metaEvent,
          delivery_mode: deliveryMode,
          conditions: {
            min_confidence: Number(minConfidence) || 0.75,
            require_ad_attribution: true,
          },
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to create rule");
      setRuleName("");
      toast.success("Conversion rule created.");
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Create failed");
    } finally {
      setCreatingRule(false);
    }
  }

  async function handleDeleteRule(id: string) {
    try {
      const res = await fetch(
        `/api/integrations/conversion-rules?id=${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error("Delete failed");
      setRules((prev) => prev.filter((r) => r.id !== id));
      toast.success("Conversion rule deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    }
  }

  async function handleSimulate() {
    const lines = simMessages
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    setSimRunning(true);
    try {
      const res = await fetch("/api/integrations/conversion-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "simulate",
          messages: lines,
          hasValidAttribution: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Simulation failed");
      setSimResult(json.simulation);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Simulation failed");
    } finally {
      setSimRunning(false);
    }
  }

  if (loading) {
    return (
      <div className="flex h-24 items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-primary" />
      </div>
    );
  }

  const stageOptions = selectedPipelineId
    ? stages.filter((s) => s.pipeline_id === selectedPipelineId)
    : stages;

  return (
    <div className="space-y-5 rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-foreground">
            Conversion Rules & AI Conversation Goals
          </h4>
          <p className="text-xs text-muted-foreground">
            Automatically qualify leads, move pipeline stages, and send eligible
            Meta conversions without manual drag-and-drop.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-border bg-muted/40 p-1">
          <button
            type="button"
            onClick={() => setMode("simple")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              mode === "simple"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Simple Mode
          </button>
          <button
            type="button"
            onClick={() => setMode("advanced")}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              mode === "advanced"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Advanced Mode
          </button>
        </div>
      </div>

      {/* Industry Goal Templates */}
      <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <span className="text-xs font-semibold text-foreground">
              Industry Templates (Duplicate-Safe)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={selectedTemplate}
              onValueChange={(v) => setSelectedTemplate(v ?? "education_admission")}
            >
              <SelectTrigger className="h-8 w-[220px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INDUSTRY_GOAL_TEMPLATES.map((tpl) => (
                  <SelectItem key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={applyingTemplate}
              onClick={handleApplyTemplate}
            >
              {applyingTemplate && (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              )}
              Apply Template
            </Button>
          </div>
        </div>

        {goals.length > 0 && (
          <div className="divide-y divide-border rounded-lg border border-border bg-card">
            {goals.map((g) => (
              <div
                key={g.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Bot className="h-3.5 w-3.5 text-primary" />
                    <span className="text-xs font-semibold text-foreground">
                      {g.name}
                    </span>
                    {g.target_temperature && (
                      <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium uppercase text-primary">
                        {g.target_temperature}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {g.description}
                    {g.required_fields?.length > 0
                      ? ` • Required: ${g.required_fields.join(", ")}`
                      : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    checked={g.is_enabled}
                    onCheckedChange={(checked) => handleToggleGoal(g, checked)}
                    aria-label={`Toggle ${g.name}`}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => handleDeleteGoal(g.id)}
                    className="h-7 w-7 p-0 text-muted-foreground hover:text-red-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Conversion Rule Builder */}
      <div className="space-y-3 rounded-lg border border-border p-4">
        <h5 className="text-xs font-semibold text-foreground">
          Create Conversion Rule
        </h5>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1">
            <Label className="text-xs">Rule Name</Label>
            <Input
              className="h-8 text-xs"
              placeholder="e.g. Demo Requested → Meta QualifiedLead"
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Conversion Source</Label>
            <Select
              value={sourceType}
              onValueChange={(v) => setSourceType(v as ConversionSourceType)}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(SOURCE_LABELS).map(([val, label]) => (
                  <SelectItem key={val} value={val}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Business Goal (Optional)</Label>
            <Select
              value={selectedGoalId || "any"}
              onValueChange={(v) =>
                setSelectedGoalId(!v || v === "any" ? "" : v)
              }
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any matching goal</SelectItem>
                {goals.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Pipeline</Label>
            <Select
              value={selectedPipelineId || "any"}
              onValueChange={(v) => {
                setSelectedPipelineId(!v || v === "any" ? "" : v);
                setSelectedStageId("");
              }}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any pipeline</SelectItem>
                {pipelines.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Target Stage</Label>
            <Select
              value={selectedStageId || "any"}
              onValueChange={(v) =>
                setSelectedStageId(!v || v === "any" ? "" : v)
              }
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any stage</SelectItem>
                {stageOptions.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Meta Event Mapping</Label>
            <Select
              value={metaEvent}
              onValueChange={(v) =>
                setMetaEvent(
                  v as "LeadSubmitted" | "QualifiedLead" | "Purchase",
                )
              }
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="QualifiedLead">
                  QualifiedLead (Optimization & Reporting)
                </SelectItem>
                <SelectItem value="LeadSubmitted">
                  LeadSubmitted (Reporting Signal)
                </SelectItem>
                <SelectItem value="Purchase">
                  Purchase (Requires Verified Value)
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          {mode === "advanced" && (
            <>
              <div className="space-y-1">
                <Label className="text-xs">Delivery Mode</Label>
                <Select
                  value={deliveryMode}
                  onValueChange={(v) =>
                    setDeliveryMode(
                      v as "automatic" | "require_approval" | "disabled",
                    )
                  }
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="automatic">Automatic</SelectItem>
                    <SelectItem value="require_approval">
                      Require Approval
                    </SelectItem>
                    <SelectItem value="disabled">Disabled</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Min Confidence (0–1)</Label>
                <Input
                  className="h-8 text-xs"
                  value={minConfidence}
                  onChange={(e) => setMinConfidence(e.target.value)}
                />
              </div>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-[11px] text-muted-foreground">
            Sanitized preview: sends <code className="text-[10px]">{metaEvent}</code>{" "}
            to Dataset <code className="text-[10px]">{datasetId || "unset"}</code>{" "}
            with WABA <code className="text-[10px]">{wabaId || "unset"}</code> &{" "}
            <code className="text-[10px]">ctwa_clid</code> (no PII or chat text).
          </p>
          <Button
            type="button"
            size="sm"
            disabled={creatingRule}
            onClick={handleCreateRule}
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            Add Conversion Rule
          </Button>
        </div>

        {rules.length > 0 && (
          <div className="divide-y divide-border rounded-lg border border-border">
            {rules.map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-medium text-foreground">{r.name}</span>
                  <span className="ml-2 text-muted-foreground">
                    ({SOURCE_LABELS[r.source_type]} →{" "}
                    <code className="text-[10px]">{r.provider_event_name}</code>)
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => handleDeleteRule(r.id)}
                  className="h-7 w-7 p-0 text-muted-foreground hover:text-red-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Test Rule Simulator (Dry-Run) */}
      <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-4">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-primary" />
          <h5 className="text-xs font-semibold text-foreground">
            Test Rule Simulator (Dry Run — No Real Deals or External Events)
          </h5>
        </div>
        <Textarea
          rows={3}
          className="text-xs"
          value={simMessages}
          onChange={(e) => setSimMessages(e.target.value)}
          placeholder="Enter sample WhatsApp messages (one per line)..."
        />
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={simRunning}
            onClick={handleSimulate}
          >
            {simRunning && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            Run Simulation
          </Button>
        </div>
        {simResult && (
          <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-background p-3 text-[11px] text-foreground">
            {JSON.stringify(simResult, null, 2)}
          </pre>
        )}
      </div>
    </div>
  );
}
