"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/pulse/theme.css";
import "@fullcalendar/react/themes/pulse/palettes/purple.css";
import FullCalendar from "@fullcalendar/react";
import pulseTheme from "@fullcalendar/react/themes/pulse";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import listPlugin from "@fullcalendar/react/list";
import interactionPlugin from "@fullcalendar/react/interaction";
import type {
  DateClickInfo,
  DatesSetInfo,
  EventClickInfo,
  EventDropInfo,
  EventInput,
  EventResizeDoneInfo,
} from "@fullcalendar/react";
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { hasMinRole } from "@/lib/auth/roles";
import { Button } from "@/components/ui/button";
import { GatedButton } from "@/components/ui/gated-button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CALENDAR_EVENT_PRIORITIES,
  CALENDAR_EVENT_STATUSES,
  DEFAULT_BOOKING_SETTINGS,
  type CalendarAssignedMember,
  type CalendarBookingSettings,
  type CalendarEvent,
  type CalendarEventType,
  type CalendarSummaryStats,
} from "@/lib/calendar/types";
import { toAllDayStorageRange, toFullCalendarAllDayEnd } from "@/lib/calendar/validation";
import { EventFormDialog } from "./event-form-dialog";
import { EventDetailSheet } from "./event-detail-sheet";
import { EventTypesDialog } from "./event-types-dialog";
import { CalendarSettingsDialog } from "./calendar-settings-dialog";
import "./calendar-styles.css";

type CalendarViewType =
  | "dayGridMonth"
  | "timeGridWeek"
  | "timeGridDay"
  | "listWeek";

const VIEW_LABELS: Record<CalendarViewType, string> = {
  dayGridMonth: "Month",
  timeGridWeek: "Week",
  timeGridDay: "Day",
  listWeek: "Agenda",
};

