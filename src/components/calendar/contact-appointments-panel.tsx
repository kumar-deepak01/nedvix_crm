"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import {
  Calendar,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Pencil,
  User,
  UserX,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  TERMINAL_EVENT_STATUSES,
  type CalendarAssignedMember,
  type CalendarEvent,
  type CalendarEventStatus,
  type CalendarEventType,
} from "@/lib/calendar/types";
import { EventFormDialog } from "./event-form-dialog";

interface ContactAppointmentsPanelProps {
  contactId: string;
  canWrite: boolean;
  canAssignOthers: boolean;
  currentUserId: string | null;
  eventTypes: CalendarEventType[];
  members: CalendarAssignedMember[];
  refreshKey?: number;
}

export function ContactAppointmentsPanel({
  contactId,
  canWrite,
  canAssignOthers,
  currentUserId,
  eventTypes,
  members,
  refreshKey = 0,
}: ContactAppointmentsPanelProps) {
  const [appointments, setAppointments] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [editOpen, setEditOpen] = useState(false);

  const loadAppointments = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/calendar/contacts/${contactId}/appointments`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to load appointments.");
        return;
      }
      setAppointments(data.appointments ?? []);
    } catch {
      toast.error("Network error loading appointments.");
    } finally {
      setLoading(false);
    }
  }, [contactId]);

  useEffect(() => {
    void loadAppointments();
  }, [loadAppointments, refreshKey]);

  const handleStatusUpdate = async (
    eventId: string,
    status: CalendarEventStatus,
  ) => {
    setActingId(eventId);
    try {
      const res = await fetch(`/api/calendar/events/${eventId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to update appointment.");
        return;
      }
      toast.success(`Appointment marked as ${status.replace("_", " ")}.`);
      setConfirmCancelId(null);
      void loadAppointments();
    } catch {
      toast.error("Network error updating appointment.");
    } finally {
      setActingId(null);
    }
  };

  const { upcoming, previous } = useMemo(() => {
    const nowMs = Date.now();
    const up: CalendarEvent[] = [];
    const prev: CalendarEvent[] = [];
    for (const ev of appointments) {
      if (
        !TERMINAL_EVENT_STATUSES.has(ev.status) &&
        new Date(ev.end_at).getTime() >= nowMs
      ) {
        up.push(ev);
      } else {
        prev.push(ev);
      }
    }
    return { upcoming: up, previous: prev };
  }, [appointments]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (appointments.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-muted/20 p-6 text-center text-xs text-muted-foreground">
        No appointments scheduled for this contact yet.
      </div>
    );
  }

  const renderCard = (ev: CalendarEvent) => (
    <div
      key={ev.id}
      className="rounded-lg border border-border bg-card p-3 space-y-2 text-xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-foreground">
            {ev.title}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-muted-foreground">
            <span>{ev.event_type?.name || ev.event_type_slug}</span>
            <span>·</span>
            <span>
              {ev.all_day
                ? format(new Date(ev.start_at), "PP")
                : `${format(new Date(ev.start_at), "PP hh:mm a")} - ${format(new Date(ev.end_at), "hh:mm a")}`}
            </span>
          </div>
        </div>
        <Badge variant="outline" className="shrink-0 capitalize">
          {ev.status.replace("_", " ")}
        </Badge>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <User className="h-3 w-3" />
          {ev.assigned_user?.full_name || ev.assigned_user?.email || "Unassigned"}
        </span>
        <Link
          href="/calendar"
          className="inline-flex items-center gap-1 text-primary hover:underline"
        >
          <Calendar className="h-3 w-3" /> Open in Calendar{" "}
          <ExternalLink className="h-2.5 w-2.5" />
        </Link>
      </div>

      {canWrite && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => {
              setEditingEvent(ev);
              setEditOpen(true);
            }}
          >
            <Pencil className="mr-1 h-3 w-3" />
            Reschedule
          </Button>

          {!TERMINAL_EVENT_STATUSES.has(ev.status) && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={actingId === ev.id}
                onClick={() => handleStatusUpdate(ev.id, "completed")}
              >
                <CheckCircle2 className="mr-1 h-3 w-3 text-emerald-400" />
                Complete
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={actingId === ev.id}
                onClick={() => handleStatusUpdate(ev.id, "no_show")}
              >
                <UserX className="mr-1 h-3 w-3" />
                No-show
              </Button>
              {confirmCancelId === ev.id ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  disabled={actingId === ev.id}
                  onClick={() => handleStatusUpdate(ev.id, "cancelled")}
                >
                  Confirm Cancel
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-red-400 hover:bg-red-500/10"
                  disabled={actingId === ev.id}
                  onClick={() => setConfirmCancelId(ev.id)}
                >
                  <XCircle className="mr-1 h-3 w-3" />
                  Cancel
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {upcoming.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Upcoming ({upcoming.length})
          </h4>
          <div className="space-y-2">{upcoming.map(renderCard)}</div>
        </div>
      )}

      {previous.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Previous ({previous.length})
          </h4>
          <div className="space-y-2">{previous.map(renderCard)}</div>
        </div>
      )}

      <EventFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        eventTypes={eventTypes}
        members={members}
        currentUserId={currentUserId}
        canAssignOthers={canAssignOthers}
        initialEvent={editingEvent}
        onSaved={() => void loadAppointments()}
      />
    </div>
  );
}
