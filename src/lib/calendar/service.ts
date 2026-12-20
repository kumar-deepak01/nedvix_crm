import type { AccountContext } from "@/lib/auth/account";
import { hasMinRole } from "@/lib/auth/roles";
import { checkConversationAccess } from "@/lib/auth/conversation-access";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { processLeadLifecycleEvent } from "@/lib/pipelines/event-hooks";
import { dispatchAppointmentMilestoneConversion } from "@/lib/integrations/meta-ads/triggers";
import {
  syncCrmAppointmentToGoogleCalendar,
  deleteGoogleCalendarEvent,
} from "@/lib/integrations/google-calendar/service";
import { dispatchIntegrationEvent } from "@/lib/integrations/core/event-dispatcher";
import {
  assertCalendarEntitlement,
  EntitlementDeniedError,
} from "./entitlements";
import {
  DEFAULT_BOOKING_SETTINGS,
  NON_BLOCKING_EVENT_STATUSES,
  TERMINAL_EVENT_STATUSES,
  type CalendarAssignedMember,
  type CalendarBookingSettings,
  type CalendarEvent,
  type CalendarEventHistoryEntry,
  type CalendarEventPriority,
  type CalendarEventStatus,
  type CalendarEventType,
  type CalendarLinkedContact,
  type CalendarLinkedDeal,
  type CalendarSummaryStats,
  type CreateCalendarEventInput,
  type ListCalendarEventsQuery,
  type UpdateCalendarEventInput,
} from "./types";
import {
  getDayBoundsInTimeZone,
  isValidEventPriority,
  isValidEventStatus,
  isValidHexColor,
  isValidIanaTimeZone,
  isValidMeetingMode,
  isValidStatusTransition,
  rangesOverlap,
  slugifyEventType,
  validateEventDateRange,
  validateMeetingUrl,
} from "./validation";
import { NextResponse } from "next/server";

export const CALENDAR_EVENT_COLUMNS =
  "id, account_id, event_type_id, event_type_slug, title, description, start_at, end_at, all_day, timezone, status, priority, blocks_availability, assigned_user_id, contact_id, deal_id, conversation_id, meeting_mode, meeting_link, location, notes, cancellation_reason, cancelled_at, created_by, updated_by, created_at, updated_at";

export const CALENDAR_EVENT_TYPE_COLUMNS =
  "id, account_id, slug, name, color, icon, default_duration_minutes, blocks_availability, is_active, is_system, sort_order, created_at, updated_at";

export const CALENDAR_EVENT_HISTORY_COLUMNS =
  "id, event_id, account_id, actor_user_id, action, changes, created_at";

export class CalendarValidationError extends Error {
  readonly status = 400 as const;
  readonly code = "CALENDAR_VALIDATION_ERROR" as const;
  constructor(message: string) {
    super(message);
    this.name = "CalendarValidationError";
  }
}

export class CalendarForbiddenError extends Error {
  readonly status = 403 as const;
  readonly code = "CALENDAR_FORBIDDEN" as const;
  constructor(message = "You do not have permission for this calendar action") {
    super(message);
    this.name = "CalendarForbiddenError";
  }
}

export class CalendarNotFoundError extends Error {
  readonly status = 404 as const;
  readonly code = "CALENDAR_NOT_FOUND" as const;
  constructor(message = "Calendar event not found") {
    super(message);
    this.name = "CalendarNotFoundError";
  }
}

export class CalendarConflictError extends Error {
  readonly status = 409 as const;
  readonly code = "CALENDAR_CONFLICT" as const;
  readonly conflictingEventId?: string;
  constructor(
    message = "This time slot conflicts with an existing appointment for the selected team member.",
    conflictingEventId?: string,
  ) {
    super(message);
    this.name = "CalendarConflictError";
    this.conflictingEventId = conflictingEventId;
  }
}

export function calendarErrorResponse(err: unknown): NextResponse {
  if (
    err instanceof CalendarValidationError ||
    err instanceof CalendarForbiddenError ||
    err instanceof CalendarNotFoundError ||
    err instanceof CalendarConflictError ||
    err instanceof EntitlementDeniedError
  ) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: err.status },
    );
  }
  console.error("[calendar] unexpected error:", err);
  return NextResponse.json(
    { error: "Internal server error" },
    { status: 500 },
  );
}

function getWriteDb(ctx: AccountContext) {
  // Use caller-scoped SSR client in production so RLS policies also apply.
  return ctx.supabase;
}

function isPgExclusionViolation(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  if (err.code === "23P01") return true;
  return (
    typeof err.message === "string" &&
    (err.message.includes("calendar_events_no_double_booking") ||
      err.message.includes("exclusion constraint"))
  );
}

// ============================================================
// Organization Booking Preferences
// ============================================================

export async function getBookingSettings(
  ctx: AccountContext,
): Promise<CalendarBookingSettings> {
  await assertCalendarEntitlement(ctx.accountId);

  const { data, error } = await ctx.supabase
    .from("accounts")
    .select(
      "calendar_allow_overlapping, calendar_max_simultaneous, calendar_show_overlap_warning",
    )
    .eq("id", ctx.accountId)
    .maybeSingle();

  if (error || !data) {
    return { ...DEFAULT_BOOKING_SETTINGS };
  }

  const row = data as {
    calendar_allow_overlapping?: boolean;
    calendar_max_simultaneous?: number | null;
    calendar_show_overlap_warning?: boolean;
  };

  return {
    allow_overlapping: Boolean(row.calendar_allow_overlapping ?? false),
    max_simultaneous:
      typeof row.calendar_max_simultaneous === "number"
        ? row.calendar_max_simultaneous
        : null,
    show_overlap_warning:
      row.calendar_show_overlap_warning === undefined
        ? true
        : Boolean(row.calendar_show_overlap_warning),
  };
}

