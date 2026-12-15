import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

describe("066_calendar migration and rollback", () => {
  const migrationSql = readFileSync(
    path.join(process.cwd(), "supabase/migrations/066_calendar.sql"),
    "utf8",
  );
  const rollbackSql = readFileSync(
    path.join(process.cwd(), "supabase/rollbacks/066_calendar.rollback.sql"),
    "utf8",
  );

  it("enables btree_gist and defines half-open double-booking exclusion constraint", () => {
    expect(migrationSql).toContain("CREATE EXTENSION IF NOT EXISTS btree_gist");
    expect(migrationSql).toContain("EXCLUDE USING gist");
    expect(migrationSql).toContain("tstzrange(start_at, end_at, '[)') WITH &&");
    expect(migrationSql).toContain("status NOT IN ('cancelled', 'no_show')");
  });

  it("seeds all 11 default event types", () => {
    const slugs = [
      "appointment",
      "demo_class",
      "counselling_session",
      "follow_up_call",
      "client_meeting",
      "online_meeting",
      "offline_meeting",
      "sales_meeting",
      "payment_reminder",
      "support_session",
      "custom_event",
    ];
    for (const slug of slugs) {
      expect(migrationSql).toContain(`'${slug}'`);
    }
  });

  it("enforces RLS and chat-lock conversation access", () => {
    expect(migrationSql).toContain("can_access_calendar_event");
    expect(migrationSql).toContain("can_access_conversation");
    expect(migrationSql).toContain("ENABLE ROW LEVEL SECURITY");
  });

  it("ships a clean rollback script", () => {
    expect(rollbackSql).toContain("DROP TABLE IF EXISTS calendar_event_history");
    expect(rollbackSql).toContain("DROP TABLE IF EXISTS calendar_events");
    expect(rollbackSql).toContain("DROP TABLE IF EXISTS calendar_event_types");
  });
});

vi.mock("@/lib/auth/conversation-access", () => ({
  checkConversationAccess: vi.fn(async () => ({ ok: true, assignedAgentId: "agent-1" })),
}));

import { checkConversationAccess } from "@/lib/auth/conversation-access";
import {
  CalendarConflictError,
  CalendarForbiddenError,
  CalendarValidationError,
  createEvent,
  createEventType,
  getEventById,
  listEvents,
  rescheduleEvent,
} from "./service";
import type { AccountContext } from "@/lib/auth/account";

