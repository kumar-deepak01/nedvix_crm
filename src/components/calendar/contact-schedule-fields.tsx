"use client";

import { useEffect, useMemo } from "react";
import { Calendar as CalendarIcon, MessageSquare } from "lucide-react";

import { Badge } from "@/components/ui/badge";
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
import {
  CALENDAR_MEETING_MODES,
  type CalendarAssignedMember,
  type CalendarBookingSettings,
  type CalendarEventType,
  type CalendarMeetingMode,
} from "@/lib/calendar/types";
import {
  buildMeetingLinkLabel,
  buildMeetingLinkSection,
  renderAppointmentNotificationMessage,
  type AppointmentMessageTemplate,
} from "@/lib/calendar/notifications";
import { format12HourTime, validateMeetingUrl } from "@/lib/calendar/validation";
import { Time12HourPicker } from "./time-12h-picker";

export interface ContactScheduleDraft {
  enabled: boolean;
  title: string;
  event_type_id: string;
  date: string;
  start_time: string;
  duration_preset: "15" | "30" | "45" | "60" | "90" | "custom";
  custom_duration_minutes: number;
  assigned_user_id: string;
  timezone: string;
  meeting_mode: CalendarMeetingMode;
  meeting_link: string;
  location: string;
  notes: string;
  send_whatsapp_confirmation: boolean;
  notification_template_id: string;
}

export function createDefaultScheduleDraft(
  currentUserId: string | null,
  defaultSendConfirmation = true,
): ContactScheduleDraft {
  const now = new Date();
  const nextHour = new Date(now.getTime() + 60 * 60000);
  const yyyy = nextHour.getFullYear();
  const mm = String(nextHour.getMonth() + 1).padStart(2, "0");
  const dd = String(nextHour.getDate()).padStart(2, "0");
  const hh = String(nextHour.getHours()).padStart(2, "0");
  return {
    enabled: false,
    title: "",
    event_type_id: "",
    date: `${yyyy}-${mm}-${dd}`,
    start_time: `${hh}:00`,
    duration_preset: "30",
    custom_duration_minutes: 30,
    assigned_user_id: currentUserId ?? "",
    timezone:
      typeof Intl !== "undefined"
        ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
        : "UTC",
    meeting_mode: "online",
    meeting_link: "",
    location: "",
    notes: "",
    send_whatsapp_confirmation: defaultSendConfirmation,
    notification_template_id: "",
  };
}

export function resolveDraftDurationMinutes(draft: ContactScheduleDraft): number {
  if (draft.duration_preset === "custom") {
    return Math.min(Math.max(Number(draft.custom_duration_minutes) || 30, 5), 1440);
  }
  return Number(draft.duration_preset) || 30;
}

export function computeDraftIsoRange(
  draft: ContactScheduleDraft,
): { startIso: string; endIso: string } | null {
  if (!draft.date || !draft.start_time) return null;
  const start = new Date(`${draft.date}T${draft.start_time}:00`);
  if (!Number.isFinite(start.getTime())) return null;
  const durationMs = resolveDraftDurationMinutes(draft) * 60000;
  const end = new Date(start.getTime() + durationMs);
  return {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
  };
}

const MODE_LABELS: Record<CalendarMeetingMode, string> = {
  online: "Online",
  offline: "Offline",
  phone: "Phone Call",
};

function formatFriendlyTimeZone(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      timeZoneName: "long",
    }).formatToParts(new Date());
    const longName = parts.find((p) => p.type === "timeZoneName")?.value;
    return longName ? `${longName} (${tz})` : tz;
  } catch {
    return tz;
  }
}

interface ContactScheduleFieldsProps {
  draft: ContactScheduleDraft;
  onChange: (patch: Partial<ContactScheduleDraft>) => void;
  eventTypes: CalendarEventType[];
  members: CalendarAssignedMember[];
  canAssignOthers: boolean;
  contactLabel?: string;
  contactPhone?: string;
  organizationName?: string;
  bookingSettings?: CalendarBookingSettings;
  templates?: AppointmentMessageTemplate[];
  autoIncludeMeetingLink?: boolean;
  whatsappStatus?: {
    connected: boolean;
    phone_number_id: string | null;
    window_open: boolean;
  };
}

