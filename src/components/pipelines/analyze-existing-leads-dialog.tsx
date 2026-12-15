"use client";

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface AnalyzeExistingLeadsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pipelineId: string;
  timeZone?: string | null;
  onCompleted: () => void;
}

export function AnalyzeExistingLeadsDialog({
  open,
  onOpenChange,
  pipelineId,
  timeZone,
  onCompleted,
}: AnalyzeExistingLeadsDialogProps) {
  const [dateRange, setDateRange] = useState("today");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [running, setRunning] = useState(false);
  const [preview, setPreview] = useState<{
    eligibleCount: number;
    mode: string;
    estimatedRequests: number;
    dailyLimit: number;
    monthlyLimit: number;
    dailyRemaining: number;
    monthlyRemaining: number;
  } | null>(null);

  async function handlePreview() {
    if (!pipelineId) return;
    setLoadingPreview(true);
    setPreview(null);
    try {
      const res = await fetch("/api/pipelines/leads/analyze-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pipelineId,
          dateRange,
          fromDate: dateRange === "custom" ? fromDate || null : null,
          toDate: dateRange === "custom" ? toDate || null : null,
          timeZone:
            timeZone ||
            (typeof Intl !== "undefined"
              ? Intl.DateTimeFormat().resolvedOptions().timeZone
              : "UTC"),
          preview: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to preview eligible leads");
        return;
      }
      setPreview(json);
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleConfirmRun() {
    if (!pipelineId || !preview || preview.eligibleCount === 0) return;
    setRunning(true);
    try {
      const res = await fetch("/api/pipelines/leads/analyze-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pipelineId,
          dateRange,
          fromDate: dateRange === "custom" ? fromDate || null : null,
          toDate: dateRange === "custom" ? toDate || null : null,
          timeZone:
            timeZone ||
            (typeof Intl !== "undefined"
              ? Intl.DateTimeFormat().resolvedOptions().timeZone
              : "UTC"),
          preview: false,
          confirmed: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Batch analysis failed");
        return;
      }
      toast.success(`Analyzed ${json.processedCount ?? 0} leads`);
      setPreview(null);
      onCompleted();
      onOpenChange(false);
    } finally {
      setRunning(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md bg-card border-border">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-foreground">
            <Sparkles className="size-4 text-primary" />
            Analyze Existing Leads with AI
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3 py-2 text-xs">
          <p className="text-muted-foreground">
            Run controlled AI classification on existing open deals with WhatsApp context.
            No deals are created and no WhatsApp messages are sent.
          </p>

          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Lead Created Date Range</Label>
            <Select
              value={dateRange}
              onValueChange={(v) => {
                setDateRange(v ?? "today");
                setPreview(null);
              }}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="today">Today</SelectItem>
                <SelectItem value="last_7_days">Last 7 Days</SelectItem>
                <SelectItem value="last_30_days">Last 30 Days</SelectItem>
                <SelectItem value="custom">Custom Range</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {dateRange === "custom" && (
            <div className="grid grid-cols-2 gap-2">
              <Input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setPreview(null);
                }}
                className="h-8 text-xs"
              />
              <Input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setPreview(null);
                }}
                className="h-8 text-xs"
              />
            </div>
          )}

          {!preview ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handlePreview}
              disabled={loadingPreview}
              className="w-full"
            >
              {loadingPreview && <Loader2 className="size-3.5 animate-spin mr-1.5" />}
              Preview Eligible Leads & Quota
            </Button>
          ) : (
            <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Eligible Leads (max 25/batch):</span>
                <strong className="text-foreground">{preview.eligibleCount}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Active AI Mode:</span>
                <strong className="uppercase text-foreground">{preview.mode}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Estimated AI Requests:</span>
                <strong className="text-foreground">{preview.estimatedRequests}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Quota Remaining (Day / Month):</span>
                <strong className="text-foreground">
                  {preview.dailyRemaining} / {preview.monthlyRemaining}
                </strong>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {preview && preview.eligibleCount > 0 && (
            <Button onClick={handleConfirmRun} disabled={running}>
              {running && <Loader2 className="size-3.5 animate-spin mr-1.5" />}
              Confirm & Run AI Analysis
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