export async function updateBookingSettings(
  ctx: AccountContext,
  input: Partial<CalendarBookingSettings>,
): Promise<{
  settings: CalendarBookingSettings;
  existing_overlap_warning: string | null;
}> {
  await assertCalendarEntitlement(ctx.accountId);
  if (!hasMinRole(ctx.role, "admin")) {
    throw new CalendarForbiddenError(
      "Only admins or owners can update calendar booking settings.",
    );
  }

  const current = await getBookingSettings(ctx);
  const nextAllow =
    input.allow_overlapping !== undefined
      ? Boolean(input.allow_overlapping)
      : current.allow_overlapping;

  let nextMax: number | null = current.max_simultaneous;
  if (!nextAllow) {
    nextMax = null;
  } else if (input.max_simultaneous !== undefined) {
    if (input.max_simultaneous === null) {
      nextMax = null;
    } else {
      const n = Number(input.max_simultaneous);
      if (!Number.isInteger(n) || n < 1 || n > 1000) {
        throw new CalendarValidationError(
          "Maximum simultaneous appointments must be an integer between 1 and 1000, or Unlimited.",
        );
      }
      nextMax = n;
    }
  }

  const nextShowWarning =
    input.show_overlap_warning !== undefined
      ? Boolean(input.show_overlap_warning)
      : current.show_overlap_warning;

  const { data, error } = await ctx.supabase
    .from("accounts")
    .update({
      calendar_allow_overlapping: nextAllow,
      calendar_max_simultaneous: nextMax,
      calendar_show_overlap_warning: nextShowWarning,
    })
    .eq("id", ctx.accountId)
    .select(
      "calendar_allow_overlapping, calendar_max_simultaneous, calendar_show_overlap_warning",
    )
    .single();

  if (error) {
    throw new Error(`Failed to update calendar booking settings: ${error.message}`);
  }

  const updated: CalendarBookingSettings = {
    allow_overlapping: Boolean((data as { calendar_allow_overlapping: boolean }).calendar_allow_overlapping),
    max_simultaneous: (data as { calendar_max_simultaneous: number | null }).calendar_max_simultaneous ?? null,
    show_overlap_warning: Boolean((data as { calendar_show_overlap_warning: boolean }).calendar_show_overlap_warning),
  };

  // Detect existing overlapping appointments when tightening policy (without modifying/deleting any).
  let existingOverlapWarning: string | null = null;
  const tighteningToStrict = current.allow_overlapping && !updated.allow_overlapping;
  const loweringCap =
    updated.allow_overlapping &&
    updated.max_simultaneous !== null &&
    (current.max_simultaneous === null || updated.max_simultaneous < current.max_simultaneous);

  if (tighteningToStrict || loweringCap) {
    const overlapPairs = await countExistingOverlaps(ctx);
    if (overlapPairs > 0) {
      existingOverlapWarning = `${overlapPairs} existing overlapping appointment(s) were preserved. Future bookings and reschedules will enforce the updated policy.`;
    }
  }

  return {
    settings: updated,
    existing_overlap_warning: existingOverlapWarning,
  };
}

async function countExistingOverlaps(ctx: AccountContext): Promise<number> {
  const { data } = await ctx.supabase
    .from("calendar_events")
    .select("id, assigned_user_id, start_at, end_at")
    .eq("account_id", ctx.accountId)
    .eq("all_day", false)
    .eq("blocks_availability", true)
    .not("assigned_user_id", "is", null)
    .not("status", "in", '("cancelled","no_show")')
    .order("start_at", { ascending: true })
    .limit(500);

  const rows = (data ?? []) as Array<{
    id: string;
    assigned_user_id: string;
    start_at: string;
    end_at: string;
  }>;

  let overlapCount = 0;
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (
        rows[i].assigned_user_id === rows[j].assigned_user_id &&
        rangesOverlap(rows[i].start_at, rows[i].end_at, rows[j].start_at, rows[j].end_at)
      ) {
        overlapCount += 1;
        break;
      }
    }
  }
  return overlapCount;
}

// ============================================================
// Event Types
// ============================================================

export async function listEventTypes(
  ctx: AccountContext,
  options: { includeInactive?: boolean } = {},
): Promise<CalendarEventType[]> {
  await assertCalendarEntitlement(ctx.accountId);

  let q = ctx.supabase
    .from("calendar_event_types")
    .select(CALENDAR_EVENT_TYPE_COLUMNS)
    .eq("account_id", ctx.accountId)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });

  if (!options.includeInactive) {
    q = q.eq("is_active", true);
  }

  const { data, error } = await q;
  if (error) {
    throw new Error(`Failed to load event types: ${error.message}`);
  }

  if ((data ?? []).length === 0) {
    await ctx.supabase.rpc("seed_default_calendar_event_types", {
      p_account_id: ctx.accountId,
    });
    const { data: seeded, error: seededErr } = await ctx.supabase
      .from("calendar_event_types")
      .select(CALENDAR_EVENT_TYPE_COLUMNS)
      .eq("account_id", ctx.accountId)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true });
    if (seededErr) {
      throw new Error(`Failed to seed event types: ${seededErr.message}`);
    }
    const rows = (seeded ?? []) as CalendarEventType[];
    return options.includeInactive ? rows : rows.filter((r) => r.is_active);
  }

  return (data ?? []) as CalendarEventType[];
}

export async function createEventType(
  ctx: AccountContext,
  input: {
    name: string;
    color?: string;
    icon?: string;
    default_duration_minutes?: number;
    blocks_availability?: boolean;
  },
): Promise<CalendarEventType> {
  await assertCalendarEntitlement(ctx.accountId, "calendar.event_types.custom");
  if (!hasMinRole(ctx.role, "admin")) {
    throw new CalendarForbiddenError("Only admins or owners can manage event types.");
  }

  const name = input.name?.trim();
  if (!name) {
    throw new CalendarValidationError("Event type name is required.");
  }
  const color = input.color?.trim() || "#6366f1";
  if (!isValidHexColor(color)) {
    throw new CalendarValidationError("Color must be a valid 6-digit hex code.");
  }
  const duration = input.default_duration_minutes ?? 30;
  if (!Number.isInteger(duration) || duration < 5 || duration > 1440) {
    throw new CalendarValidationError("Default duration must be between 5 and 1440 minutes.");
  }

  const slug = slugifyEventType(name);

  const { data, error } = await ctx.supabase
    .from("calendar_event_types")
    .insert({
      account_id: ctx.accountId,
      slug,
      name,
      color,
      icon: input.icon?.trim() || "calendar",
      default_duration_minutes: duration,
      blocks_availability: input.blocks_availability ?? true,
      is_active: true,
      is_system: false,
      sort_order: 100,
    })
    .select(CALENDAR_EVENT_TYPE_COLUMNS)
    .single();

  if (error) {
    if (error.code === "23505") {
      throw new CalendarConflictError("An event type with this name already exists.");
    }
    throw new Error(`Failed to create event type: ${error.message}`);
  }
  return data as CalendarEventType;
}