export function CalendarWorkspace() {
  const { user, accountRole } = useAuth();
  const canWrite = useCan("send-messages");
  const isAdmin = accountRole ? hasMinRole(accountRole, "admin") : false;
  const isAgentOnly = accountRole === "agent";

  const calendarRef = useRef<ComponentRef<typeof FullCalendar> | null>(null);

  const [view, setView] = useState<CalendarViewType>("dayGridMonth");
  const [dateTitle, setDateTitle] = useState("");
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);

  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [eventTypes, setEventTypes] = useState<CalendarEventType[]>([]);
  const [members, setMembers] = useState<CalendarAssignedMember[]>([]);
  const [stats, setStats] = useState<CalendarSummaryStats>({
    today: 0,
    upcoming: 0,
    completed: 0,
    cancelled: 0,
    no_show: 0,
  });

  // Filters
  const [visibility, setVisibility] = useState<"my" | "org">("my");
  const [search, setSearch] = useState("");
  const [filterTypeId, setFilterTypeId] = useState<string>("all");
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [filterPriority, setFilterPriority] = useState<string>("all");
  const [filterMemberId, setFilterMemberId] = useState<string>("all");

  // Modals / Drawers
  const [formOpen, setFormOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [draftStart, setDraftStart] = useState<Date | null>(null);
  const [draftEnd, setDraftEnd] = useState<Date | null>(null);
  const [draftAllDay, setDraftAllDay] = useState(false);

  const [detailEventId, setDetailEventId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [typesDialogOpen, setTypesDialogOpen] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [bookingSettings, setBookingSettings] = useState<CalendarBookingSettings>(
    DEFAULT_BOOKING_SETTINGS,
  );

  const loadMetadata = useCallback(async () => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const [typesRes, optionsRes, summaryRes, settingsRes] = await Promise.all([
        fetch("/api/calendar/event-types?include_inactive=1"),
        fetch("/api/calendar/options"),
        fetch(`/api/calendar/summary?tz=${encodeURIComponent(tz)}`),
        fetch("/api/calendar/settings"),
      ]);
      if (typesRes.ok) {
        const d = await typesRes.json();
        setEventTypes(d.eventTypes ?? []);
      }
      if (optionsRes.ok) {
        const d = await optionsRes.json();
        setMembers(d.members ?? []);
      }
      if (summaryRes.ok) {
        const d = await summaryRes.json();
        if (d.stats) setStats(d.stats);
      }
      if (settingsRes.ok) {
        const d = await settingsRes.json();
        if (d.settings) setBookingSettings(d.settings);
      }
    } catch {
      // Non-fatal initial load error
    }
  }, []);

  useEffect(() => {
    void loadMetadata();
  }, [loadMetadata]);

  const loadEvents = useCallback(async () => {
    if (!range) return;
    setLoadingEvents(true);
    try {
      const params = new URLSearchParams({
        start: range.start,
        end: range.end,
        visibility: isAgentOnly ? "my" : visibility,
      });
      if (search.trim()) params.set("search", search.trim());
      if (filterTypeId !== "all") params.set("event_type_id", filterTypeId);
      if (filterStatus !== "all") params.set("status", filterStatus);
      if (filterPriority !== "all") params.set("priority", filterPriority);
      if (!isAgentOnly && visibility === "org" && filterMemberId !== "all") {
        params.set("assigned_user_id", filterMemberId);
      }

      const res = await fetch(`/api/calendar/events?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || "Failed to load calendar events.");
        return;
      }
      setEvents(data.events ?? []);
    } catch {
      toast.error("Network error loading calendar events.");
    } finally {
      setLoadingEvents(false);
    }
  }, [
    range,
    visibility,
    isAgentOnly,
    search,
    filterTypeId,
    filterStatus,
    filterPriority,
    filterMemberId,
  ]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const refreshAll = useCallback(() => {
    void loadEvents();
    void loadMetadata();
  }, [loadEvents, loadMetadata]);

  const activeEventTypes = useMemo(
    () => eventTypes.filter((t) => t.is_active),
    [eventTypes],
  );

  const fcEvents: EventInput[] = useMemo(
    () =>
      events.map((ev) => {
        const color = ev.event_type?.color || "#3b82f6";
        const isCancelled = ev.status === "cancelled" || ev.status === "no_show";
        return {
          id: ev.id,
          title: ev.contact?.name ? `${ev.title} · ${ev.contact.name}` : ev.title,
          start: ev.all_day ? ev.start_at.slice(0, 10) : ev.start_at,
          end: ev.all_day ? toFullCalendarAllDayEnd(ev.end_at) : ev.end_at,
          allDay: ev.all_day,
          backgroundColor: isCancelled ? "#52525b" : color,
          borderColor: isCancelled ? "#52525b" : color,
          textColor: "#ffffff",
          extendedProps: { event: ev },
        };
      }),
    [events],
  );

  const handleDatesSet = (arg: DatesSetInfo) => {
    setDateTitle(arg.view.title);
    setRange({
      start: arg.start.toISOString(),
      end: arg.end.toISOString(),
    });
  };

  const handleViewChange = (nextView: CalendarViewType) => {
    setView(nextView);
    calendarRef.current?.getApi().changeView(nextView);
  };

  const handleDateJump = (dateStr: string) => {
    if (!dateStr) return;
    calendarRef.current?.getApi().gotoDate(dateStr);
  };

  const handleDateClick = (arg: DateClickInfo) => {
    if (!canWrite) return;
    setEditingEvent(null);
    setDraftStart(arg.date);
    setDraftEnd(null);
    setDraftAllDay(arg.allDay);
    setFormOpen(true);
  };

  const handleEventClick = (arg: EventClickInfo) => {
    setDetailEventId(arg.event.id);
    setDetailOpen(true);
  };

  const handleEventMoveOrResize = async (
    arg: EventDropInfo | EventResizeDoneInfo,
  ) => {
    if (!canWrite) {
      arg.revert();
      return;
    }
    const start = arg.event.start;
    const end = arg.event.end ?? new Date((start?.getTime() ?? Date.now()) + 30 * 60000);
    if (!start) {
      arg.revert();
      return;
    }

    let startIso = start.toISOString();
    let endIso = end.toISOString();
    if (arg.event.allDay) {
      const sStr = arg.event.startStr.slice(0, 10);
      const eExclusive = arg.event.endStr ? arg.event.endStr.slice(0, 10) : sStr;
      // FullCalendar endStr is exclusive for allDay; subtract 1 day for inclusive endDate
      const endMinus1 = new Date(Date.parse(`${eExclusive}T00:00:00.000Z`) - 86400000);
      const eStr = endMinus1.getTime() >= Date.parse(`${sStr}T00:00:00.000Z`)
        ? endMinus1.toISOString().slice(0, 10)
        : sStr;
      const range = toAllDayStorageRange(sStr, eStr);
      if (!range) {
        arg.revert();
        return;
      }
      startIso = range.startIso;
      endIso = range.endIso;
    }

    try {
      const res = await fetch(`/api/calendar/events/${arg.event.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          start_at: startIso,
          end_at: endIso,
          all_day: arg.event.allDay,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        arg.revert();
        toast.error(data.error || "Could not reschedule event.");
        return;
      }
      toast.success("Event rescheduled.");
      refreshAll();
    } catch {
      arg.revert();
      toast.error("Network error rescheduling event.");
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Calendar</h1>
          <p className="text-sm text-muted-foreground">
            Schedule appointments, calls, demos, and meetings with your contacts.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setTypesDialogOpen(true)}
              >
                <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
                Event Types
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSettingsDialogOpen(true)}
              >
                <Settings className="mr-1.5 h-3.5 w-3.5" />
                Calendar Settings
              </Button>
            </>
          )}
          <GatedButton
            canAct={canWrite}
            gateReason="Viewers have read-only access"
            size="sm"
            onClick={() => {
              setEditingEvent(null);
              setDraftStart(new Date());
              setDraftEnd(null);
              setDraftAllDay(false);
              setFormOpen(true);
            }}
          >
            <Plus className="mr-1.5 h-4 w-4" />
            New Event
          </GatedButton>
        </div>
      </div>

      {/* Compact Summary Cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        <SummaryCard label="Today's" value={stats.today} />
        <SummaryCard label="Upcoming" value={stats.upcoming} />
        <SummaryCard label="Completed" value={stats.completed} />
        <SummaryCard label="Cancelled" value={stats.cancelled} />
        <SummaryCard label="No-show" value={stats.no_show} />
      </div>

      {/* Toolbar & Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => calendarRef.current?.getApi().today()}
          >
            Today
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous"
            onClick={() => calendarRef.current?.getApi().prev()}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next"
            onClick={() => calendarRef.current?.getApi().next()}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <span className="ml-1.5 min-w-[140px] text-sm font-semibold text-foreground">
            {dateTitle}
          </span>
        </div>

        <Input
          type="date"
          aria-label="Jump to date"
          onChange={(e) => handleDateJump(e.target.value)}
          className="h-8 w-auto text-xs"
        />

        <div className="inline-flex rounded-lg border border-border bg-muted p-0.5">
          {(Object.keys(VIEW_LABELS) as CalendarViewType[]).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => handleViewChange(v)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                view === v
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {VIEW_LABELS[v]}
            </button>
          ))}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="relative w-44">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search events..."
              className="h-8 pl-8 text-xs"
            />
          </div>

          {!isAgentOnly && (
            <Select
              value={visibility}
              onValueChange={(v) => v && setVisibility(v as "my" | "org")}
            >
              <SelectTrigger className="h-8 w-40 text-xs">
                <SelectValue>
                  {visibility === "org" ? "Organization Calendar" : "My Calendar"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="my">My Calendar</SelectItem>
                <SelectItem value="org">Organization Calendar</SelectItem>
              </SelectContent>
            </Select>
          )}

          <Select value={filterTypeId} onValueChange={(v) => v && setFilterTypeId(v)}>
            <SelectTrigger className="h-8 w-40 text-xs">
              <SelectValue>
                {filterTypeId === "all"
                  ? "All Event Types"
                  : eventTypes.find((et) => et.id === filterTypeId)?.name ?? "All Event Types"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Event Types</SelectItem>
              {eventTypes.map((et) => (
                <SelectItem key={et.id} value={et.id}>
                  {et.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={filterStatus} onValueChange={(v) => v && setFilterStatus(v)}>
            <SelectTrigger className="h-8 w-40 text-xs">
              <SelectValue>
                {filterStatus === "all"
                  ? "All Statuses"
                  : filterStatus.replace("_", " ")}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              {CALENDAR_EVENT_STATUSES.map((s) => (
                <SelectItem key={s} value={s} className="capitalize">
                  {s.replace("_", " ")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={filterPriority} onValueChange={(v) => v && setFilterPriority(v)}>
            <SelectTrigger className="h-8 w-32 text-xs">
              <SelectValue>
                {filterPriority === "all" ? "All Priority" : filterPriority}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Priority</SelectItem>
              {CALENDAR_EVENT_PRIORITIES.map((p) => (
                <SelectItem key={p} value={p} className="capitalize">
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {!isAgentOnly && visibility === "org" && (
            <Select value={filterMemberId} onValueChange={(v) => v && setFilterMemberId(v)}>
              <SelectTrigger className="h-8 w-40 text-xs">
                <SelectValue>
                  {filterMemberId === "all"
                    ? "All Members"
                    : (() => {
                        const m = members.find((mem) => mem.user_id === filterMemberId);
                        return m?.full_name || m?.email || "All Members";
                      })()}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Members</SelectItem>
                {members.map((m) => (
                  <SelectItem key={m.user_id} value={m.user_id}>
                    {m.full_name || m.email || m.user_id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      {/* Calendar Stage */}
      <div className="nedvix-calendar relative min-h-[540px] flex-1 overflow-hidden rounded-xl border border-border bg-card p-3">
        {loadingEvents && (
          <div className="pointer-events-none absolute right-4 top-4 z-10 inline-flex items-center gap-1.5 rounded-md border border-border bg-popover px-2.5 py-1 text-xs text-muted-foreground shadow-sm">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Loading...
          </div>
        )}

        <FullCalendar
          ref={calendarRef}
          plugins={[pulseTheme, dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
          initialView="dayGridMonth"
          headerToolbar={false}
          height="100%"
          dayMaxEvents={3}
          nowIndicator={true}
          editable={canWrite}
          selectable={canWrite}
          events={fcEvents}
          datesSet={handleDatesSet}
          dateClick={handleDateClick}
          eventClick={handleEventClick}
          eventDrop={handleEventMoveOrResize}
          eventResize={handleEventMoveOrResize}
          noEventsContent={() => (
            <div className="flex flex-col items-center justify-center py-12 text-center text-muted-foreground">
              <CalendarIcon className="mb-2 h-8 w-8 opacity-40" />
              <p className="text-sm font-medium">No appointments in this range</p>
            </div>
          )}
        />
      </div>

      <EventFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        eventTypes={activeEventTypes}
        members={members}
        currentUserId={user?.id ?? null}
        canAssignOthers={!isAgentOnly}
        initialEvent={editingEvent}
        initialStart={draftStart}
        initialEnd={draftEnd}
        initialAllDay={draftAllDay}
        onSaved={refreshAll}
      />

      <EventDetailSheet
        eventId={detailEventId}
        open={detailOpen}
        onOpenChange={setDetailOpen}
        canWrite={canWrite}
        onEdit={(ev) => {
          setEditingEvent(ev);
          setFormOpen(true);
        }}
        onUpdated={refreshAll}
      />

      {isAdmin && (
        <>
          <EventTypesDialog
            open={typesDialogOpen}
            onOpenChange={setTypesDialogOpen}
            eventTypes={eventTypes}
            onChanged={loadMetadata}
          />
          <CalendarSettingsDialog
            open={settingsDialogOpen}
            onOpenChange={setSettingsDialogOpen}
            settings={bookingSettings}
            onSaved={(next) => setBookingSettings(next)}
          />
        </>
      )}
    </div>
  );
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3.5 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold text-foreground">{value}</div>
    </div>
  );
}