export function ContactScheduleFields({
  draft,
  onChange,
  eventTypes,
  members,
  canAssignOthers,
  contactLabel,
  contactPhone,
  organizationName,
  bookingSettings,
  templates = [],
  autoIncludeMeetingLink = true,
  whatsappStatus,
}: ContactScheduleFieldsProps) {
  // Initialize default event type when loaded
  useEffect(() => {
    if (!draft.event_type_id && eventTypes.length > 0) {
      const first = eventTypes[0];
      const preset = ["15", "30", "45", "60", "90"].includes(
        String(first.default_duration_minutes),
      )
        ? (String(first.default_duration_minutes) as ContactScheduleDraft["duration_preset"])
        : "custom";
      onChange({
        event_type_id: first.id,
        duration_preset: preset,
        custom_duration_minutes: first.default_duration_minutes,
      });
    }
  }, [draft.event_type_id, eventTypes, onChange]);

  const computedEndTime = useMemo(() => {
    const range = computeDraftIsoRange(draft);
    if (!range) return "—";
    const start = new Date(range.startIso);
    const end = new Date(range.endIso);
    const end24 = `${String(end.getHours()).padStart(2, "0")}:${String(end.getMinutes()).padStart(2, "0")}`;
    const formatted = format12HourTime(end24);
    const crossesMidnight =
      end.getFullYear() !== start.getFullYear() ||
      end.getMonth() !== start.getMonth() ||
      end.getDate() !== start.getDate();
    return crossesMidnight ? `${formatted} (+1 day)` : formatted;
  }, [draft]);

  const handleTypeChange = (nextTypeId: string) => {
    const found = eventTypes.find((et) => et.id === nextTypeId);
    if (!found) {
      onChange({ event_type_id: nextTypeId });
      return;
    }
    const preset = ["15", "30", "45", "60", "90"].includes(
      String(found.default_duration_minutes),
    )
      ? (String(found.default_duration_minutes) as ContactScheduleDraft["duration_preset"])
      : "custom";
    onChange({
      event_type_id: nextTypeId,
      duration_preset: preset,
      custom_duration_minutes: found.default_duration_minutes,
    });
  };

  const activeCreatedTemplates = useMemo(
    () =>
      templates.filter(
        (t) => t.is_active && t.trigger_type === "appointment.created",
      ),
    [templates],
  );

  useEffect(() => {
    if (!draft.notification_template_id && activeCreatedTemplates.length > 0) {
      const def =
        activeCreatedTemplates.find((t) => t.is_default) ??
        activeCreatedTemplates[0];
      if (def) onChange({ notification_template_id: def.id });
    }
  }, [draft.notification_template_id, activeCreatedTemplates, onChange]);

  const liveWaPreview = useMemo(() => {
    const tpl =
      activeCreatedTemplates.find(
        (t) => t.id === draft.notification_template_id,
      ) ?? activeCreatedTemplates[0];
    if (!tpl) return "";
    const selectedType = eventTypes.find((et) => et.id === draft.event_type_id);
    const eventTypeName = selectedType?.name || "Appointment";
    const selectedMember = members.find(
      (m) => m.user_id === draft.assigned_user_id,
    );
    const cName = contactLabel || "Customer";
    const firstName = cName.split(/\s+/)[0] || cName;
    const range = computeDraftIsoRange(draft);
    const dur = resolveDraftDurationMinutes(draft);
    const end24 = range
      ? `${String(new Date(range.endIso).getHours()).padStart(2, "0")}:${String(new Date(range.endIso).getMinutes()).padStart(2, "0")}`
      : "";
    const urlCheck = validateMeetingUrl(draft.meeting_link);
    const safeLink =
      draft.meeting_mode === "online" && urlCheck.ok && urlCheck.url
        ? urlCheck.url
        : "";
    return renderAppointmentNotificationMessage({
      templateBody: tpl.body,
      autoIncludeMeetingLink,
      variables: {
        "contact.name": cName,
        "contact.first_name": firstName,
        "contact.phone": contactPhone || "",
        "contact.email": "",
        "meeting.title": draft.title || `Meeting with ${cName}`,
        "meeting.type": eventTypeName,
        "meeting.date": draft.date,
        "meeting.time": format12HourTime(draft.start_time),
        "meeting.end_time": end24 ? format12HourTime(end24) : "",
        "meeting.duration": `${dur} min`,
        "meeting.timezone": draft.timezone,
        "meeting.mode": draft.meeting_mode,
        "meeting.link": safeLink,
        "meeting.link_label": buildMeetingLinkLabel(eventTypeName),
        "meeting.link_section": buildMeetingLinkSection({
          eventTypeName,
          meetingMode: draft.meeting_mode,
          meetingLink: safeLink,
        }),
        "meeting.location": draft.location || "",
        "meeting.status": "scheduled",
        "meeting.previous_date": "",
        "meeting.previous_time": "",
        "counsellor.name":
          selectedMember?.full_name || selectedMember?.email || "Our Team",
        "agent.name":
          selectedMember?.full_name || selectedMember?.email || "Our Team",
        "organization.name": organizationName || "Our Team",
        "organization.website": "",
        "organization.phone": "",
      },
    }).rendered;
  }, [
    activeCreatedTemplates,
    draft,
    eventTypes,
    members,
    contactLabel,
    contactPhone,
    organizationName,
    autoIncludeMeetingLink,
  ]);

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <CalendarIcon className="h-4 w-4" />
          </div>
          <div>
            <div className="text-sm font-medium text-foreground">
              Schedule Meeting
            </div>
            <p className="text-xs text-muted-foreground">
              Schedule a demo, appointment, meeting or follow-up for this contact.
            </p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.enabled}
          aria-label="Schedule Meeting"
          onClick={() =>
            onChange({
              enabled: !draft.enabled,
              title:
                !draft.enabled && !draft.title && contactLabel
                  ? `Meeting with ${contactLabel}`
                  : draft.title,
            })
          }
          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
            draft.enabled
              ? "border-primary bg-primary"
              : "border-border bg-muted"
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
              draft.enabled ? "translate-x-4" : "translate-x-0.5"
            }`}
          />
        </button>
      </div>

      {draft.enabled && (
        <div className="space-y-3 border-t border-border/70 pt-3">
          <div>
            <Label htmlFor="sched-title" className="text-xs text-muted-foreground">
              Meeting Title *
            </Label>
            <Input
              id="sched-title"
              value={draft.title}
              onChange={(e) => onChange({ title: e.target.value })}
              placeholder={contactLabel ? `Meeting with ${contactLabel}` : "e.g., Demo Class"}
              className="mt-1 h-8 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <Label className="text-xs text-muted-foreground">Meeting Type</Label>
              <Select
                value={draft.event_type_id}
                onValueChange={(v) => v && handleTypeChange(v)}
              >
                <SelectTrigger className="mt-1 h-8 w-full text-xs">
                  <SelectValue>
                    {eventTypes.find((et) => et.id === draft.event_type_id)?.name ??
                      "Select type"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {eventTypes.map((et) => (
                    <SelectItem key={et.id} value={et.id}>
                      {et.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="text-xs text-muted-foreground">Assigned To</Label>
              <Select
                value={draft.assigned_user_id || "__unassigned__"}
                onValueChange={(v) =>
                  onChange({
                    assigned_user_id: !v || v === "__unassigned__" ? "" : v,
                  })
                }
                disabled={!canAssignOthers}
              >
                <SelectTrigger className="mt-1 h-8 w-full text-xs">
                  <SelectValue>
                    {!draft.assigned_user_id
                      ? "Unassigned"
                      : (() => {
                          const m = members.find(
                            (mem) => mem.user_id === draft.assigned_user_id,
                          );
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
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <Label htmlFor="sched-date" className="text-xs text-muted-foreground">
                Date *
              </Label>
              <Input
                id="sched-date"
                type="date"
                value={draft.date}
                onChange={(e) => onChange({ date: e.target.value })}
                className="mt-1 h-9 w-full text-xs"
              />
            </div>

            <div>
              <Label className="text-xs text-muted-foreground">
                Start Time *
              </Label>
              <div className="mt-1">
                <Time12HourPicker
                  value={draft.start_time}
                  onChange={(v) => onChange({ start_time: v })}
                  idPrefix="sched-start"
                />
              </div>
            </div>

            <div>
              <Label className="text-xs text-muted-foreground">Duration</Label>
              <Select
                value={draft.duration_preset}
                onValueChange={(v) =>
                  v &&
                  onChange({
                    duration_preset: v as ContactScheduleDraft["duration_preset"],
                  })
                }
              >
                <SelectTrigger className="mt-1 h-9 w-full text-xs">
                  <SelectValue>
                    {draft.duration_preset === "custom"
                      ? "Custom"
                      : `${draft.duration_preset} min`}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="15">15 min</SelectItem>
                  <SelectItem value="30">30 min</SelectItem>
                  <SelectItem value="45">45 min</SelectItem>
                  <SelectItem value="60">60 min</SelectItem>
                  <SelectItem value="90">90 min</SelectItem>
                  <SelectItem value="custom">Custom</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="text-xs text-muted-foreground">End Time</Label>
              <Input
                value={computedEndTime}
                readOnly
                className="mt-1 h-9 bg-muted/60 text-xs text-muted-foreground"
              />
            </div>
          </div>

          {draft.duration_preset === "custom" && (
            <div>
              <Label htmlFor="sched-custom-dur" className="text-xs text-muted-foreground">
                Custom Duration (minutes)
              </Label>
              <Input
                id="sched-custom-dur"
                type="number"
                min={5}
                max={1440}
                value={draft.custom_duration_minutes}
                onChange={(e) =>
                  onChange({
                    custom_duration_minutes: Number(e.target.value) || 30,
                  })
                }
                className="mt-1 h-8 w-32 text-xs"
              />
            </div>
          )}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <Label className="text-xs text-muted-foreground">Meeting Mode</Label>
              <Select
                value={draft.meeting_mode}
                onValueChange={(v) =>
                  v && onChange({ meeting_mode: v as CalendarMeetingMode })
                }
              >
                <SelectTrigger className="mt-1 h-8 w-full text-xs">
                  <SelectValue>{MODE_LABELS[draft.meeting_mode]}</SelectValue>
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

            <div>
              <Label htmlFor="sched-tz" className="text-xs text-muted-foreground">
                Timezone
              </Label>
              <Input
                id="sched-tz"
                value={draft.timezone}
                onChange={(e) => onChange({ timezone: e.target.value })}
                placeholder="Asia/Kolkata"
                className="mt-1 h-9 text-xs"
              />
              <p className="mt-1 text-[11px] text-muted-foreground">
                {formatFriendlyTimeZone(draft.timezone)}
              </p>
            </div>
          </div>

          {draft.meeting_mode === "online" && (
            <div>
              <Label htmlFor="sched-link" className="text-xs text-muted-foreground">
                Meeting URL
              </Label>
              <Input
                id="sched-link"
                type="url"
                value={draft.meeting_link}
                onChange={(e) => onChange({ meeting_link: e.target.value })}
                placeholder="https://meet.google.com/..."
                className="mt-1 h-8 text-xs"
              />
            </div>
          )}

          {draft.meeting_mode === "offline" && (
            <div>
              <Label htmlFor="sched-loc" className="text-xs text-muted-foreground">
                Physical Location
              </Label>
              <Input
                id="sched-loc"
                value={draft.location}
                onChange={(e) => onChange({ location: e.target.value })}
                placeholder="Office / Branch address"
                className="mt-1 h-8 text-xs"
              />
            </div>
          )}

          <div>
            <Label htmlFor="sched-notes" className="text-xs text-muted-foreground">
              Internal Notes
            </Label>
            <Textarea
              id="sched-notes"
              value={draft.notes}
              onChange={(e) => onChange({ notes: e.target.value })}
              rows={2}
              placeholder="Private notes for the team..."
              className="mt-1 text-xs"
            />
          </div>

          {bookingSettings && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <Badge variant="outline" className="text-[10px]">
                {bookingSettings.allow_overlapping
                  ? bookingSettings.max_simultaneous === null
                    ? "Simultaneous bookings: Unlimited"
                    : `Simultaneous bookings: Up to ${bookingSettings.max_simultaneous}`
                  : "Strict mode: 1 booking per slot"}
              </Badge>
            </div>
          )}

          {/* C3: Automatic WhatsApp Confirmation Toggle */}
          <div className="rounded-md border border-border/80 bg-card/60 p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                <MessageSquare className="h-3.5 w-3.5 text-primary" />
                Send WhatsApp Confirmation Automatically
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.send_whatsapp_confirmation}
                aria-label="Send WhatsApp Confirmation Automatically"
                onClick={() =>
                  onChange({
                    send_whatsapp_confirmation: !draft.send_whatsapp_confirmation,
                  })
                }
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                  draft.send_whatsapp_confirmation
                    ? "border-primary bg-primary"
                    : "border-border bg-muted"
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    draft.send_whatsapp_confirmation ? "translate-x-4" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>

            {draft.send_whatsapp_confirmation && (
              <div className="space-y-2 border-t border-border/60 pt-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="text-[10px]">
                    {whatsappStatus?.connected
                      ? "WhatsApp Connected"
                      : "WhatsApp Disconnected"}
                  </Badge>
                  {contactPhone && (
                    <Badge variant="outline" className="text-[10px]">
                      To: {contactPhone}
                    </Badge>
                  )}
                  {whatsappStatus && (
                    <Badge
                      variant="outline"
                      className={`text-[10px] ${
                        whatsappStatus.window_open
                          ? "border-emerald-500/30 text-emerald-400"
                          : "border-amber-500/30 text-amber-400"
                      }`}
                    >
                      {whatsappStatus.window_open
                        ? "24h Window Open"
                        : "24h Window Closed"}
                    </Badge>
                  )}
                </div>

                {activeCreatedTemplates.length > 0 && (
                  <Select
                    value={draft.notification_template_id}
                    onValueChange={(v) =>
                      v && onChange({ notification_template_id: v })
                    }
                  >
                    <SelectTrigger className="h-8 w-full text-xs">
                      <SelectValue>
                        {activeCreatedTemplates.find(
                          (t) => t.id === draft.notification_template_id,
                        )?.name ?? "Select template"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {activeCreatedTemplates.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}

                {liveWaPreview && (
                  <div className="whitespace-pre-wrap rounded border border-border bg-muted/40 p-2 text-[11px] text-muted-foreground">
                    {liveWaPreview}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