export async function updateEventType(
  ctx: AccountContext,
  eventTypeId: string,
  input: {
    name?: string;
    color?: string;
    icon?: string;
    default_duration_minutes?: number;
    blocks_availability?: boolean;
    is_active?: boolean;
  },
): Promise<CalendarEventType> {
  await assertCalendarEntitlement(ctx.accountId, "calendar.event_types.custom");
  if (!hasMinRole(ctx.role, "admin")) {
    throw new CalendarForbiddenError("Only admins or owners can manage event types.");
  }

  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    if (!trimmed) throw new CalendarValidationError("Event type name cannot be empty.");
    patch.name = trimmed;
  }
  if (input.color !== undefined) {
    if (!isValidHexColor(input.color.trim())) {
      throw new CalendarValidationError("Color must be a valid 6-digit hex code.");
    }
    patch.color = input.color.trim();
  }
  if (input.icon !== undefined) {
    patch.icon = input.icon.trim() || "calendar";
  }
  if (input.default_duration_minutes !== undefined) {
    const d = input.default_duration_minutes;
    if (!Number.isInteger(d) || d < 5 || d > 1440) {
      throw new CalendarValidationError("Default duration must be between 5 and 1440 minutes.");
    }
    patch.default_duration_minutes = d;
  }
  if (input.blocks_availability !== undefined) {
    patch.blocks_availability = Boolean(input.blocks_availability);
  }
  if (input.is_active !== undefined) {
    patch.is_active = Boolean(input.is_active);
  }

  const { data, error } = await ctx.supabase
    .from("calendar_event_types")
    .update(patch)
    .eq("id", eventTypeId)
    .eq("account_id", ctx.accountId)
    .select(CALENDAR_EVENT_TYPE_COLUMNS)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to update event type: ${error.message}`);
  }
  if (!data) {
    throw new CalendarNotFoundError("Event type not found.");
  }
  return data as CalendarEventType;
}

// ============================================================
// Cross-table Tenant & Chat-Lock Verification Helpers
// ============================================================

async function resolveAndValidateEventType(
  ctx: AccountContext,
  eventTypeId?: string | null,
  eventTypeSlug?: string,
): Promise<{
  id: string | null;
  slug: string;
  blocks_availability: boolean;
}> {
  const types = await listEventTypes(ctx, { includeInactive: true });
  if (eventTypeId) {
    const found = types.find((t) => t.id === eventTypeId);
    if (!found) {
      throw new CalendarValidationError("Selected event type does not belong to this workspace.");
    }
    return {
      id: found.id,
      slug: found.slug,
      blocks_availability: found.blocks_availability,
    };
  }
  if (eventTypeSlug) {
    const found = types.find((t) => t.slug === eventTypeSlug);
    if (found) {
      return {
        id: found.id,
        slug: found.slug,
        blocks_availability: found.blocks_availability,
      };
    }
  }
  const fallback = types.find((t) => t.slug === "appointment") ?? types[0];
  return {
    id: fallback?.id ?? null,
    slug: fallback?.slug ?? "appointment",
    blocks_availability: fallback?.blocks_availability ?? true,
  };
}

async function validateAssignedMember(
  ctx: AccountContext,
  assignedUserId: string | null | undefined,
): Promise<string | null> {
  if (!assignedUserId) return null;

  if (ctx.role === "agent" && assignedUserId !== ctx.userId) {
    throw new CalendarForbiddenError(
      "Agents can only assign calendar events to themselves.",
    );
  }

  const { data: member } = await ctx.supabase
    .from("profiles")
    .select("user_id")
    .eq("account_id", ctx.accountId)
    .eq("user_id", assignedUserId)
    .maybeSingle();

  if (!member) {
    throw new CalendarValidationError(
      "Assigned user is not a member of this workspace.",
    );
  }
  return assignedUserId;
}

async function assertAgentCanAccessContact(
  ctx: AccountContext,
  contactId: string,
): Promise<void> {
  if (ctx.role !== "agent") return;

  // Check conversations for this contact in the workspace:
  // If any conversations exist and NONE are assigned to this agent,
  // the contact is restricted under chat-lock rules.
  let db = ctx.supabase;
  try {
    db = supabaseAdmin();
  } catch {
    // Unit tests without SUPABASE_SERVICE_ROLE_KEY use ctx.supabase.
  }

  const { data: convs, error } = await db
    .from("conversations")
    .select("id, assigned_agent_id")
    .eq("account_id", ctx.accountId)
    .eq("contact_id", contactId)
    .limit(50);

  if (error) {
    throw new Error(`Failed to verify contact access: ${error.message}`);
  }

  const rows = (convs ?? []) as Array<{ id: string; assigned_agent_id: string | null }>;
  if (rows.length > 0 && !rows.some((c) => c.assigned_agent_id === ctx.userId)) {
    throw new CalendarForbiddenError(
      "You do not have access to this restricted contact.",
    );
  }
}

async function validateLinkedRecords(
  ctx: AccountContext,
  input: {
    contact_id?: string | null;
    deal_id?: string | null;
    conversation_id?: string | null;
  },
): Promise<void> {
  if (input.contact_id) {
    const { data: contact } = await ctx.supabase
      .from("contacts")
      .select("id")
      .eq("id", input.contact_id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();
    if (!contact) {
      throw new CalendarValidationError("Linked contact was not found in this workspace.");
    }
    await assertAgentCanAccessContact(ctx, input.contact_id);
  }

  if (input.deal_id) {
    const { data: deal } = await ctx.supabase
      .from("deals")
      .select("id, contact_id, conversation_id")
      .eq("id", input.deal_id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();
    if (!deal) {
      throw new CalendarValidationError("Linked deal was not found in this workspace.");
    }
    const dealRow = deal as {
      id: string;
      contact_id?: string | null;
      conversation_id?: string | null;
    };
    if (dealRow.contact_id) {
      await assertAgentCanAccessContact(ctx, dealRow.contact_id);
    }
    if (dealRow.conversation_id) {
      const dealConvAccess = await checkConversationAccess(ctx, dealRow.conversation_id);
      if (!dealConvAccess.ok) {
        if (dealConvAccess.status === 403) {
          throw new CalendarForbiddenError(dealConvAccess.error);
        }
        throw new CalendarValidationError("Linked deal conversation not found.");
      }
    }
  }

  if (input.conversation_id) {
    const access = await checkConversationAccess(ctx, input.conversation_id);
    if (!access.ok) {
      if (access.status === 403) {
        throw new CalendarForbiddenError(access.error);
      }
      throw new CalendarValidationError("Linked conversation was not found in this workspace.");
    }
  }
}

async function recordHistory(
  ctx: AccountContext,
  eventId: string,
  action: string,
  changes: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await ctx.supabase.from("calendar_event_history").insert({
    event_id: eventId,
    account_id: ctx.accountId,
    actor_user_id: ctx.userId,
    action,
    changes,
  });
  if (error) {
    console.error("[calendar] history insert failed:", error.message);
  }
}

// ============================================================
// Enrichment helper (batch-loads contacts, deals, members, types)
// ============================================================

async function enrichEvents(
  ctx: AccountContext,
  rows: CalendarEvent[],
): Promise<CalendarEvent[]> {
  if (rows.length === 0) return [];

  const typeIds = [...new Set(rows.map((r) => r.event_type_id).filter(Boolean) as string[])];
  const contactIds = [...new Set(rows.map((r) => r.contact_id).filter(Boolean) as string[])];
  const dealIds = [...new Set(rows.map((r) => r.deal_id).filter(Boolean) as string[])];
  const memberIds = [...new Set(rows.map((r) => r.assigned_user_id).filter(Boolean) as string[])];

  const [typesRes, contactsRes, dealsRes, membersRes] = await Promise.all([
    typeIds.length > 0
      ? ctx.supabase
          .from("calendar_event_types")
          .select("id, slug, name, color, icon")
          .eq("account_id", ctx.accountId)
          .in("id", typeIds)
      : Promise.resolve({ data: [] }),
    contactIds.length > 0
      ? ctx.supabase
          .from("contacts")
          .select("id, name, phone, email")
          .eq("account_id", ctx.accountId)
          .in("id", contactIds)
      : Promise.resolve({ data: [] }),
    dealIds.length > 0
      ? ctx.supabase
          .from("deals")
          .select("id, title, value, currency, status")
          .eq("account_id", ctx.accountId)
          .in("id", dealIds)
      : Promise.resolve({ data: [] }),
    memberIds.length > 0
      ? ctx.supabase
          .from("profiles")
          .select("user_id, full_name, email, account_role")
          .eq("account_id", ctx.accountId)
          .in("user_id", memberIds)
      : Promise.resolve({ data: [] }),
  ]);

  const typeMap = new Map(
    ((typesRes.data ?? []) as Array<Pick<CalendarEventType, "id" | "slug" | "name" | "color" | "icon">>).map(
      (t) => [t.id, t],
    ),
  );
  const contactMap = new Map(
    ((contactsRes.data ?? []) as CalendarLinkedContact[]).map((c) => [c.id, c]),
  );
  const dealMap = new Map(
    ((dealsRes.data ?? []) as CalendarLinkedDeal[]).map((d) => [d.id, d]),
  );
  const memberMap = new Map(
    ((membersRes.data ?? []) as CalendarAssignedMember[]).map((m) => [m.user_id, m]),
  );

  return rows.map((row) => ({
    ...row,
    event_type: row.event_type_id ? typeMap.get(row.event_type_id) ?? null : null,
    contact: row.contact_id ? contactMap.get(row.contact_id) ?? null : null,
    deal: row.deal_id ? dealMap.get(row.deal_id) ?? null : null,
    assigned_user: row.assigned_user_id
      ? memberMap.get(row.assigned_user_id) ?? null
      : null,
  }));
}

// ============================================================
// Conflict Detection
// ============================================================

export async function detectConflicts(
  ctx: AccountContext,
  args: {
    assignedUserId: string | null;
    startAt: string;
    endAt: string;
    allDay: boolean;
    blocksAvailability: boolean;
    status: CalendarEventStatus;
    excludeEventId?: string;
  },
): Promise<Array<Pick<CalendarEvent, "id" | "title" | "start_at" | "end_at">>> {
  if (
    !args.assignedUserId ||
    args.allDay ||
    !args.blocksAvailability ||
    NON_BLOCKING_EVENT_STATUSES.has(args.status)
  ) {
    return [];
  }

  // Use service role only when available to check across the assigned user's
  // schedule reliably (an agent cannot bypass another user's lock via this
  // because it returns only minimal conflict ids/times, and agents can only
  // assign to themselves anyway). Fallback to ctx.supabase in tests.
  let db = ctx.supabase;
  try {
    db = supabaseAdmin();
  } catch {
    // Unit test environments without SUPABASE_SERVICE_ROLE_KEY use ctx.supabase.
  }

  let q = db
    .from("calendar_events")
    .select("id, title, start_at, end_at")
    .eq("account_id", ctx.accountId)
    .eq("assigned_user_id", args.assignedUserId)
    .eq("all_day", false)
    .eq("blocks_availability", true)
    .not("status", "in", '("cancelled","no_show")')
    .lt("start_at", args.endAt)
    .gt("end_at", args.startAt);

  if (args.excludeEventId) {
    q = q.neq("id", args.excludeEventId);
  }

  const { data, error } = await q.limit(5);
  if (error) {
    throw new Error(`Conflict check failed: ${error.message}`);
  }

  return ((data ?? []) as Array<Pick<CalendarEvent, "id" | "title" | "start_at" | "end_at">>).filter(
    (ev) => rangesOverlap(ev.start_at, ev.end_at, args.startAt, args.endAt),
  );
}

// ============================================================
// Core Event Operations
// ============================================================

export async function listEvents(
  ctx: AccountContext,
  query: ListCalendarEventsQuery,
): Promise<CalendarEvent[]> {
  await assertCalendarEntitlement(ctx.accountId);

  const rangeCheck = validateEventDateRange(query.start, query.end);
  if (!rangeCheck.ok) {
    throw new CalendarValidationError(rangeCheck.error);
  }

  const limit = Math.min(Math.max(query.limit ?? 500, 1), 1000);

  let q = ctx.supabase
    .from("calendar_events")
    .select(CALENDAR_EVENT_COLUMNS)
    .eq("account_id", ctx.accountId)
    .lt("start_at", rangeCheck.endIso)
    .gt("end_at", rangeCheck.startIso)
    .order("start_at", { ascending: true })
    .limit(limit);

  // Agents are strictly scoped to their own events ("My Calendar") even if
  // visibility=org is requested; owner/admin/viewer can toggle My vs Org.
  if (ctx.role === "agent" || query.visibility === "my") {
    q = q.or(`assigned_user_id.eq.${ctx.userId},created_by.eq.${ctx.userId}`);
  } else if (query.assigned_user_id) {
    q = q.eq("assigned_user_id", query.assigned_user_id);
  }

  if (query.event_type_id) {
    q = q.eq("event_type_id", query.event_type_id);
  }
  if (query.status) {
    q = q.eq("status", query.status);
  }
  if (query.priority) {
    q = q.eq("priority", query.priority);
  }
  if (query.contact_id) {
    await assertAgentCanAccessContact(ctx, query.contact_id);
    q = q.eq("contact_id", query.contact_id);
  }

  const { data, error } = await q;
  if (error) {
    throw new Error(`Failed to load calendar events: ${error.message}`);
  }

  const enriched = await enrichEvents(ctx, (data ?? []) as CalendarEvent[]);

  const search = query.search?.trim().toLowerCase();
  if (!search) return enriched;

  return enriched.filter((ev) => {
    const haystack = [
      ev.title,
      ev.description,
      ev.location,
      ev.contact?.name,
      ev.contact?.phone,
      ev.deal?.title,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(search);
  });
}

export async function getEventById(
  ctx: AccountContext,
  eventId: string,
): Promise<{
  event: CalendarEvent;
  history: CalendarEventHistoryEntry[];
}> {
  await assertCalendarEntitlement(ctx.accountId);

  const { data, error } = await ctx.supabase
    .from("calendar_events")
    .select(CALENDAR_EVENT_COLUMNS)
    .eq("id", eventId)
    .eq("account_id", ctx.accountId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load calendar event: ${error.message}`);
  }
  if (!data) {
    throw new CalendarNotFoundError();
  }

  const row = data as CalendarEvent;
  if (
    ctx.role === "agent" &&
    row.assigned_user_id !== ctx.userId &&
    row.created_by !== ctx.userId
  ) {
    throw new CalendarForbiddenError("You cannot access another agent's event.");
  }

  const [enriched] = await enrichEvents(ctx, [row]);

  const { data: historyData } = await ctx.supabase
    .from("calendar_event_history")
    .select(CALENDAR_EVENT_HISTORY_COLUMNS)
    .eq("event_id", eventId)
    .eq("account_id", ctx.accountId)
    .order("created_at", { ascending: false })
    .limit(50);

  return {
    event: enriched,
    history: (historyData ?? []) as CalendarEventHistoryEntry[],
  };
}