function makeMockCtx(overrides: Partial<AccountContext> = {}, customRows: Record<string, unknown[]> = {}): AccountContext {
  const tables: Record<string, unknown[]> = {
    calendar_event_types: [
      {
        id: "et-appt",
        account_id: "acc-1",
        slug: "appointment",
        name: "Appointment",
        color: "#3b82f6",
        icon: "calendar-check",
        default_duration_minutes: 30,
        blocks_availability: true,
        is_active: true,
        is_system: true,
        sort_order: 1,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
      {
        id: "et-rem",
        account_id: "acc-1",
        slug: "payment_reminder",
        name: "Payment Reminder",
        color: "#ef4444",
        icon: "credit-card",
        default_duration_minutes: 15,
        blocks_availability: false,
        is_active: true,
        is_system: true,
        sort_order: 9,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
    ],
    calendar_events: [],
    calendar_event_history: [],
    profiles: [{ account_id: "acc-1", user_id: "agent-1", full_name: "Agent One", email: "a1@test.com", account_role: "agent" }],
    accounts: [
      {
        id: "acc-1",
        calendar_allow_overlapping: false,
        calendar_max_simultaneous: null,
        calendar_show_overlap_warning: true,
      },
    ],
    contacts: [{ id: "contact-1", account_id: "acc-1", name: "John Doe", phone: "+15551234", email: null }],
    deals: [],
    conversations: [],
    ...customRows,
  };

  let nextId = 1;
  const makeBuilder = (table: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    let pendingInsert: Record<string, unknown> | null = null;
    let pendingUpdate: Record<string, unknown> | null = null;
    let pgError: { code?: string; message?: string } | null = null;

    const runRows = () =>
      ((tables[table] ?? []) as Array<Record<string, unknown>>).filter((r) =>
        filters.every((fn) => fn(r)),
      );

    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      neq: (col: string, val: unknown) => {
        filters.push((r) => r[col] !== val);
        return builder;
      },
      lt: (col: string, val: string) => {
        filters.push((r) => String(r[col]) < val);
        return builder;
      },
      gt: (col: string, val: string) => {
        filters.push((r) => String(r[col]) > val);
        return builder;
      },
      not: () => builder,
      in: (col: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      or: () => builder,
      order: () => builder,
      limit: () => builder,
      insert: (row: Record<string, unknown>) => {
        if (table === "calendar_events" && customRows.__simulateExclusion) {
          pgError = { code: "23P01", message: "calendar_events_no_double_booking" };
        } else if (
          table === "calendar_events" &&
          row.assigned_user_id &&
          !row.all_day &&
          row.blocks_availability !== false &&
          row.status !== "cancelled" &&
          row.status !== "no_show" &&
          (tables.calendar_events as Array<Record<string, unknown>>).some(
            (existing) =>
              existing.account_id === row.account_id &&
              existing.assigned_user_id === row.assigned_user_id &&
              !existing.all_day &&
              existing.blocks_availability !== false &&
              existing.status !== "cancelled" &&
              existing.status !== "no_show" &&
              String(existing.start_at) < String(row.end_at) &&
              String(row.start_at) < String(existing.end_at),
          )
        ) {
          pgError = { code: "23P01", message: "calendar_events_no_double_booking" };
        } else {
          pendingInsert = {
            id: `${table}-${nextId++}`,
            created_at: "2026-12-20T00:00:00Z",
            updated_at: "2026-12-20T00:00:00Z",
            ...row,
          };
          tables[table].push(pendingInsert);
        }
        return builder;
      },
      update: (patch: Record<string, unknown>) => {
        pendingUpdate = patch;
        return builder;
      },
      single: async () => {
        if (pgError) return { data: null, error: pgError };
        if (pendingInsert) return { data: pendingInsert, error: null };
        if (pendingUpdate) {
          const matched = runRows();
          if (matched[0]) Object.assign(matched[0], pendingUpdate);
          return { data: matched[0] ?? null, error: null };
        }
        const rows = runRows();
        return { data: rows[0] ?? null, error: null };
      },
      maybeSingle: async () => {
        const rows = runRows();
        return { data: rows[0] ?? null, error: null };
      },
      then: (resolve: (v: { data: unknown; error: unknown }) => void) => {
        if (pgError) return resolve({ data: null, error: pgError });
        if (pendingInsert) return resolve({ data: [pendingInsert], error: null });
        if (pendingUpdate) {
          const matched = runRows();
          if (matched[0]) Object.assign(matched[0], pendingUpdate);
          return resolve({ data: matched, error: null });
        }
        return resolve({ data: runRows(), error: null });
      },
    };
    return builder;
  };

  return {
    supabase: {
      from: (table: string) => makeBuilder(table),
      rpc: async () => ({ data: null, error: null }),
    } as unknown as AccountContext["supabase"],
    userId: "agent-1",
    accountId: "acc-1",
    role: "agent",
    account: { id: "acc-1", name: "Test Org" },
    ...overrides,
  };
}

describe("calendar service — scheduling & security", () => {
  it("blocks viewers from creating events or managing event types", async () => {
    const ctx = makeMockCtx({ role: "viewer" });
    await expect(
      createEvent(ctx, {
        title: "Demo",
        start_at: "2026-12-20T09:00:00Z",
        end_at: "2026-12-20T09:30:00Z",
      }),
    ).rejects.toBeInstanceOf(CalendarForbiddenError);

    await expect(
      createEventType(ctx, { name: "VIP" }),
    ).rejects.toBeInstanceOf(CalendarForbiddenError);
  });

  it("blocks agents from assigning events to another team member", async () => {
    const ctx = makeMockCtx({ role: "agent", userId: "agent-1" });
    await expect(
      createEvent(ctx, {
        title: "Demo",
        start_at: "2026-12-20T09:00:00Z",
        end_at: "2026-12-20T09:30:00Z",
        assigned_user_id: "agent-2",
      }),
    ).rejects.toBeInstanceOf(CalendarForbiddenError);
  });

  it("blocks agents from viewing another agent's event", async () => {
    const ctx = makeMockCtx(
      { role: "agent", userId: "agent-1" },
      {
        calendar_events: [
          {
            id: "ev-other",
            account_id: "acc-1",
            event_type_id: "et-appt",
            event_type_slug: "appointment",
            title: "Secret Call",
            description: null,
            start_at: "2026-12-20T09:00:00Z",
            end_at: "2026-12-20T09:30:00Z",
            all_day: false,
            timezone: "UTC",
            status: "scheduled",
            priority: "normal",
            blocks_availability: true,
            assigned_user_id: "agent-2",
            contact_id: null,
            deal_id: null,
            conversation_id: null,
            meeting_mode: "online",
            meeting_link: null,
            location: null,
            notes: null,
            cancellation_reason: null,
            cancelled_at: null,
            created_by: "agent-2",
            updated_by: "agent-2",
            created_at: "2026-12-20T00:00:00Z",
            updated_at: "2026-12-20T00:00:00Z",
          },
        ],
      },
    );
    await expect(getEventById(ctx, "ev-other")).rejects.toBeInstanceOf(
      CalendarForbiddenError,
    );
  });

  it("enforces chat-lock when linking a conversation", async () => {
    vi.mocked(checkConversationAccess).mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "CONVERSATION_LOCKED",
      error: "Conversation is locked",
    });
    const ctx = makeMockCtx({ role: "agent", userId: "agent-1" });
    await expect(
      createEvent(ctx, {
        title: "Follow-up",
        start_at: "2026-12-20T09:00:00Z",
        end_at: "2026-12-20T09:30:00Z",
        conversation_id: "conv-locked",
      }),
    ).rejects.toBeInstanceOf(CalendarForbiddenError);
  });

  it("rejects cross-tenant contact linking", async () => {
    const ctx = makeMockCtx({ role: "admin" });
    await expect(
      createEvent(ctx, {
        title: "Demo",
        start_at: "2026-12-20T09:00:00Z",
        end_at: "2026-12-20T09:30:00Z",
        contact_id: "foreign-contact",
      }),
    ).rejects.toBeInstanceOf(CalendarValidationError);
  });

  it("rejects overlapping appointments and maps DB 23P01 exclusion errors to CalendarConflictError", async () => {
    const ctx = makeMockCtx({ role: "admin", userId: "admin-1" });
    await createEvent(ctx, {
      title: "Slot 1",
      start_at: "2026-12-20T09:00:00Z",
      end_at: "2026-12-20T09:30:00Z",
      assigned_user_id: "agent-1",
    });

    // Overlapping
    await expect(
      createEvent(ctx, {
        title: "Slot 2",
        start_at: "2026-12-20T09:15:00Z",
        end_at: "2026-12-20T09:45:00Z",
        assigned_user_id: "agent-1",
      }),
    ).rejects.toBeInstanceOf(CalendarConflictError);

    // Consecutive boundary succeeds
    const adjacent = await createEvent(ctx, {
      title: "Slot 3",
      start_at: "2026-12-20T09:30:00Z",
      end_at: "2026-12-20T10:00:00Z",
      assigned_user_id: "agent-1",
    });
    expect(adjacent.title).toBe("Slot 3");

    // Non-blocking event type (payment_reminder) succeeds even during occupied slot
    const reminder = await createEvent(ctx, {
      title: "Payment Reminder",
      event_type_id: "et-rem",
      start_at: "2026-12-20T09:05:00Z",
      end_at: "2026-12-20T09:20:00Z",
      assigned_user_id: "agent-1",
    });
    expect(reminder.blocks_availability).toBe(false);

    // Concurrent DB exclusion violation (23P01)
    const raceCtx = makeMockCtx(
      { role: "admin", userId: "admin-1" },
      { __simulateExclusion: [true] },
    );
    await expect(
      createEvent(raceCtx, {
        title: "Race Slot",
        start_at: "2026-12-21T09:00:00Z",
        end_at: "2026-12-21T09:30:00Z",
        assigned_user_id: "agent-1",
      }),
    ).rejects.toBeInstanceOf(CalendarConflictError);
  });

  it("blocks rescheduling terminal (cancelled) events and supports range listing", async () => {
    const ctx = makeMockCtx({ role: "admin", userId: "admin-1" });
    const ev = await createEvent(ctx, {
      title: "Cancelled Call",
      start_at: "2026-12-20T11:00:00Z",
      end_at: "2026-12-20T11:30:00Z",
      status: "cancelled",
      assigned_user_id: "agent-1",
    });

    await expect(
      rescheduleEvent(ctx, ev.id, {
        start_at: "2026-12-20T12:00:00Z",
        end_at: "2026-12-20T12:30:00Z",
      }),
    ).rejects.toBeInstanceOf(CalendarValidationError);

    const listed = await listEvents(ctx, {
      start: "2026-12-20T00:00:00Z",
      end: "2026-12-21T00:00:00Z",
    });
    expect(listed.length).toBe(1);
  });
});

