"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CalendarBookingSettings } from "@/lib/calendar/types";

interface CalendarSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: CalendarBookingSettings;
  onSaved: (next: CalendarBookingSettings) => void;
}

type CapacityPreset = "unlimited" | "2" | "5" | "10" | "20" | "50" | "custom";

function toPreset(max: number | null): CapacityPreset {
  if (max === null) return "unlimited";
  if (["2", "5", "10", "20", "50"].includes(String(max))) {
    return String(max) as CapacityPreset;
  }
  return "custom";
}

export function CalendarSettingsDialog({
  open,
  onOpenChange,
  settings,
  onSaved,
}: CalendarSettingsDialogProps) {
  const [allowOverlapping, setAllowOverlapping] = useState(settings.allow_overlapping);
  const [capacityPreset, setCapacityPreset] = useState<CapacityPreset>(
    toPreset(settings.max_simultaneous),
  );
  const [customMax, setCustomMax] = useState<number>(
    settings.max_simultaneous ?? 3,
  );
  const [showWarning, setShowWarning] = useState(settings.show_overlap_warning);
  const [saving, setSaving] = useState(false);
  const [overlapNotice, setOverlapNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAllowOverlapping(settings.allow_overlapping);
    setCapacityPreset(toPreset(settings.max_simultaneous));
    setCustomMax(settings.max_simultaneous ?? 3);
    setShowWarning(settings.show_overlap_warning);
    setOverlapNotice(null);
  }, [open, settings]);

  const handleSave = async () => {
    if (saving) return;
    const resolvedMax = !allowOverlapping
      ? null
      : capacityPreset === "unlimited"
        ? null
        : capacityPreset === "custom"
          ? Math.max(1, Math.floor(Number(customMax) || 1))
          : Number(capacityPreset);

    setSaving(true);
    try {
      const res = await fetch("/api/calendar/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          allow_overlapping: allowOverlapping,
          max_simultaneous: resolvedMax,
          show_overlap_warning: showWarning,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to save calendar settings.");
        return;
      }
      if (data.existing_overlap_warning) {
        setOverlapNotice(data.existing_overlap_warning);
        toast.warning(data.existing_overlap_warning);
      } else {
        toast.success("Calendar settings saved.");
        onOpenChange(false);
      }
      onSaved(data.settings);
    } catch {
      toast.error("Network error saving calendar settings.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Calendar Settings</DialogTitle>
          <DialogDescription>
            Configure organization-wide booking &amp; scheduling preferences.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Booking &amp; Scheduling Preferences
          </div>

          <div className="flex items-start justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3">
            <div>
              <div className="text-sm font-medium text-foreground">
                Allow Overlapping Meetings
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Allow multiple appointments for the same team member during the same time slot. Useful for group demo classes, webinars and organizations that handle simultaneous meetings.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={allowOverlapping}
              aria-label="Allow Overlapping Meetings"
              onClick={() => setAllowOverlapping((v) => !v)}
              className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                allowOverlapping
                  ? "border-primary bg-primary"
                  : "border-border bg-muted"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                  allowOverlapping ? "translate-x-4" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>

          {allowOverlapping && (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div>
                <Label className="text-xs">Maximum Simultaneous Appointments</Label>
                <Select
                  value={capacityPreset}
                  onValueChange={(v) => v && setCapacityPreset(v as CapacityPreset)}
                >
                  <SelectTrigger className="mt-1 w-full">
                    <SelectValue>
                      {capacityPreset === "unlimited"
                        ? "Unlimited"
                        : capacityPreset === "custom"
                          ? "Custom limit"
                          : `${capacityPreset} appointments`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unlimited">Unlimited</SelectItem>
                    <SelectItem value="2">2 appointments</SelectItem>
                    <SelectItem value="5">5 appointments</SelectItem>
                    <SelectItem value="10">10 appointments</SelectItem>
                    <SelectItem value="20">20 appointments</SelectItem>
                    <SelectItem value="50">50 appointments</SelectItem>
                    <SelectItem value="custom">Custom limit</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {capacityPreset === "custom" && (
                <div>
                  <Label htmlFor="cal-custom-cap" className="text-xs">
                    Custom Simultaneous Limit
                  </Label>
                  <Input
                    id="cal-custom-cap"
                    type="number"
                    min={1}
                    max={1000}
                    value={customMax}
                    onChange={(e) => setCustomMax(Number(e.target.value) || 1)}
                    className="mt-1 w-32"
                  />
                </div>
              )}

              <div className="flex items-start justify-between gap-3 border-t border-border/60 pt-3">
                <div>
                  <div className="text-sm font-medium text-foreground">
                    Show Overlap Warning
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Inform counsellors when other appointments exist during the selected time without blocking valid bookings.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showWarning}
                  aria-label="Show Overlap Warning"
                  onClick={() => setShowWarning((v) => !v)}
                  className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                    showWarning
                      ? "border-primary bg-primary"
                      : "border-border bg-muted"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                      showWarning ? "translate-x-4" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
            </div>
          )}

          {overlapNotice && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{overlapNotice}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Close
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving}>
            {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Save Preferences
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