export async function createEvent(
  ctx: AccountContext,
  input: CreateCalendarEventInput,
): Promise<CalendarEvent> {
  const result = await createEventWithPolicy(ctx, input);
  return result.event;
}

export async function createEventWithPolicy(
  ctx: AccountContext,
  input: CreateCalendarEventInput,
): Promise<{
  event: CalendarEvent;
  overlap_count: number;
  overlap_warning: string | null;
}> {
  await assertCalendarEntitlement(ctx.accountId);
  if (!hasMinRole(ctx.role, "agent")) {
    throw new CalendarForbiddenError("Viewers cannot create calendar events.");
  }

  const title = input.title?.trim();
  if (!title) {
    throw new CalendarValidationError("Event title is required.");
  }

  const rangeCheck = validateEventDateRange(input.start_at, input.end_at);
  if (!rangeCheck.ok) {
    throw new CalendarValidationError(rangeCheck.error);
  }

  const status: CalendarEventStatus = input.status ?? "scheduled";
  if (!isValidEventStatus(status)) {
    throw new CalendarValidationError("Invalid event status.");
  }

  const priority: CalendarEventPriority = input.priority ?? "normal";
  if (!isValidEventPriority(priority)) {
    throw new CalendarValidationError("Invalid event priority.");
  }

  const meetingMode = input.meeting_mode ?? "online";
  if (!isValidMeetingMode(meetingMode)) {
    throw new CalendarValidationError("Invalid meeting mode.");
  }

  const timeZone = input.timezone?.trim() || "UTC";
  if (!isValidIanaTimeZone(timeZone)) {
    throw new CalendarValidationError("Invalid IANA timezone.");
  }

  const urlCheck = validateMeetingUrl(input.meeting_link);
  if (!urlCheck.ok) {
    throw new CalendarValidationError(urlCheck.error);
  }

  const allDay = Boolean(input.all_day);
  const eventType = await resolveAndValidateEventType(
    ctx,
    input.event_type_id,
    input.event_type_slug,
  );
  const assignedUserId = await validateAssignedMember(
    ctx,
    input.assigned_user_id === undefined ? ctx.userId : input.assigned_user_id,
  );

  await validateLinkedRecords(ctx, {
    contact_id: input.contact_id,
    deal_id: input.deal_id,
    conversation_id: input.conversation_id,
  });

  const [settings, conflicts] = await Promise.all([
    getBookingSettings(ctx),
    detectConflicts(ctx, {
      assignedUserId,
      startAt: rangeCheck.startIso,
      endAt: rangeCheck.endIso,
      allDay,
      blocksAvailability: eventType.blocks_availability,
      status,
    }),
  ]);

  if (!settings.allow_overlapping && conflicts.length >= 1) {
    throw new CalendarConflictError(
      ctx.role === "agent"
        ? "The selected team member already has an appointment during this time. Please select another time."
        : `Time slot conflicts with "${conflicts[0].title}".`,
      conflicts[0].id,
    );
  }

  if (
    settings.allow_overlapping &&
    settings.max_simultaneous !== null &&
    conflicts.length >= settings.max_simultaneous
  ) {
    throw new CalendarConflictError(
      `Simultaneous appointment capacity (${settings.max_simultaneous} max) reached for this time slot.`,
      conflicts[0]?.id,
    );
  }

  const overlapWarning =
    settings.allow_overlapping &&
    settings.show_overlap_warning &&
    conflicts.length > 0
      ? `${conflicts.length} other appointment${conflicts.length === 1 ? " is" : "s are"} scheduled during this time. Your organization allows simultaneous bookings.`
      : null;

  const db = getWriteDb(ctx);
  const { data, error } = await db
    .from("calendar_events")
    .insert({
      account_id: ctx.accountId,
      event_type_id: eventType.id,
      event_type_slug: eventType.slug,
      title,
      description: input.description?.trim() || null,
      start_at: rangeCheck.startIso,
      end_at: rangeCheck.endIso,
      all_day: allDay,
      timezone: timeZone,
      status,
      priority,
      blocks_availability: eventType.blocks_availability,
      assigned_user_id: assignedUserId,
      contact_id: input.contact_id ?? null,
      deal_id: input.deal_id ?? null,
      conversation_id: input.conversation_id ?? null,
      meeting_mode: meetingMode,
      meeting_link: urlCheck.url,
      location: input.location?.trim() || null,
      notes: input.notes?.trim() || null,
      created_by: ctx.userId,
      updated_by: ctx.userId,
    })
    .select(CALENDAR_EVENT_COLUMNS)
    .single();

  if (error) {
    if (isPgExclusionViolation(error)) {
      throw new CalendarConflictError(
        error.message || undefined,
      );
    }
    throw new Error(`Failed to create calendar event: ${error.message}`);
  }

  const created = data as CalendarEvent;
  await recordHistory(ctx, created.id, "created", {
    title: created.title,
    status: created.status,
    start_at: created.start_at,
    end_at: created.end_at,
  });

  if (created.deal_id || created.contact_id) {
    try {
      await processLeadLifecycleEvent({
        accountId: ctx.accountId,
        triggerEvent: "appointment_created",
        idempotencyKey: `cal_created:${created.id}`,
        dealId: created.deal_id,
        contactId: created.contact_id,
        conversationId: created.conversation_id,
        eventTitle: created.title,
        reason: `Calendar appointment created: ${created.title}`,
      });
    } catch (hookErr) {
      console.warn("[lead-intel] calendar create hook failed:", hookErr);
    }

    if (
      created.contact_id &&
      (created.status === "scheduled" || created.status === "confirmed")
    ) {
      void dispatchAppointmentMilestoneConversion({
        admin: supabaseAdmin(),
        accountId: ctx.accountId,
        contactId: created.contact_id,
        conversationId: created.conversation_id,
        dealId: created.deal_id,
        appointmentId: created.id,
        milestone: "demo_booked",
      }).catch(() => {});
    }
  }

  // Non-blocking Google Calendar + Hub event sync
  try {
    const admin = supabaseAdmin();
    const gcalRes = await syncCrmAppointmentToGoogleCalendar({
      admin,
      accountId: ctx.accountId,
      appointment: {
        id: created.id,
        title: created.title,
        description: created.description,
        start_at: created.start_at,
        end_at: created.end_at,
        timezone: created.timezone,
        assigned_user_id: created.assigned_user_id,
        meeting_link: created.meeting_link,
      },
    });
    if (gcalRes.ok && (gcalRes.externalEventId || gcalRes.meetLink)) {
      const patch: Record<string, unknown> = {};
      if (gcalRes.externalEventId) {
        patch.external_calendar_event_id = gcalRes.externalEventId;
      }
      if (gcalRes.meetLink && !created.meeting_link) {
        patch.meeting_link = gcalRes.meetLink;
        created.meeting_link = gcalRes.meetLink;
      }
      if (Object.keys(patch).length > 0) {
        await admin
          .from("calendar_events")
          .update(patch)
          .eq("id", created.id)
          .eq("account_id", ctx.accountId);
      }
    }
    void dispatchIntegrationEvent({
      admin,
      accountId: ctx.accountId,
      eventType: "appointment.booked",
      entityType: "appointment",
      entityId: created.id,
      contactId: created.contact_id,
      conversationId: created.conversation_id,
      dealId: created.deal_id,
      record: {
        appointment_id: created.id,
        title: created.title,
        appointment_date: created.start_at,
        demo_request_status: created.status,
        meeting_link: created.meeting_link ?? "",
      },
    }).catch(() => {});
  } catch (err) {
    console.warn("[google-calendar] create sync failed (non-blocking):", err);
  }

  const [enriched] = await enrichEvents(ctx, [created]);
  return {
    event: enriched,
    overlap_count: conflicts.length,
    overlap_warning: overlapWarning,
  };
}

