"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, Search } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  CALENDAR_EVENT_PRIORITIES,
  CALENDAR_EVENT_STATUSES,
  CALENDAR_MEETING_MODES,
  type CalendarAssignedMember,
  type CalendarEvent,
  type CalendarEventPriority,
  type CalendarEventStatus,
  type CalendarEventType,
  type CalendarLinkedContact,
  type CalendarLinkedDeal,
  type CalendarMeetingMode,
} from "@/lib/calendar/types";
import { toAllDayStorageRange } from "@/lib/calendar/validation";

interface EventFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventTypes: CalendarEventType[];
  members: CalendarAssignedMember[];
  currentUserId: string | null;
  canAssignOthers: boolean;
  initialEvent?: CalendarEvent | null;
  initialStart?: Date | null;
  initialEnd?: Date | null;
  initialAllDay?: boolean;
  onSaved: () => void;
}

function toLocalDateInput(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toLocalTimeInput(date: Date): string {
  const h = String(date.getHours()).padStart(2, "0");
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60000);
}

const STATUS_LABELS: Record<CalendarEventStatus, string> = {
  scheduled: "Scheduled",
  pending_confirmation: "Pending Confirmation",
  confirmed: "Confirmed",
  in_progress: "In Progress",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "No-show",
};

const PRIORITY_LABELS: Record<CalendarEventPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};

const MODE_LABELS: Record<CalendarMeetingMode, string> = {
  online: "Online",
  offline: "Offline",
  phone: "Phone Call",
};

