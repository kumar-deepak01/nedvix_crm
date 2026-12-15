"use client";

import { useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import type { CalendarEventType } from "@/lib/calendar/types";

interface EventTypesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventTypes: CalendarEventType[];
  onChanged: () => void;
}

export function EventTypesDialog({
  open,
  onOpenChange,
  eventTypes,
  onChanged,
}: EventTypesDialogProps) {
  const [name, setName] = useState("");
  const [color, setColor] = useState("#6366f1");
  const [duration, setDuration] = useState(30);
  const [blocksAvailability, setBlocksAvailability] = useState(true);
  const [saving, setSaving] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/calendar/event-types", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          color,
          default_duration_minutes: duration,
          blocks_availability: blocksAvailability,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to create event type.");
        return;
      }
      toast.success("Event type added.");
      setName("");
      onChanged();
    } catch {
      toast.error("Network error creating event type.");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (et: CalendarEventType) => {
    try {
      const res = await fetch(`/api/calendar/event-types/${et.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: !et.is_active }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to update event type.");
        return;
      }
      onChanged();
    } catch {
      toast.error("Network error updating event type.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Manage Event Types</DialogTitle>
          <DialogDescription>
            Customize appointment categories, colors, default durations, and availability blocking.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleCreate} className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Label htmlFor="et-name">New Event Type</Label>
              <Input
                id="et-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Onboarding Call"
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="et-color">Color</Label>
              <Input
                id="et-color"
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                className="mt-1 h-9 p-1"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Label htmlFor="et-duration" className="text-xs">
                Default (mins)
              </Label>
              <Input
                id="et-duration"
                type="number"
                min={5}
                max={1440}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value) || 30)}
                className="h-8 w-20"
              />
            </div>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={blocksAvailability}
                onChange={(e) => setBlocksAvailability(e.target.checked)}
                className="h-3.5 w-3.5"
              />
              Blocks availability
            </label>
            <Button type="submit" size="sm" disabled={saving || !name.trim()}>
              {saving ? (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="mr-1 h-3.5 w-3.5" />
              )}
              Add
            </Button>
          </div>
        </form>

        <div className="space-y-2">
          {eventTypes.map((et) => (
            <div
              key={et.id}
              className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm"
            >
              <div className="flex items-center gap-2.5">
                <span
                  className="h-3 w-3 rounded-full"
                  style={{ backgroundColor: et.color }}
                />
                <div>
                  <div className="font-medium">{et.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {et.default_duration_minutes}m ·{" "}
                    {et.blocks_availability ? "Blocks slot" : "Non-blocking"}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {et.is_system && (
                  <Badge variant="outline" className="text-[10px]">
                    Default
                  </Badge>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => handleToggleActive(et)}
                >
                  {et.is_active ? "Disable" : "Enable"}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