export async function updateEvent(
  ctx: AccountContext,
  eventId: string,
  input: UpdateCalendarEventInput,
): Promise<CalendarEvent> {
  await assertCalendarEntitlement(ctx.accountId);
  if (!hasMinRole(ctx.role, "agent")) {
    throw new CalendarForbiddenError("Viewers cannot update calendar events.");
  }

  const { event: existing } = await getEventById(ctx, eventId);

  const patch: Record<string, unknown> = {
    updated_by: ctx.userId,
  };

  if (input.title !== undefined) {
    const trimmed = input.title.trim();
    if (!trimmed) throw new CalendarValidationError("Event title cannot be empty.");
    patch.title = trimmed;
  }
  if (input.description !== undefined) {
    patch.description = input.description?.trim() || null;
  }

  const nextStart = input.start_at ?? existing.start_at;
  const nextEnd = input.end_at ?? existing.end_at;
  if (input.start_at !== undefined || input.end_at !== undefined) {
    const rangeCheck = validateEventDateRange(nextStart, nextEnd);
    if (!rangeCheck.ok) {
      throw new CalendarValidationError(rangeCheck.error);
    }
    patch.start_at = rangeCheck.startIso;
    patch.end_at = rangeCheck.endIso;
  }

  const nextAllDay = input.all_day ?? existing.all_day;
  if (input.all_day !== undefined) patch.all_day = nextAllDay;
  if (input.timezone !== undefined) {
    const tz = input.timezone.trim() || "UTC";
    if (!isValidIanaTimeZone(tz)) {
      throw new CalendarValidationError("Invalid IANA timezone.");
    }
    patch.timezone = tz;
  }

  let nextStatus = existing.status;
  if (input.status !== undefined) {
    if (!isValidEventStatus(input.status)) {
      throw new CalendarValidationError("Invalid event status.");
    }
    if (!isValidStatusTransition(existing.status, input.status)) {
      throw new CalendarValidationError(
        `Cannot transition status from ${existing.status} to ${input.status}.`,
      );
    }
    nextStatus = input.status;
    patch.status = nextStatus;
    if (nextStatus === "cancelled" && existing.status !== "cancelled") {
      patch.cancelled_at = new Date().toISOString();
      patch.cancellation_reason = input.cancellation_reason?.trim() || null;
    }
  }

  if (input.priority !== undefined) {
    if (!isValidEventPriority(input.priority)) {
      throw new CalendarValidationError("Invalid event priority.");
    }
    patch.priority = input.priority;
  }

  if (input.meeting_mode !== undefined) {
    if (!isValidMeetingMode(input.meeting_mode)) {
      throw new CalendarValidationError("Invalid meeting mode.");
    }
    patch.meeting_mode = input.meeting_mode;
  }
  if (input.meeting_link !== undefined) {
    const urlCheck = validateMeetingUrl(input.meeting_link);
    if (!urlCheck.ok) {
      throw new CalendarValidationError(urlCheck.error);
    }
    patch.meeting_link = urlCheck.url;
  }
  if (input.location !== undefined) patch.location = input.location?.trim() || null;
  if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;

  let nextBlocksAvailability = existing.blocks_availability;
  if (input.event_type_id !== undefined || input.event_type_slug !== undefined) {
    const resolvedType = await resolveAndValidateEventType(
      ctx,
      input.event_type_id,
      input.event_type_slug,
    );
    patch.event_type_id = resolvedType.id;
    patch.event_type_slug = resolvedType.slug;
    patch.blocks_availability = resolvedType.blocks_availability;
    nextBlocksAvailability = resolvedType.blocks_availability;
  }

  let nextAssignedUserId = existing.assigned_user_id;
  if (input.assigned_user_id !== undefined) {
    nextAssignedUserId = await validateAssignedMember(ctx, input.assigned_user_id);
    patch.assigned_user_id = nextAssignedUserId;
  }

  await validateLinkedRecords(ctx, {
    contact_id: input.contact_id,
    deal_id: input.deal_id,
    conversation_id: input.conversation_id,
  });
  if (input.contact_id !== undefined) patch.contact_id = input.contact_id;
  if (input.deal_id !== undefined) patch.deal_id = input.deal_id;
  if (input.conversation_id !== undefined) patch.conversation_id = input.conversation_id;

  const [settings, conflicts] = await Promise.all([
    getBookingSettings(ctx),
    detectConflicts(ctx, {
      assignedUserId: nextAssignedUserId,
      startAt: (patch.start_at as string | undefined) ?? existing.start_at,
      endAt: (patch.end_at as string | undefined) ?? existing.end_at,
      allDay: nextAllDay,
      blocksAvailability: nextBlocksAvailability,
      status: nextStatus,
      excludeEventId: eventId,
    }),
  ]);

  if (!settings.allow_overlapping && conflicts.length >= 1) {
    throw new CalendarConflictError(
      ctx.role === "agent"
        ? "The selected team member already has an appointment during this time. Please select another time."
        : `Time slot conflicts with "${conflicts[0].title}".`,
      conflicts[0].id,
    );
  }

  if (
    settings.allow_overlapping &&
    settings.max_simultaneous !== null &&
    conflicts.length >= settings.max_simultaneous
  ) {
    throw new CalendarConflictError(
      `Simultaneous appointment capacity (${settings.max_simultaneous} max) reached for this time slot.`,
      conflicts[0]?.id,
    );
  }

  const db = getWriteDb(ctx);
  const { data, error } = await db
    .from("calendar_events")
    .update(patch)
    .eq("id", eventId)
    .eq("account_id", ctx.accountId)
    .select(CALENDAR_EVENT_COLUMNS)
    .single();

  if (error) {
    if (isPgExclusionViolation(error)) {
      throw new CalendarConflictError(error.message || undefined);
    }
    throw new Error(`Failed to update calendar event: ${error.message}`);
  }

  const updated = data as CalendarEvent;
  const action =
    input.status === "cancelled"
      ? "cancelled"
      : input.status !== undefined && input.status !== existing.status
        ? "status_changed"
        : input.start_at !== undefined || input.end_at !== undefined
          ? "rescheduled"
          : "updated";

  await recordHistory(ctx, eventId, action, {
    from_status: existing.status,
    to_status: updated.status,
    start_at: updated.start_at,
    end_at: updated.end_at,
  });

  if (updated.deal_id || updated.contact_id) {
    const mappedTrigger =
      action === "cancelled"
        ? "appointment_cancelled"
        : action === "rescheduled"
          ? "appointment_rescheduled"
          : action === "status_changed" && updated.status === "confirmed"
            ? "appointment_confirmed"
            : action === "status_changed" && updated.status === "completed"
              ? "appointment_completed"
              : action === "status_changed" && updated.status === "no_show"
                ? "appointment_no_show"
                : null;
    if (mappedTrigger) {
      try {
        await processLeadLifecycleEvent({
          accountId: ctx.accountId,
          triggerEvent: mappedTrigger,
          idempotencyKey: `cal_${mappedTrigger}:${updated.id}:${updated.updated_at}`,
          dealId: updated.deal_id,
          contactId: updated.contact_id,
          conversationId: updated.conversation_id,
          eventTitle: updated.title,
          reason: `Calendar appointment ${mappedTrigger.replace("appointment_", "")}: ${updated.title}`,
        });
      } catch (hookErr) {
        console.warn("[lead-intel] calendar update hook failed:", hookErr);
      }
    }

    if (
      action === "status_changed" &&
      updated.status === "completed" &&
      updated.contact_id
    ) {
      void dispatchAppointmentMilestoneConversion({
        admin: supabaseAdmin(),
        accountId: ctx.accountId,
        contactId: updated.contact_id,
        conversationId: updated.conversation_id,
        dealId: updated.deal_id,
        appointmentId: updated.id,
        milestone: "demo_attended",
      }).catch(() => {});
    }
  }

  // Non-blocking Google Calendar + Hub event sync
  try {
    const admin = supabaseAdmin();
    const extId = (updated as CalendarEvent & { external_calendar_event_id?: string | null })
      .external_calendar_event_id;
    if (updated.status === "cancelled" && extId) {
      await deleteGoogleCalendarEvent({
        admin,
        accountId: ctx.accountId,
        appointmentId: updated.id,
        externalEventId: extId,
      });
    } else if (updated.status !== "cancelled") {
      const gcalRes = await syncCrmAppointmentToGoogleCalendar({
        admin,
        accountId: ctx.accountId,
        appointment: {
          id: updated.id,
          title: updated.title,
          description: updated.description,
          start_at: updated.start_at,
          end_at: updated.end_at,
          timezone: updated.timezone,
          assigned_user_id: updated.assigned_user_id,
          meeting_link: updated.meeting_link,
          external_calendar_event_id: extId ?? null,
        },
      });
      if (gcalRes.ok && gcalRes.externalEventId && !extId) {
        await admin
          .from("calendar_events")
          .update({
            external_calendar_event_id: gcalRes.externalEventId,
            ...(gcalRes.meetLink && !updated.meeting_link
              ? { meeting_link: gcalRes.meetLink }
              : {}),
          })
          .eq("id", updated.id)
          .eq("account_id", ctx.accountId);
      }
    }

    const hubEventType =
      updated.status === "cancelled"
        ? "appointment.cancelled"
        : updated.status === "completed"
          ? "appointment.completed"
          : "appointment.rescheduled";

    void dispatchIntegrationEvent({
      admin,
      accountId: ctx.accountId,
      eventType: hubEventType,
      entityType: "appointment",
      entityId: updated.id,
      contactId: updated.contact_id,
      conversationId: updated.conversation_id,
      dealId: updated.deal_id,
      idempotencySuffix: updated.updated_at,
      record: {
        appointment_id: updated.id,
        title: updated.title,
        appointment_date: updated.start_at,
        demo_request_status: updated.status,
      },
    }).catch(() => {});
  } catch (err) {
    console.warn("[google-calendar] update sync failed (non-blocking):", err);
  }

  const [enriched] = await enrichEvents(ctx, [updated]);
  return enriched;
}