export function EventFormDialog({
  open,
  onOpenChange,
  eventTypes,
  members,
  currentUserId,
  canAssignOthers,
  initialEvent,
  initialStart,
  initialEnd,
  initialAllDay = false,
  onSaved,
}: EventFormDialogProps) {
  const isEditing = Boolean(initialEvent);

  const [title, setTitle] = useState("");
  const [eventTypeId, setEventTypeId] = useState<string>("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<CalendarEventPriority>("normal");
  const [status, setStatus] = useState<CalendarEventStatus>("scheduled");
  const [allDay, setAllDay] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [startTime, setStartTime] = useState("09:00");
  const [endDate, setEndDate] = useState("");
  const [endTime, setEndTime] = useState("09:30");
  const [assignedUserId, setAssignedUserId] = useState<string>("");
  const [contactId, setContactId] = useState<string>("");
  const [dealId, setDealId] = useState<string>("");
  const [meetingMode, setMeetingMode] = useState<CalendarMeetingMode>("online");
  const [meetingLink, setMeetingLink] = useState("");
  const [location, setLocation] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  const [contactSearch, setContactSearch] = useState("");
  const [contacts, setContacts] = useState<CalendarLinkedContact[]>([]);
  const [deals, setDeals] = useState<Array<CalendarLinkedDeal & { contact_id?: string }>>([]);

  useEffect(() => {
    if (!open) return;

    if (initialEvent) {
      const s = new Date(initialEvent.start_at);
      const e = new Date(initialEvent.end_at);
      setTitle(initialEvent.title);
      setEventTypeId(initialEvent.event_type_id ?? eventTypes[0]?.id ?? "");
      setDescription(initialEvent.description ?? "");
      setPriority(initialEvent.priority);
      setStatus(initialEvent.status);
      setAllDay(initialEvent.all_day);
      setStartDate(initialEvent.all_day ? initialEvent.start_at.slice(0, 10) : toLocalDateInput(s));
      setStartTime(toLocalTimeInput(s));
      setEndDate(initialEvent.all_day ? initialEvent.end_at.slice(0, 10) : toLocalDateInput(e));
      setEndTime(toLocalTimeInput(e));
      setAssignedUserId(initialEvent.assigned_user_id ?? "");
      setContactId(initialEvent.contact_id ?? "");
      setDealId(initialEvent.deal_id ?? "");
      setMeetingMode(initialEvent.meeting_mode);
      setMeetingLink(initialEvent.meeting_link ?? "");
      setLocation(initialEvent.location ?? "");
      setNotes(initialEvent.notes ?? "");
    } else {
      const defaultType = eventTypes[0];
      const baseStart = initialStart ?? new Date();
      const defaultDuration = defaultType?.default_duration_minutes ?? 30;
      const baseEnd = initialEnd ?? addMinutes(baseStart, defaultDuration);
      setTitle("");
      setEventTypeId(defaultType?.id ?? "");
      setDescription("");
      setPriority("normal");
      setStatus("scheduled");
      setAllDay(initialAllDay);
      setStartDate(toLocalDateInput(baseStart));
      setStartTime(toLocalTimeInput(baseStart));
      setEndDate(toLocalDateInput(baseEnd));
      setEndTime(toLocalTimeInput(baseEnd));
      setAssignedUserId(currentUserId ?? "");
      setContactId("");
      setDealId("");
      setMeetingMode("online");
      setMeetingLink("");
      setLocation("");
      setNotes("");
    }
    setContactSearch("");
  }, [open, initialEvent, initialStart, initialEnd, initialAllDay, eventTypes, currentUserId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const params = new URLSearchParams();
    if (contactSearch.trim()) params.set("contact_search", contactSearch.trim());
    if (contactId) params.set("contact_id", contactId);
    fetch(`/api/calendar/options?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setContacts(data.contacts ?? []);
          setDeals(data.deals ?? []);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, contactSearch, contactId]);

  const computedDurationLabel = useMemo(() => {
    if (!startDate || !endDate) return null;
    const startIso = allDay ? `${startDate}T00:00:00` : `${startDate}T${startTime || "00:00"}:00`;
    const endIso = allDay ? `${endDate}T23:59:59` : `${endDate}T${endTime || "00:00"}:00`;
    const diffMs = new Date(endIso).getTime() - new Date(startIso).getTime();
    if (!Number.isFinite(diffMs) || diffMs <= 0) return "Invalid range";
    const mins = Math.round(diffMs / 60000);
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }, [startDate, startTime, endDate, endTime, allDay]);

  const handleTypeChange = (nextTypeId: string) => {
    setEventTypeId(nextTypeId);
    if (!isEditing && !allDay && startDate && startTime) {
      const selected = eventTypes.find((t) => t.id === nextTypeId);
      if (selected) {
        const s = new Date(`${startDate}T${startTime}:00`);
        if (Number.isFinite(s.getTime())) {
          const e = addMinutes(s, selected.default_duration_minutes);
          setEndDate(toLocalDateInput(e));
          setEndTime(toLocalTimeInput(e));
        }
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!title.trim()) {
      toast.error("Event title is required.");
      return;
    }

    let startIso: string;
    let endIso: string;
    if (allDay) {
      const range = toAllDayStorageRange(startDate, endDate);
      if (!range) {
        toast.error("Please select valid start and end dates.");
        return;
      }
      startIso = range.startIso;
      endIso = range.endIso;
    } else {
      const startLocal = new Date(`${startDate}T${startTime}:00`);
      const endLocal = new Date(`${endDate}T${endTime}:00`);
      if (!Number.isFinite(startLocal.getTime()) || !Number.isFinite(endLocal.getTime())) {
        toast.error("Please select valid start and end dates.");
        return;
      }
      if (endLocal.getTime() <= startLocal.getTime()) {
        toast.error("End time must be after start time.");
        return;
      }
      startIso = startLocal.toISOString();
      endIso = endLocal.toISOString();
    }

    const payload = {
      title: title.trim(),
      event_type_id: eventTypeId || null,
      description: description.trim() || null,
      start_at: startIso,
      end_at: endIso,
      all_day: allDay,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      status,
      priority,
      assigned_user_id: assignedUserId || null,
      contact_id: contactId || null,
      deal_id: dealId || null,
      meeting_mode: meetingMode,
      meeting_link: meetingLink.trim() || null,
      location: location.trim() || null,
      notes: notes.trim() || null,
    };

    setSaving(true);
    try {
      const res = await fetch(
        isEditing ? `/api/calendar/events/${initialEvent!.id}` : "/api/calendar/events",
        {
          method: isEditing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to save event.");
        return;
      }
      toast.success(isEditing ? "Event updated." : "Event created.");
      onOpenChange(false);
      onSaved();
    } catch {
      toast.error("Network error while saving event.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isEditing ? "Edit Event" : "Create Calendar Event"}</DialogTitle>
          <DialogDescription>
            Schedule an appointment, call, or meeting in your workspace calendar.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label htmlFor="cal-title">Title *</Label>
              <Input
                id="cal-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Product Demo with Acme"
                required
                className="mt-1"
              />
            </div>

            <div>
              <Label>Event Type</Label>
              <Select value={eventTypeId} onValueChange={(v) => v && handleTypeChange(v)}>
                <SelectTrigger className="mt-1 w-full">
                  <SelectValue>
                    {eventTypes.find((et) => et.id === eventTypeId)?.name ?? "Select event type"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {eventTypes.map((et) => (
                    <SelectItem key={et.id} value={et.id}>
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: et.color }}
                        />
                        {et.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>Priority</Label>
                <Select
                  value={priority}
                  onValueChange={(v) => setPriority(v as CalendarEventPriority)}
                >
                  <SelectTrigger className="mt-1 w-full">
                    <SelectValue>{PRIORITY_LABELS[priority]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {CALENDAR_EVENT_PRIORITIES.map((p) => (
                      <SelectItem key={p} value={p}>
                        {PRIORITY_LABELS[p]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Status</Label>
                <Select
                  value={status}
                  onValueChange={(v) => setStatus(v as CalendarEventStatus)}
                >
                  <SelectTrigger className="mt-1 w-full">
                    <SelectValue>{STATUS_LABELS[status]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {CALENDAR_EVENT_STATUSES.map((s) => (
                      <SelectItem key={s} value={s}>
                        {STATUS_LABELS[s]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <input
                  id="cal-all-day"
                  type="checkbox"
                  checked={allDay}
                  onChange={(e) => setAllDay(e.target.checked)}
                  className="h-4 w-4 rounded border-border"
                />
                <Label htmlFor="cal-all-day" className="cursor-pointer">
                  All-day event
                </Label>
              </div>
              {computedDurationLabel && (
                <Badge variant="outline" className="text-xs">
                  Duration: {computedDurationLabel}
                </Badge>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <Label htmlFor="cal-start-date">Start Date</Label>
                <Input
                  id="cal-start-date"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  required
                  className="mt-1"
                />
              </div>
              {!allDay && (
                <div>
                  <Label htmlFor="cal-start-time">Start Time</Label>
                  <Input
                    id="cal-start-time"
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    required
                    className="mt-1"
                  />
                </div>
              )}
              <div>
                <Label htmlFor="cal-end-date">End Date</Label>
                <Input
                  id="cal-end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  required
                  className="mt-1"
                />
              </div>
              {!allDay && (
                <div>
                  <Label htmlFor="cal-end-time">End Time</Label>
                  <Input
                    id="cal-end-time"
                    type="time"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    required
                    className="mt-1"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label>Assigned Team Member</Label>
              <Select
                value={assignedUserId || "__unassigned__"}
                onValueChange={(v) => setAssignedUserId(!v || v === "__unassigned__" ? "" : v)}
                disabled={!canAssignOthers}
              >
                <SelectTrigger className="mt-1 w-full">
                  <SelectValue>
                    {!assignedUserId
                      ? "Unassigned"
                      : (() => {
                          const m = members.find((mem) => mem.user_id === assignedUserId);
                          return m?.full_name || m?.email || "Assigned";
                        })()}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__unassigned__">Unassigned</SelectItem>
                  {members.map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>
                      {m.full_name || m.email || m.user_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Meeting Mode</Label>
              <Select
                value={meetingMode}
                onValueChange={(v) => setMeetingMode(v as CalendarMeetingMode)}
              >
                <SelectTrigger className="mt-1 w-full">
                  <SelectValue>{MODE_LABELS[meetingMode]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {CALENDAR_MEETING_MODES.map((m) => (
                    <SelectItem key={m} value={m}>
                      {MODE_LABELS[m]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {meetingMode === "online" && (
              <div className="sm:col-span-2">
                <Label htmlFor="cal-link">Meeting Link</Label>
                <Input
                  id="cal-link"
                  type="url"
                  value={meetingLink}
                  onChange={(e) => setMeetingLink(e.target.value)}
                  placeholder="https://meet.google.com/..."
                  className="mt-1"
                />
              </div>
            )}

            {meetingMode === "offline" && (
              <div className="sm:col-span-2">
                <Label htmlFor="cal-location">Location</Label>
                <Input
                  id="cal-location"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Office address or room"
                  className="mt-1"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label>Link Contact</Label>
              <div className="relative mt-1 mb-1.5">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                  placeholder="Search contacts..."
                  className="pl-8 text-xs"
                />
              </div>
              <Select
                value={contactId || "__none__"}
                onValueChange={(v) => {
                  setContactId(!v || v === "__none__" ? "" : v);
                  setDealId("");
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue>
                    {!contactId
                      ? "No contact"
                      : (() => {
                          const c = contacts.find((ct) => ct.id === contactId);
                          return c ? `${c.name || c.phone} (${c.phone})` : "Selected contact";
                        })()}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">No contact</SelectItem>
                  {contacts.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name || c.phone} ({c.phone})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label>Link Deal (Optional)</Label>
              <Select
                value={dealId || "__none__"}
                onValueChange={(v) => setDealId(!v || v === "__none__" ? "" : v)}
              >
                <SelectTrigger className="mt-1 w-full">
                  <SelectValue>
                    {!dealId
                      ? "No deal"
                      : deals.find((d) => d.id === dealId)?.title ?? "Selected deal"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">No deal</SelectItem>
                  {deals.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label htmlFor="cal-desc">Description</Label>
            <Textarea
              id="cal-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="Agenda or context..."
              className="mt-1"
            />
          </div>

          <div>
            <Label htmlFor="cal-notes">Internal Notes</Label>
            <Textarea
              id="cal-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              placeholder="Private notes for team members..."
              className="mt-1"
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {isEditing ? "Update Event" : "Save Event"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