import { listContactAppointments, updateEvent } from "./service";

describe("calendar service — contact privacy, timezones & concurrency", () => {
  it("blocks agents from linking a restricted contact even without conversation_id", async () => {
    const ctx = makeMockCtx(
      { role: "agent", userId: "agent-1" },
      {
        conversations: [
          {
            id: "conv-1",
            account_id: "acc-1",
            contact_id: "contact-1",
            assigned_agent_id: "agent-2",
          },
        ],
      },
    );

    await expect(
      createEvent(ctx, {
        title: "Bypass Attempt",
        start_at: "2026-12-20T09:00:00Z",
        end_at: "2026-12-20T09:30:00Z",
        contact_id: "contact-1",
      }),
    ).rejects.toBeInstanceOf(CalendarForbiddenError);

    await expect(
      listContactAppointments(ctx, "contact-1"),
    ).rejects.toBeInstanceOf(CalendarForbiddenError);
  });

  it("rejects invalid IANA timezones", async () => {
    const ctx = makeMockCtx({ role: "admin", userId: "admin-1" });
    await expect(
      createEvent(ctx, {
        title: "Bad TZ",
        start_at: "2026-12-20T09:00:00Z",
        end_at: "2026-12-20T09:30:00Z",
        timezone: "Invalid/Zone",
      }),
    ).rejects.toBeInstanceOf(CalendarValidationError);
  });

  it("allows only one of two concurrent overlapping bookings and blocks changing non-blocking type into occupied slot", async () => {
    const ctx = makeMockCtx({ role: "admin", userId: "admin-1" });
    const results = await Promise.allSettled([
      createEvent(ctx, {
        title: "Concurrent A",
        start_at: "2026-12-22T10:00:00Z",
        end_at: "2026-12-22T10:30:00Z",
        assigned_user_id: "agent-1",
      }),
      createEvent(ctx, {
        title: "Concurrent B",
        start_at: "2026-12-22T10:00:00Z",
        end_at: "2026-12-22T10:30:00Z",
        assigned_user_id: "agent-1",
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      CalendarConflictError,
    );

    // Non-blocking reminder in the same slot succeeds, but flipping it to blocking fails with 409
    const rem = await createEvent(ctx, {
      title: "Reminder",
      event_type_id: "et-rem",
      start_at: "2026-12-22T10:05:00Z",
      end_at: "2026-12-22T10:20:00Z",
      assigned_user_id: "agent-1",
    });
    await expect(
      updateEvent(ctx, rem.id, { event_type_id: "et-appt" }),
    ).rejects.toBeInstanceOf(CalendarConflictError);
  });
});
