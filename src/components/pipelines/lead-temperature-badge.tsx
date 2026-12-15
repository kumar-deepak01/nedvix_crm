"use client";

import type { LeadTemperature } from "@/types";
import { Flame, Sun, Snowflake, HelpCircle } from "lucide-react";
import { cn } from "@/lib/utils";

const TEMP_STYLES: Record<
  LeadTemperature,
  {
    label: string;
    className: string;
    Icon: typeof Flame;
  }
> = {
  hot: {
    label: "Hot",
    className:
      "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
    Icon: Flame,
  },
  warm: {
    label: "Warm",
    className:
      "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
    Icon: Sun,
  },
  cold: {
    label: "Cold",
    className:
      "border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-400",
    Icon: Snowflake,
  },
  unclassified: {
    label: "Unclassified",
    className:
      "border-border bg-muted/60 text-muted-foreground",
    Icon: HelpCircle,
  },
};

export function LeadTemperatureBadge({
  temperature,
  className,
}: {
  temperature?: LeadTemperature | null;
  className?: string;
}) {
  const key: LeadTemperature =
    temperature && temperature in TEMP_STYLES ? temperature : "unclassified";
  const { label, className: tone, Icon } = TEMP_STYLES[key];

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
        tone,
        className,
      )}
    >
      <Icon className="size-3 shrink-0" />
      {label}
    </span>
  );
}

export function LeadScoreBadge({
  score,
  className,
}: {
  score?: number | null;
  className?: string;
}) {
  const hasScore = typeof score === "number" && Number.isFinite(score);
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums",
        hasScore
          ? "border-primary/30 bg-primary/10 text-primary"
          : "border-border bg-muted/50 text-muted-foreground",
        className,
      )}
    >
      {hasScore ? `Score ${score}` : "Unscored"}
    </span>
  );
}