export async function rescheduleEvent(
  ctx: AccountContext,
  eventId: string,
  input: {
    start_at: string;
    end_at: string;
    all_day?: boolean;
    timezone?: string;
  },
): Promise<CalendarEvent> {
  const { event: existing } = await getEventById(ctx, eventId);
  if (TERMINAL_EVENT_STATUSES.has(existing.status)) {
    throw new CalendarValidationError(
      `Cannot reschedule an event with status "${existing.status}".`,
    );
  }
  return updateEvent(ctx, eventId, {
    start_at: input.start_at,
    end_at: input.end_at,
    all_day: input.all_day,
    timezone: input.timezone,
  });
}

export async function updateEventStatus(
  ctx: AccountContext,
  eventId: string,
  input: {
    status: CalendarEventStatus;
    cancellation_reason?: string | null;
  },
): Promise<CalendarEvent> {
  return updateEvent(ctx, eventId, {
    status: input.status,
    cancellation_reason: input.cancellation_reason,
  });
}

export async function cancelEvent(
  ctx: AccountContext,
  eventId: string,
  reason?: string | null,
): Promise<CalendarEvent> {
  return updateEvent(ctx, eventId, {
    status: "cancelled",
    cancellation_reason: reason ?? null,
  });
}

export async function listContactAppointments(
  ctx: AccountContext,
  contactId: string,
): Promise<CalendarEvent[]> {
  await assertCalendarEntitlement(ctx.accountId);
  await assertAgentCanAccessContact(ctx, contactId);

  let q = ctx.supabase
    .from("calendar_events")
    .select(CALENDAR_EVENT_COLUMNS)
    .eq("account_id", ctx.accountId)
    .eq("contact_id", contactId)
    .order("start_at", { ascending: false })
    .limit(100);

  if (ctx.role === "agent") {
    q = q.or(`assigned_user_id.eq.${ctx.userId},created_by.eq.${ctx.userId}`);
  }

  const { data, error } = await q;
  if (error) {
    throw new Error(`Failed to load contact appointments: ${error.message}`);
  }
  return enrichEvents(ctx, (data ?? []) as CalendarEvent[]);
}

