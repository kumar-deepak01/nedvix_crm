import {
  CALENDAR_EVENT_PRIORITIES,
  CALENDAR_EVENT_STATUSES,
  CALENDAR_MEETING_MODES,
  type CalendarEventPriority,
  type CalendarEventStatus,
  type CalendarMeetingMode,
} from "./types";

const MAX_EVENT_SPAN_DAYS = 365;

const ALLOWED_TRANSITIONS: Record<
  CalendarEventStatus,
  ReadonlySet<CalendarEventStatus>
> = {
  scheduled: new Set([
    "scheduled",
    "pending_confirmation",
    "confirmed",
    "in_progress",
    "completed",
    "cancelled",
    "no_show",
  ]),
  pending_confirmation: new Set([
    "pending_confirmation",
    "scheduled",
    "confirmed",
    "in_progress",
    "completed",
    "cancelled",
    "no_show",
  ]),
  confirmed: new Set([
    "confirmed",
    "scheduled",
    "in_progress",
    "completed",
    "cancelled",
    "no_show",
  ]),
  in_progress: new Set([
    "in_progress",
    "completed",
    "cancelled",
    "no_show",
  ]),
  completed: new Set(["completed"]),
  cancelled: new Set(["cancelled"]),
  no_show: new Set(["no_show"]),
};

export function isValidEventStatus(value: unknown): value is CalendarEventStatus {
  return (
    typeof value === "string" &&
    (CALENDAR_EVENT_STATUSES as readonly string[]).includes(value)
  );
}

export function isValidEventPriority(
  value: unknown,
): value is CalendarEventPriority {
  return (
    typeof value === "string" &&
    (CALENDAR_EVENT_PRIORITIES as readonly string[]).includes(value)
  );
}

export function isValidMeetingMode(value: unknown): value is CalendarMeetingMode {
  return (
    typeof value === "string" &&
    (CALENDAR_MEETING_MODES as readonly string[]).includes(value)
  );
}

export function isValidStatusTransition(
  fromStatus: CalendarEventStatus,
  toStatus: CalendarEventStatus,
): boolean {
  return ALLOWED_TRANSITIONS[fromStatus]?.has(toStatus) ?? false;
}

export interface DateRangeValidationResult {
  ok: true;
  startIso: string;
  endIso: string;
  durationMinutes: number;
}

export type DateRangeValidationError = {
  ok: false;
  error: string;
};

export function validateEventDateRange(
  startAt: string,
  endAt: string,
): DateRangeValidationResult | DateRangeValidationError {
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { ok: false, error: "Invalid start or end date/time." };
  }
  if (endMs <= startMs) {
    return { ok: false, error: "End time must be after start time." };
  }
  const spanDays = (endMs - startMs) / (1000 * 60 * 60 * 24);
  if (spanDays > MAX_EVENT_SPAN_DAYS) {
    return {
      ok: false,
      error: `Event duration cannot exceed ${MAX_EVENT_SPAN_DAYS} days.`,
    };
  }

  return {
    ok: true,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    durationMinutes: Math.round((endMs - startMs) / 60000),
  };
}

/**
 * Half-open interval overlap: [aStart, aEnd) intersects [bStart, bEnd).
 * Consecutive appointments meeting at exact boundary do NOT overlap.
 */
export function rangesOverlap(
  aStartIso: string,
  aEndIso: string,
  bStartIso: string,
  bEndIso: string,
): boolean {
  const aStart = Date.parse(aStartIso);
  const aEnd = Date.parse(aEndIso);
  const bStart = Date.parse(bStartIso);
  const bEnd = Date.parse(bEndIso);
  if (
    !Number.isFinite(aStart) ||
    !Number.isFinite(aEnd) ||
    !Number.isFinite(bStart) ||
    !Number.isFinite(bEnd)
  ) {
    return false;
  }
  return aStart < bEnd && bStart < aEnd;
}

export function isValidHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

export function slugifyEventType(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug || "custom_event";
}

export function isValidIanaTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== "string") return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Compute UTC ISO [startOfDay, endOfDay] bounds for `now` in a given IANA timezone.
 * Used by summary statistics so "Today's Appointments" aligns with the user's
 * local/organization calendar day rather than UTC midnight.
 *
 * Future integration point: pass `account.timezone` once an organization-level
 * timezone setting is added to `accounts`.
 */
