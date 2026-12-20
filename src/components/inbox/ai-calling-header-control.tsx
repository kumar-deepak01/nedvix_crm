"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Phone, ChevronDown, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";

interface AiCallingStatusState {
  configured: boolean;
  enabled: boolean;
  status: string;
  delay_minutes: number;
  provider_name: string;
  can_manage: boolean;
}

const DELAY_OPTIONS = [
  { label: "Immediately", value: 0 },
  { label: "1 minute", value: 1 },
  { label: "2 minutes", value: 2 },
  { label: "5 minutes", value: 5 },
  { label: "10 minutes", value: 10 },
  { label: "15 minutes", value: 15 },
  { label: "30 minutes", value: 30 },
  { label: "1 hour", value: 60 },
];

export const AI_CALLING_UPDATED_EVENT = "nedvix:ai-calling-updated";

export function AiCallingHeaderControl() {
  const [state, setState] = useState<AiCallingStatusState | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/integrations/ai-calling/status", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as AiCallingStatusState;
      setState(json);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void load();
    const onUpdated = () => void load();
    window.addEventListener(AI_CALLING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(AI_CALLING_UPDATED_EVENT, onUpdated);
  }, [load]);

  const handleUpdate = async (patch: { enabled?: boolean; delay_minutes?: number }) => {
    if (!state || !state.can_manage || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/integrations/ai-calling/status", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error ?? "Failed to update AI Calling");
        return;
      }
      setState((prev) =>
        prev
          ? {
              ...prev,
              enabled: json.enabled,
              delay_minutes: json.delay_minutes,
            }
          : prev,
      );
      window.dispatchEvent(new Event(AI_CALLING_UPDATED_EVENT));
      if (patch.enabled === false) {
        toast.success(
          json.cancelled_calls > 0
            ? `AI Calling turned OFF (${json.cancelled_calls} pending call(s) cancelled)`
            : "AI Calling turned OFF",
        );
      } else if (patch.enabled === true) {
        toast.success("AI Calling turned ON");
      } else {
        toast.success("AI Calling delay updated");
      }
    } catch {
      toast.error("Failed to update AI Calling");
    } finally {
      setSaving(false);
    }
  };

  const configured = state?.configured ?? false;
  const enabled = state?.enabled ?? false;
  const canManage = state?.can_manage ?? false;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="AI Calling controls"
        className={cn(
          "ml-auto inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors",
          enabled
            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
            : "border-border bg-background text-muted-foreground hover:text-foreground",
        )}
      >
        <Phone className="h-3.5 w-3.5 shrink-0" />
        <span className="hidden sm:inline">AI Calling</span>
        <span
          className={cn(
            "rounded px-1 py-0.5 text-[10px] font-semibold uppercase",
            !configured
              ? "bg-muted text-muted-foreground"
              : enabled
                ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                : "bg-muted text-muted-foreground",
          )}
        >
          {!configured ? "Setup" : enabled ? "ON" : "OFF"}
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        className="w-72 space-y-3 border-border bg-popover p-3 text-popover-foreground"
      >
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold">AI Voice Calling</p>
            <p className="text-[11px] text-muted-foreground">
              {!configured
                ? "Setup Required"
                : enabled
                  ? "Connected & Active"
                  : "Connected (Paused)"}
            </p>
          </div>
          <Switch
            checked={enabled}
            disabled={!configured || !canManage || saving}
            onCheckedChange={(checked) => void handleUpdate({ enabled: checked })}
            aria-label="Enable AI Calling"
          />
        </div>

        <div className="space-y-1">
          <label className="text-[11px] font-medium text-muted-foreground">
            Call Delay
          </label>
          <select
            value={state?.delay_minutes ?? 5}
            disabled={!configured || !canManage || saving}
            onChange={(e) =>
              void handleUpdate({ delay_minutes: Number(e.target.value) })
            }
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground disabled:opacity-60"
          >
            {DELAY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {!canManage && (
          <p className="text-[11px] text-muted-foreground">
            Only organization owners and admins can change calling settings.
          </p>
        )}

        {canManage && (
          <Link
            href="/settings?tab=integrations"
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
          >
            <Settings2 className="h-3.5 w-3.5" />
            Manage Settings
          </Link>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
