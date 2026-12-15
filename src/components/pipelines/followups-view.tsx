"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  MessageSquare,
  RotateCcw,
  Search,
  Sparkles,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { LeadFollowup, LeadFollowupPriority, Profile } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface FollowupsViewProps {
  timeZone?: string | null;
  profiles: Profile[];
  canEdit: boolean;
  onOpenDealInsights: (dealId: string) => void;
}

type BucketKey = "due_today" | "upcoming" | "overdue" | "completed" | "all";

const PRIORITY_STYLES: Record<LeadFollowupPriority, string> = {
  low: "bg-muted text-muted-foreground",
  medium: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  high: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  urgent: "bg-red-500/15 text-red-600 dark:text-red-400",
};

export function FollowupsView({
  timeZone,
  profiles,
  canEdit,
  onOpenDealInsights,
}: FollowupsViewProps) {
  const [followups, setFollowups] = useState<LeadFollowup[]>([]);
  const [summary, setSummary] = useState({
    dueToday: 0,
    upcoming: 0,
    overdue: 0,
    completed: 0,
    total: 0,
  });
  const [loading, setLoading] = useState(true);
  const [bucket, setBucket] = useState<BucketKey>("due_today");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [assignedFilter, setAssignedFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [rescheduleId, setRescheduleId] = useState<string | null>(null);
  const [rescheduleValue, setRescheduleValue] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadFollowups = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        bucket,
        priority: priorityFilter,
        assignedTo: assignedFilter,
        tz: timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      });
      if (search.trim()) qs.set("search", search.trim());

      const res = await fetch(`/api/pipelines/followups?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to load follow-ups");
        return;
      }
      setFollowups(json.followups ?? []);
      if (json.summary) setSummary(json.summary);
    } catch {
      toast.error("Failed to load follow-ups");
    } finally {
      setLoading(false);
    }
  }, [bucket, priorityFilter, assignedFilter, search, timeZone]);

  useEffect(() => {
    loadFollowups();
  }, [loadFollowups]);

  async function handleAction(id: string, action: "complete" | "cancel" | "reopen") {
    setBusyId(id);
    try {
      const res = await fetch(`/api/pipelines/followups/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Action failed");
        return;
      }
      toast.success(
        action === "complete"
          ? "Follow-up marked completed"
          : action === "cancel"
            ? "Follow-up cancelled"
            : "Follow-up reopened",
      );
      await loadFollowups();
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveReschedule(id: string) {
    if (!rescheduleValue) return;
    const parsed = new Date(rescheduleValue);
    if (Number.isNaN(parsed.getTime())) {
      toast.error("Please select a valid date and time");
      return;
    }
    setBusyId(id);
    try {
      const res = await fetch(`/api/pipelines/followups/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ due_at: parsed.toISOString() }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to reschedule");
        return;
      }
      toast.success("Follow-up rescheduled");
      setRescheduleId(null);
      setRescheduleValue("");
      await loadFollowups();
    } finally {
      setBusyId(null);
    }
  }

  const cards: Array<{
    key: BucketKey;
    label: string;
    count: number;
    tone: string;
    ring: string;
    Icon: typeof Clock;
  }> = [
    {
      key: "due_today",
      label: "Due Today",
      count: summary.dueToday,
      tone: "text-amber-500",
      ring: "ring-2 ring-amber-500/40 border-amber-500/40",
      Icon: Clock,
    },
    {
      key: "upcoming",
      label: "Upcoming",
      count: summary.upcoming,
      tone: "text-blue-500",
      ring: "ring-2 ring-blue-500/40 border-blue-500/40",
      Icon: CalendarClock,
    },
    {
      key: "overdue",
      label: "Overdue",
      count: summary.overdue,
      tone: "text-red-500",
      ring: "ring-2 ring-red-500/40 border-red-500/40",
      Icon: AlertTriangle,
    },
    {
      key: "completed",
      label: "Completed",
      count: summary.completed,
      tone: "text-emerald-500",
      ring: "ring-2 ring-emerald-500/40 border-emerald-500/40",
      Icon: CheckCircle2,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {cards.map((c) => {
          const active = bucket === c.key;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => setBucket((prev) => (prev === c.key ? "all" : c.key))}
              className={`rounded-xl border border-border bg-card p-3.5 text-left transition-all hover:bg-muted/40 cursor-pointer ${
                active ? c.ring : ""
              }`}
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{c.label}</span>
                <c.Icon className={`size-4 ${c.tone}`} />
              </div>
              <p className="mt-1.5 text-2xl font-bold tabular-nums text-foreground">
                {c.count}
              </p>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card/60 p-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search follow-up title, deal, or contact..."
            className="h-8 pl-8 text-xs"
          />
        </div>

        <Select value={priorityFilter} onValueChange={(v) => setPriorityFilter(v ?? "all")}>
          <SelectTrigger className="h-8 w-[130px] text-xs">
            <SelectValue placeholder="Priority" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Priorities</SelectItem>
            <SelectItem value="urgent">Urgent</SelectItem>
            <SelectItem value="high">High</SelectItem>
            <SelectItem value="medium">Medium</SelectItem>
            <SelectItem value="low">Low</SelectItem>
          </SelectContent>
        </Select>

        <Select value={assignedFilter} onValueChange={(v) => setAssignedFilter(v ?? "all")}>
          <SelectTrigger className="h-8 w-[160px] text-xs">
            <SelectValue placeholder="Assigned agent" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Agents</SelectItem>
            <SelectItem value="unassigned">Unassigned</SelectItem>
            {profiles.map((p) => (
              <SelectItem key={p.user_id} value={p.user_id}>
                {p.full_name || p.email || p.user_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          size="sm"
          variant={bucket === "all" ? "default" : "outline"}
          className="h-8 text-xs"
          onClick={() => setBucket("all")}
        >
          All ({summary.total})
        </Button>
      </div>

      <div className="rounded-xl border border-border bg-card overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-muted-foreground">
            Loading follow-ups...
          </div>
        ) : followups.length === 0 ? (
          <div className="p-10 text-center text-sm text-muted-foreground">
            No follow-ups match the selected bucket and filters.
          </div>
        ) : (
          <div className="divide-y divide-border">
            {followups.map((fu) => (
              <div
                key={fu.id}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between hover:bg-muted/20"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-sm text-foreground">
                      {fu.title}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${PRIORITY_STYLES[fu.priority]}`}
                    >
                      {fu.priority}
                    </span>
                    {fu.is_overdue && (
                      <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-600 dark:text-red-400">
                        Overdue
                      </span>
                    )}
                    <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
                      {fu.creation_source.replace("_", " ")}
                    </span>
                  </div>

                  {fu.reason && (
                    <p className="text-xs text-muted-foreground">{fu.reason}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span>
                      Due:{" "}
                      <strong className="text-foreground">
                        {new Date(fu.due_at).toLocaleString()}
                      </strong>
                    </span>
                    {fu.deal?.title && (
                      <span>
                        Deal: <strong className="text-foreground">{fu.deal.title}</strong>
                      </span>
                    )}
                    {(fu.contact?.name || fu.contact?.phone) && (
                      <span>
                        Contact:{" "}
                        <strong className="text-foreground">
                          {fu.contact.name || fu.contact.phone}
                        </strong>
                      </span>
                    )}
                    {fu.assignee && (
                      <span>
                        Agent:{" "}
                        <strong className="text-foreground">
                          {fu.assignee.full_name || fu.assignee.email}
                        </strong>
                      </span>
                    )}
                  </div>

                  {rescheduleId === fu.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Input
                        type="datetime-local"
                        value={rescheduleValue}
                        onChange={(e) => setRescheduleValue(e.target.value)}
                        className="h-8 w-56 text-xs"
                      />
                      <Button
                        size="sm"
                        className="h-8 text-xs"
                        disabled={busyId === fu.id || !rescheduleValue}
                        onClick={() => handleSaveReschedule(fu.id)}
                      >
                        Save Time
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 text-xs"
                        onClick={() => {
                          setRescheduleId(null);
                          setRescheduleValue("");
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {fu.deal_id && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1 text-xs"
                      onClick={() => onOpenDealInsights(fu.deal_id)}
                    >
                      <Sparkles className="size-3.5" />
                      Insights
                    </Button>
                  )}
                  {fu.conversation_id && (
                    <Link
                      href={`/inbox?conversation=${encodeURIComponent(fu.conversation_id)}`}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium text-foreground hover:bg-muted"
                    >
                      <MessageSquare className="size-3.5" />
                      Inbox
                      <ExternalLink className="size-3" />
                    </Link>
                  )}
                  {canEdit && fu.status === "pending" && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1 text-xs text-emerald-600 hover:text-emerald-700"
                        disabled={busyId === fu.id}
                        onClick={() => handleAction(fu.id, "complete")}
                      >
                        <CheckCircle2 className="size-3.5" />
                        Complete
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs"
                        disabled={busyId === fu.id}
                        onClick={() => {
                          setRescheduleId(fu.id);
                          setRescheduleValue(fu.due_at.slice(0, 16));
                        }}
                      >
                        Reschedule
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 gap-1 text-xs text-red-500 hover:text-red-600"
                        disabled={busyId === fu.id}
                        onClick={() => handleAction(fu.id, "cancel")}
                      >
                        <XCircle className="size-3.5" />
                        Cancel
                      </Button>
                    </>
                  )}
                  {canEdit && fu.status !== "pending" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1 text-xs"
                      disabled={busyId === fu.id}
                      onClick={() => handleAction(fu.id, "reopen")}
                    >
                      <RotateCcw className="size-3.5" />
                      Reopen
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