export function getDayBoundsInTimeZone(
  now: Date,
  timeZone = "UTC",
): { startOfDayIso: string; endOfDayIso: string } {
  const safeTz = isValidIanaTimeZone(timeZone) ? timeZone : "UTC";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const y = Number(parts.find((p) => p.type === "year")?.value);
  const m = Number(parts.find((p) => p.type === "month")?.value);
  const d = Number(parts.find((p) => p.type === "day")?.value);

  // Determine the timezone's UTC offset at noon on that local date to avoid DST edge ambiguity.
  const utcNoon = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const tzNoonStr = utcNoon.toLocaleString("en-US", { timeZone: safeTz });
  const utcNoonStr = utcNoon.toLocaleString("en-US", { timeZone: "UTC" });
  const offsetMs = new Date(tzNoonStr).getTime() - new Date(utcNoonStr).getTime();

  const startMs = Date.UTC(y, m - 1, d, 0, 0, 0, 0) - offsetMs;
  const endMs = Date.UTC(y, m - 1, d, 23, 59, 59, 999) - offsetMs;
  return {
    startOfDayIso: new Date(startMs).toISOString(),
    endOfDayIso: new Date(endMs).toISOString(),
  };
}

/**
 * Convert YYYY-MM-DD all-day form dates to timezone-shift-free UTC storage range.
 */
export function toAllDayStorageRange(
  startDate: string,
  endDate: string,
): { startIso: string; endIso: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return null;
  }
  const startIso = `${startDate}T00:00:00.000Z`;
  const endIso = `${endDate}T23:59:59.999Z`;
  if (Date.parse(endIso) <= Date.parse(startIso)) return null;
  return { startIso, endIso };
}

/**
 * FullCalendar treats all-day `end` as exclusive. Given stored `end_at`
 * (e.g. 2026-12-20T23:59:59.999Z), return `2026-12-21` so FullCalendar
 * spans the exact inclusive calendar days without shifting.
 */
export function toFullCalendarAllDayEnd(endAtIso: string): string {
  const datePart = endAtIso.slice(0, 10);
  const [y, m, d] = datePart.split("-").map(Number);
  if (!y || !m || !d) return datePart;
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return next.toISOString().slice(0, 10);
}

export interface Time12HourParts {
  hour12: string; // "01".."12"
  minute: string; // "00".."59"
  period: "AM" | "PM";
}

export function to12HourParts(hhmm24: string): Time12HourParts {
  const [rawH, rawM] = (hhmm24 || "09:00").split(":");
  const h24 = Number(rawH);
  const m = Number(rawM);
  const safeH = Number.isInteger(h24) && h24 >= 0 && h24 <= 23 ? h24 : 9;
  const safeM = Number.isInteger(m) && m >= 0 && m <= 59 ? m : 0;

  const period: "AM" | "PM" = safeH >= 12 ? "PM" : "AM";
  const h12Num = safeH % 12 === 0 ? 12 : safeH % 12;
  return {
    hour12: String(h12Num).padStart(2, "0"),
    minute: String(safeM).padStart(2, "0"),
    period,
  };
}

export function to24HourString(parts: Time12HourParts): string {
  const h12 = Math.min(Math.max(Number(parts.hour12) || 12, 1), 12);
  const m = Math.min(Math.max(Number(parts.minute) || 0, 0), 59);
  let h24: number;
  if (parts.period === "AM") {
    h24 = h12 === 12 ? 0 : h12;
  } else {
    h24 = h12 === 12 ? 12 : h12 + 12;
  }
  return `${String(h24).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function format12HourTime(hhmm24: string): string {
  const { hour12, minute, period } = to12HourParts(hhmm24);
  return `${hour12}:${minute} ${period}`;
}

export function validateMeetingUrl(
  rawUrl: string | null | undefined,
): { ok: true; url: string | null } | { ok: false; error: string } {
  const trimmed = rawUrl?.trim() ?? "";
  if (!trimmed) return { ok: true, url: null };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return {
        ok: false,
        error: "Meeting URL must use https:// or http://.",
      };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return {
      ok: false,
      error: "Please enter a valid meeting URL (e.g., https://meet.google.com/...).",
    };
  }
}
