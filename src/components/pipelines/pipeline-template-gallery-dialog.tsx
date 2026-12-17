"use client";

import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  PIPELINE_TEMPLATES,
  type PipelineTemplateDef,
  type PipelineTemplateStageDef,
} from "@/lib/pipelines/pipeline-templates";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  ArrowRight,
  Check,
  Layers,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { Pipeline } from "@/types";

const STAGE_PALETTE = [
  "#3b82f6",
  "#6366f1",
  "#eab308",
  "#f97316",
  "#8b5cf6",
  "#06b6d4",
  "#14b8a6",
  "#22c55e",
  "#64748b",
];

interface PipelineTemplateGalleryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountId: string | null;
  canEdit: boolean;
  onCreated: (pipeline: Pipeline) => Promise<void> | void;
}

export function PipelineTemplateGalleryDialog({
  open,
  onOpenChange,
  accountId,
  canEdit,
  onCreated,
}: PipelineTemplateGalleryDialogProps) {
  const supabase = createClient();
  const [selectedTpl, setSelectedTpl] = useState<PipelineTemplateDef>(
    PIPELINE_TEMPLATES[0],
  );
  const [pipelineName, setPipelineName] = useState(PIPELINE_TEMPLATES[0].name);
  const [stages, setStages] = useState<PipelineTemplateStageDef[]>(
    PIPELINE_TEMPLATES[0].stages,
  );
  const [installSuggestedRules, setInstallSuggestedRules] = useState(false);
  const [creating, setCreating] = useState(false);
  const inFlightRef = useRef(false);

  function selectTemplate(tpl: PipelineTemplateDef) {
    setSelectedTpl(tpl);
    setPipelineName(tpl.isCustom ? "My Custom Pipeline" : tpl.name);
    setStages(tpl.stages.map((s) => ({ ...s })));
    setInstallSuggestedRules(false);
  }

  function updateStage(idx: number, patch: Partial<PipelineTemplateStageDef>) {
    setStages((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  }

  function addStage() {
    setStages((prev) => [
      ...prev,
      {
        name: `Stage ${prev.length + 1}`,
        color: STAGE_PALETTE[prev.length % STAGE_PALETTE.length],
      },
    ]);
  }

  function removeStage(idx: number) {
    if (stages.length <= 2) {
      toast.error("A pipeline needs at least 2 stages");
      return;
    }
    setStages((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleCreate() {
    if (!canEdit || creating || inFlightRef.current) return;
    const trimmedName = pipelineName.trim();
    if (!trimmedName) {
      toast.error("Pipeline name is required");
      return;
    }
    const cleanStages = stages
      .map((s) => ({ ...s, name: s.name.trim() }))
      .filter((s) => s.name.length > 0);
    if (cleanStages.length < 2) {
      toast.error("Add at least 2 named stages");
      return;
    }
    if (!accountId) {
      toast.error("Account context is missing");
      return;
    }

    inFlightRef.current = true;
    setCreating(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const userId = session?.user?.id;
      if (!userId) {
        toast.error("Please sign in again");
        return;
      }

      const { data: pipeline, error: pipeErr } = await supabase
        .from("pipelines")
        .insert({
          user_id: userId,
          account_id: accountId,
          name: trimmedName,
        })
        .select()
        .single();

      if (pipeErr || !pipeline) {
        throw new Error(pipeErr?.message || "Failed to create pipeline");
      }

      const stagesPayload = cleanStages.map((s, idx) => ({
        pipeline_id: pipeline.id,
        name: s.name,
        color: s.color,
        position: idx,
        is_won: Boolean(s.is_won),
        is_lost: Boolean(s.is_lost),
      }));

      const { data: insertedStages, error: stageErr } = await supabase
        .from("pipeline_stages")
        .insert(stagesPayload)
        .select("id, name");

      if (stageErr) {
        await supabase.from("pipelines").delete().eq("id", pipeline.id);
        throw new Error(stageErr.message);
      }

      // Optional suggested classification & internal follow-up rules (never duplicate by name)
      if (installSuggestedRules && selectedTpl.suggestedRules.length > 0) {
        const stageIdByName = new Map(
          (insertedStages ?? []).map((s) => [
            String(s.name).toLowerCase(),
            String(s.id),
          ]),
        );

        const existingRes = await fetch("/api/pipelines/rules");
        const existingJson = existingRes.ok ? await existingRes.json() : null;
        const existingNames = new Set(
          ((existingJson?.rules ?? []) as Array<{ name: string }>).map((r) =>
            r.name.toLowerCase(),
          ),
        );

        for (const r of selectedTpl.suggestedRules) {
          if (existingNames.has(r.name.toLowerCase())) continue;
          const targetStageId = r.target_stage_name
            ? stageIdByName.get(r.target_stage_name.toLowerCase()) ?? null
            : null;
          await fetch("/api/pipelines/rules", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: r.name,
              trigger_event: r.trigger_event,
              condition_logic: "OR",
              conditions: {
                keywords: r.keywords,
                excluded_keywords: r.excluded_keywords ?? [],
                whole_word: true,
              },
              actions: {
                ...(r.set_temperature ? { set_temperature: r.set_temperature } : {}),
                ...(typeof r.score_delta === "number"
                  ? { score_delta: r.score_delta }
                  : {}),
                move_stage_id: targetStageId,
                ...(r.followup
                  ? {
                      create_followup: r.followup,
                    }
                  : {}),
                notify_assigned_agent: Boolean(r.notify_assigned_agent),
                notify_admins: Boolean(r.notify_admins),
              },
              priority: r.priority,
              stop_on_match: true,
              is_active: true,
              is_greeting_rule: false,
            }),
          });
        }
      }

      toast.success(`Created pipeline "${trimmedName}"`);
      onOpenChange(false);
      await onCreated(pipeline as Pipeline);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create pipeline");
    } finally {
      inFlightRef.current = false;
      setCreating(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl max-h-[88vh] flex flex-col overflow-hidden bg-card border-border p-0">
        <DialogHeader className="px-6 pt-5 pb-3 border-b border-border shrink-0">
          <DialogTitle className="flex items-center gap-2 text-foreground">
            <Layers className="size-4 text-primary" />
            Create Pipeline from Template
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Template List */}
            <div className="space-y-2 lg:col-span-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Choose Industry Template
              </p>
              <div className="space-y-2">
                {PIPELINE_TEMPLATES.map((tpl) => {
                  const active = tpl.id === selectedTpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => selectTemplate(tpl)}
                      className={`w-full rounded-xl border p-3 text-left transition-colors ${
                        active
                          ? "border-primary bg-primary/10"
                          : "border-border bg-muted/20 hover:bg-muted/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground">
                          {tpl.name}
                        </span>
                        <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                          {tpl.stages.length} stages
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {tpl.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Preview & Customize */}
            <div className="space-y-4 lg:col-span-7 rounded-xl border border-border bg-muted/15 p-4">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-foreground">
                  Pipeline Name *
                </Label>
                <Input
                  value={pipelineName}
                  onChange={(e) => setPipelineName(e.target.value)}
                  placeholder="Enter pipeline name"
                  className="h-9"
                />
              </div>

              {/* Stage flow preview */}
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-foreground">
                  Stage Flow Preview
                </Label>
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card p-2.5">
                  {stages.map((s, idx) => (
                    <div key={idx} className="inline-flex items-center gap-1.5">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[11px] font-medium text-foreground">
                        <span
                          className="size-2 rounded-full"
                          style={{ backgroundColor: s.color }}
                        />
                        {s.name || "Untitled"}
                        {s.is_won && (
                          <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                            (Won)
                          </span>
                        )}
                        {s.is_lost && (
                          <span className="text-[10px] text-muted-foreground">
                            (Lost)
                          </span>
                        )}
                      </span>
                      {idx < stages.length - 1 && (
                        <ArrowRight className="size-3 text-muted-foreground" />
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Editable Stages */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-medium text-foreground">
                    Customize Stages
                  </Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={addStage}
                    className="h-7 text-xs"
                  >
                    <Plus className="size-3 mr-1" />
                    Add Stage
                  </Button>
                </div>

                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {stages.map((s, idx) => (
                    <div
                      key={idx}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5"
                    >
                      <input
                        type="color"
                        aria-label={`Color for ${s.name}`}
                        value={s.color}
                        onChange={(e) => updateStage(idx, { color: e.target.value })}
                        className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent p-0"
                      />
                      <Input
                        value={s.name}
                        onChange={(e) => updateStage(idx, { name: e.target.value })}
                        className="h-7 flex-1 min-w-[140px] text-xs"
                      />
                      <Button
                        type="button"
                        variant={s.is_won ? "default" : "outline"}
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        onClick={() =>
                          updateStage(idx, {
                            is_won: !s.is_won,
                            is_lost: false,
                          })
                        }
                      >
                        Won
                      </Button>
                      <Button
                        type="button"
                        variant={s.is_lost ? "secondary" : "outline"}
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        onClick={() =>
                          updateStage(idx, {
                            is_lost: !s.is_lost,
                            is_won: false,
                          })
                        }
                      >
                        Lost
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7 text-muted-foreground hover:text-red-500"
                        onClick={() => removeStage(idx)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Optional Suggested Rules */}
              {selectedTpl.suggestedRules.length > 0 && (
                <div className="rounded-lg border border-border bg-card p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
                        <Sparkles className="size-3.5 text-primary" />
                        Install {selectedTpl.suggestedRules.length} suggested classification &amp; internal follow-up rules
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Optional: adds editable rules for this industry without overwriting existing rules or enabling WhatsApp auto-messages.
                      </p>
                    </div>
                    <Switch
                      checked={installSuggestedRules}
                      onCheckedChange={setInstallSuggestedRules}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-card px-6 py-3 shrink-0">
          <p className="text-[11px] text-muted-foreground">
            Creating a pipeline will not overwrite existing pipelines or change your organization&apos;s default pipeline.
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!canEdit || creating}
              onClick={handleCreate}
              className="bg-primary text-primary-foreground"
            >
              {creating ? (
                <Loader2 className="size-4 animate-spin mr-1.5" />
              ) : (
                <Check className="size-4 mr-1.5" />
              )}
              Use This Template
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
