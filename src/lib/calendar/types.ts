export const CALENDAR_EVENT_STATUSES = [
  "scheduled",
  "pending_confirmation",
  "confirmed",
  "in_progress",
  "completed",
  "cancelled",
  "no_show",
] as const;

export type CalendarEventStatus = (typeof CALENDAR_EVENT_STATUSES)[number];

export const CALENDAR_EVENT_PRIORITIES = [
  "low",
  "normal",
  "high",
  "urgent",
] as const;

export type CalendarEventPriority = (typeof CALENDAR_EVENT_PRIORITIES)[number];

export const CALENDAR_MEETING_MODES = ["online", "offline", "phone"] as const;

export type CalendarMeetingMode = (typeof CALENDAR_MEETING_MODES)[number];

export const NON_BLOCKING_EVENT_STATUSES: ReadonlySet<CalendarEventStatus> =
  new Set(["cancelled", "no_show"]);

export const TERMINAL_EVENT_STATUSES: ReadonlySet<CalendarEventStatus> =
  new Set(["completed", "cancelled", "no_show"]);

export interface CalendarEventType {
  id: string;
  account_id: string;
  slug: string;
  name: string;
  color: string;
  icon: string;
  default_duration_minutes: number;
  blocks_availability: boolean;
  is_active: boolean;
  is_system: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface CalendarLinkedContact {
  id: string;
  name: string | null;
  phone: string;
  email?: string | null;
}

export interface CalendarLinkedDeal {
  id: string;
  title: string;
  value: number;
  currency: string | null;
  status: string | null;
}

export interface CalendarAssignedMember {
  user_id: string;
  full_name: string | null;
  email: string | null;
  account_role: string;
}

export interface CalendarEvent {
  id: string;
  account_id: string;
  event_type_id: string | null;
  event_type_slug: string;
  title: string;
  description: string | null;
  start_at: string;
  end_at: string;
  all_day: boolean;
  timezone: string;
  status: CalendarEventStatus;
  priority: CalendarEventPriority;
  blocks_availability: boolean;
  assigned_user_id: string | null;
  contact_id: string | null;
  deal_id: string | null;
  conversation_id: string | null;
  meeting_mode: CalendarMeetingMode;
  meeting_link: string | null;
  location: string | null;
  notes: string | null;
  cancellation_reason: string | null;
  cancelled_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  // Enriched view fields (resolved server-side with authorization checks)
  event_type?: Pick<CalendarEventType, "id" | "slug" | "name" | "color" | "icon"> | null;
  contact?: CalendarLinkedContact | null;
  deal?: CalendarLinkedDeal | null;
  assigned_user?: CalendarAssignedMember | null;
}

export interface CalendarEventHistoryEntry {
  id: string;
  event_id: string;
  account_id: string;
  actor_user_id: string | null;
  action: string;
  changes: Record<string, unknown>;
  created_at: string;
}

export interface CalendarSummaryStats {
  today: number;
  upcoming: number;
  completed: number;
  cancelled: number;
  no_show: number;
}

export interface CreateCalendarEventInput {
  title: string;
  event_type_id?: string | null;
  event_type_slug?: string;
  description?: string | null;
  start_at: string;
  end_at: string;
  all_day?: boolean;
  timezone?: string;
  status?: CalendarEventStatus;
  priority?: CalendarEventPriority;
  assigned_user_id?: string | null;
  contact_id?: string | null;
  deal_id?: string | null;
  conversation_id?: string | null;
  meeting_mode?: CalendarMeetingMode;
  meeting_link?: string | null;
  location?: string | null;
  notes?: string | null;
}

export interface UpdateCalendarEventInput {
  title?: string;
  event_type_id?: string | null;
  event_type_slug?: string;
  description?: string | null;
  start_at?: string;
  end_at?: string;
  all_day?: boolean;
  timezone?: string;
  status?: CalendarEventStatus;
  priority?: CalendarEventPriority;
  assigned_user_id?: string | null;
  contact_id?: string | null;
  deal_id?: string | null;
  conversation_id?: string | null;
  meeting_mode?: CalendarMeetingMode;
  meeting_link?: string | null;
  location?: string | null;
  notes?: string | null;
  cancellation_reason?: string | null;
}

export interface ListCalendarEventsQuery {
  start: string;
  end: string;
  event_type_id?: string;
  status?: CalendarEventStatus;
  assigned_user_id?: string;
  priority?: CalendarEventPriority;
  contact_id?: string;
  search?: string;
  visibility?: "my" | "org";
  limit?: number;
}

/**
 * Future lifecycle contract for C3 (WhatsApp notifications) & C5 (AI tools).
 * Not emitted to a queue in C1, kept typed for service consumers.
 */
export type CalendarLifecycleEventType =
  | "appointment.created"
  | "appointment.rescheduled"
  | "appointment.cancelled"
  | "appointment.confirmed"
  | "appointment.completed"
  | "appointment.no_show";

export interface CalendarBookingSettings {
  allow_overlapping: boolean;
  max_simultaneous: number | null;
  show_overlap_warning: boolean;
}

export const DEFAULT_BOOKING_SETTINGS: CalendarBookingSettings = {
  allow_overlapping: false,
  max_simultaneous: null,
  show_overlap_warning: true,
};
