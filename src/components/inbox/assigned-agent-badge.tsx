"use client";

import { cn } from "@/lib/utils";

interface AssignedAgentBadgeProps {
  name?: string | null;
  className?: string;
}

function shortAgentLabel(fullName: string): { initials: string; shortName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { initials: "?", shortName: "" };
  const initials =
    parts.length === 1
      ? parts[0].slice(0, 2).toUpperCase()
      : `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  return { initials, shortName: parts[0] };
}

/**
 * Compact pill showing the assigned agent's initials + first name.
 * Renders nothing when unassigned.
 */
export function AssignedAgentBadge({ name, className }: AssignedAgentBadgeProps) {
  if (!name || !name.trim()) return null;
  const { initials, shortName } = shortAgentLabel(name);

  return (
    <span
      title={name}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground",
        className,
      )}
    >
      <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-primary/15 text-[8px] font-semibold text-primary">
        {initials}
      </span>
      <span className="max-w-20 truncate">{shortName}</span>
    </span>
  );
}