export async function getSummaryStats(
  ctx: AccountContext,
  options: { now?: Date; timeZone?: string } = {},
): Promise<CalendarSummaryStats> {
  await assertCalendarEntitlement(ctx.accountId);

  const now = options.now ?? new Date();
  const tz = options.timeZone?.trim() || "UTC";
  if (!isValidIanaTimeZone(tz)) {
    throw new CalendarValidationError("Invalid IANA timezone.");
  }
  const { startOfDayIso: startOfDay, endOfDayIso: endOfDay } =
    getDayBoundsInTimeZone(now, tz);
  const nowIso = now.toISOString();

  let q = ctx.supabase
    .from("calendar_events")
    .select("id, start_at, end_at, status")
    .eq("account_id", ctx.accountId);

  if (ctx.role === "agent") {
    q = q.or(`assigned_user_id.eq.${ctx.userId},created_by.eq.${ctx.userId}`);
  }

  const { data, error } = await q.limit(2000);
  if (error) {
    throw new Error(`Failed to compute calendar summary: ${error.message}`);
  }

  const stats: CalendarSummaryStats = {
    today: 0,
    upcoming: 0,
    completed: 0,
    cancelled: 0,
    no_show: 0,
  };

  for (const row of (data ?? []) as Array<{
    id: string;
    start_at: string;
    end_at: string;
    status: CalendarEventStatus;
  }>) {
    if (row.status === "completed") {
      stats.completed += 1;
    } else if (row.status === "cancelled") {
      stats.cancelled += 1;
    } else if (row.status === "no_show") {
      stats.no_show += 1;
    } else {
      if (row.start_at <= endOfDay && row.end_at >= startOfDay) {
        stats.today += 1;
      }
      if (row.start_at > nowIso) {
        stats.upcoming += 1;
      }
    }
  }

  return stats;
}
