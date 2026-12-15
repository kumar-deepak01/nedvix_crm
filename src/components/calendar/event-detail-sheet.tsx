"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import {
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  Link2,
  Loader2,
  MapPin,
  MessageSquare,
  Pencil,
  Phone,
  User,
  UserX,
  Video,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  TERMINAL_EVENT_STATUSES,
  type CalendarEvent,
  type CalendarEventHistoryEntry,
  type CalendarEventStatus,
} from "@/lib/calendar/types";

interface EventDetailSheetProps {
  eventId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canWrite: boolean;
  onEdit: (event: CalendarEvent) => void;
  onUpdated: () => void;
}

const STATUS_BADGE: Record<CalendarEventStatus, { label: string; className: string }> = {
  scheduled: { label: "Scheduled", className: "bg-blue-500/10 text-blue-400 border-blue-500/30" },
  pending_confirmation: { label: "Pending Confirmation", className: "bg-amber-500/10 text-amber-400 border-amber-500/30" },
  confirmed: { label: "Confirmed", className: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" },
  in_progress: { label: "In Progress", className: "bg-indigo-500/10 text-indigo-400 border-indigo-500/30" },
  completed: { label: "Completed", className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" },
  cancelled: { label: "Cancelled", className: "bg-red-500/10 text-red-400 border-red-500/30" },
  no_show: { label: "No-show", className: "bg-zinc-500/15 text-zinc-400 border-zinc-500/30" },
};

export function EventDetailSheet({
  eventId,
  open,
  onOpenChange,
  canWrite,
  onEdit,
  onUpdated,
}: EventDetailSheetProps) {
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const [history, setHistory] = useState<CalendarEventHistoryEntry[]>([]);
  const [confirmCancel, setConfirmCancel] = useState(false);

  useEffect(() => {
    if (!open || !eventId) {
      setEvent(null);
      setHistory([]);
      setConfirmCancel(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetch(`/api/calendar/events/${eventId}`)
      .then(async (r) => {
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          throw new Error(d.error || "Failed to load event details.");
        }
        return r.json();
      })
      .then((data) => {
        if (!cancelled) {
          setEvent(data.event);
          setHistory(data.history ?? []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(err instanceof Error ? err.message : "Failed to load event.");
          onOpenChange(false);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, eventId, onOpenChange]);

  const handleStatusChange = async (nextStatus: CalendarEventStatus) => {
    if (!event || acting) return;
    setActing(true);
    try {
      const res = await fetch(`/api/calendar/events/${event.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Status update failed.");
        return;
      }
      setEvent(data.event);
      setConfirmCancel(false);
      toast.success(`Marked as ${STATUS_BADGE[nextStatus].label}.`);
      onUpdated();
    } catch {
      toast.error("Network error updating event.");
    } finally {
      setActing(false);
    }
  };

  const durationMins = event
    ? Math.max(
        1,
        Math.round(
          (new Date(event.end_at).getTime() - new Date(event.start_at).getTime()) /
            60000,
        ),
      )
    : 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{event?.title || "Event Details"}</SheetTitle>
          <SheetDescription>
            {event?.event_type?.name || event?.event_type_slug || "Appointment"}
          </SheetDescription>
        </SheetHeader>

        {loading || !event ? (
          <div className="flex h-48 items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="mt-4 space-y-5 px-4 pb-6">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className={STATUS_BADGE[event.status].className}>
                {STATUS_BADGE[event.status].label}
              </Badge>
              <Badge variant="outline" className="capitalize">
                Priority: {event.priority}
              </Badge>
              {event.event_type && (
                <Badge variant="outline" className="gap-1.5">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: event.event_type.color }}
                  />
                  {event.event_type.name}
                </Badge>
              )}
            </div>

            <div className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3 text-sm">
              <div className="flex items-center gap-2 text-foreground">
                <Calendar className="h-4 w-4 text-muted-foreground" />
                <span>
                  {event.all_day
                    ? `${format(new Date(event.start_at), "PP")} (All day)`
                    : `${format(new Date(event.start_at), "PP hh:mm a")} — ${format(new Date(event.end_at), "hh:mm a")}`}
                </span>
              </div>
              {!event.all_day && (
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Clock className="h-4 w-4" />
                  <span>{durationMins} minutes</span>
                </div>
              )}
              <div className="flex items-center gap-2 text-muted-foreground">
                {event.meeting_mode === "online" ? (
                  <Video className="h-4 w-4" />
                ) : event.meeting_mode === "phone" ? (
                  <Phone className="h-4 w-4" />
                ) : (
                  <MapPin className="h-4 w-4" />
                )}
                <span className="capitalize">{event.meeting_mode}</span>
              </div>
              {event.meeting_link && (
                <div className="flex items-center gap-2">
                  <Link2 className="h-4 w-4 text-muted-foreground" />
                  <a
                    href={event.meeting_link}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    Join meeting <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}
              {event.location && (
                <div className="flex items-center gap-2 text-muted-foreground">
                  <MapPin className="h-4 w-4" />
                  <span>{event.location}</span>
                </div>
              )}
            </div>

            <div className="space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Assigned to</span>
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <User className="h-3.5 w-3.5 text-muted-foreground" />
                  {event.assigned_user?.full_name ||
                    event.assigned_user?.email ||
                    "Unassigned"}
                </span>
              </div>

              {event.contact && (
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Contact</span>
                  <Link
                    href="/contacts"
                    className="font-medium text-primary hover:underline"
                  >
                    {event.contact.name || event.contact.phone}
                  </Link>
                </div>
              )}

              {event.deal && (
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Deal</span>
                  <Link
                    href="/pipelines"
                    className="font-medium text-primary hover:underline"
                  >
                    {event.deal.title}
                  </Link>
                </div>
              )}

              {event.conversation_id && (
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Conversation</span>
                  <Link
                    href={`/inbox?c=${event.conversation_id}`}
                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                  >
                    <MessageSquare className="h-3.5 w-3.5" /> Open Inbox
                  </Link>
                </div>
              )}
            </div>

            {event.description && (
              <div>
                <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Description
                </h4>
                <p className="whitespace-pre-wrap text-sm text-foreground">
                  {event.description}
                </p>
              </div>
            )}

            {event.notes && (
              <div>
                <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Internal Notes
                </h4>
                <p className="whitespace-pre-wrap rounded-md border border-border bg-muted/30 p-2.5 text-sm text-foreground">
                  {event.notes}
                </p>
              </div>
            )}

            {canWrite && (
              <div className="space-y-2 border-t border-border pt-4">
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      onOpenChange(false);
                      onEdit(event);
                    }}
                  >
                    <Pencil className="mr-1.5 h-3.5 w-3.5" />
                    Edit / Reschedule
                  </Button>

                  {!TERMINAL_EVENT_STATUSES.has(event.status) && (
                    <>
                      {event.status !== "confirmed" && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={acting}
                          onClick={() => handleStatusChange("confirmed")}
                        >
                          <CheckCircle2 className="mr-1.5 h-3.5 w-3.5 text-emerald-400" />
                          Confirm
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={acting}
                        onClick={() => handleStatusChange("completed")}
                      >
                        <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                        Complete
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={acting}
                        onClick={() => handleStatusChange("no_show")}
                      >
                        <UserX className="mr-1.5 h-3.5 w-3.5" />
                        No-show
                      </Button>
                      {!confirmCancel ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={acting}
                          onClick={() => setConfirmCancel(true)}
                          className="text-red-400 hover:bg-red-500/10"
                        >
                          <XCircle className="mr-1.5 h-3.5 w-3.5" />
                          Cancel Event
                        </Button>
                      ) : (
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={acting}
                          onClick={() => handleStatusChange("cancelled")}
                        >
                          Confirm Cancellation
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {history.length > 0 && (
              <div className="border-t border-border pt-4">
                <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Activity History
                </h4>
                <div className="space-y-1.5 text-xs text-muted-foreground">
                  {history.map((h) => (
                    <div key={h.id} className="flex items-center justify-between">
                      <span className="capitalize">{h.action.replace("_", " ")}</span>
                      <span>{format(new Date(h.created_at), "PP p")}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
