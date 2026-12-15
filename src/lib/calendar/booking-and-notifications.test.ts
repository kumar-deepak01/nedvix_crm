import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

describe("068_calendar_booking_and_notifications migration", () => {
  const sql = readFileSync(
    path.join(
      process.cwd(),
      "supabase/migrations/068_calendar_booking_and_notifications.sql",
    ),
    "utf8",
  );
  const rollback = readFileSync(
    path.join(
      process.cwd(),
      "supabase/rollbacks/068_calendar_booking_and_notifications.rollback.sql",
    ),
    "utf8",
  );

  it("adds account booking preference columns and advisory-locked capacity trigger", () => {
    expect(sql).toContain("calendar_allow_overlapping");
    expect(sql).toContain("calendar_max_simultaneous");
    expect(sql).toContain("calendar_show_overlap_warning");
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("enforce_calendar_booking_capacity");
  });

  it("creates C3 template, rule, and notification log tables with RLS", () => {
    expect(sql).toContain("appointment_message_templates");
    expect(sql).toContain("appointment_notification_rules");
    expect(sql).toContain("appointment_notification_logs");
    expect(sql).toContain("UNIQUE (account_id, idempotency_key)");
    expect(rollback).toContain("DROP TABLE IF EXISTS appointment_notification_logs");
  });
});

vi.mock("@/lib/whatsapp/require-token", () => ({
  requireWorkspaceWhatsAppToken: vi.fn(),
}));

vi.mock("@/lib/whatsapp/send-message", async () => {
  const actual = await vi.importActual<typeof import("@/lib/whatsapp/send-message")>(
    "@/lib/whatsapp/send-message",
  );
  return {
    ...actual,
    sendMessageToConversation: vi.fn(),
  };
});

import { requireWorkspaceWhatsAppToken } from "@/lib/whatsapp/require-token";
import { sendMessageToConversation } from "@/lib/whatsapp/send-message";
import {
  CalendarConflictError,
  CalendarForbiddenError,
  createEventWithPolicy,
  updateBookingSettings,
} from "./service";
import {
  buildAppointmentTemplateVariables,
  buildMeetingLinkLabel,
  buildMeetingLinkSection,
  dispatchAppointmentNotification,
  formatContactAppointmentsForAi,
  isCustomerServiceWindowOpen,
  renderAppointmentNotificationMessage,
  renderAppointmentTemplate,
  retryAppointmentNotification,
} from "./notifications";
import type { AccountContext } from "@/lib/auth/account";
import type { CalendarEvent } from "./types";

function makeBookingCtx(
  accountConfig: {
    calendar_allow_overlapping?: boolean;
    calendar_max_simultaneous?: number | null;
    calendar_show_overlap_warning?: boolean;
  } = {},
  role: AccountContext["role"] = "admin",
): AccountContext {
  const tables: Record<string, Array<Record<string, unknown>>> = {
    accounts: [
      {
        id: "acc-1",
        name: "Nedvix Academy",
        calendar_allow_overlapping: accountConfig.calendar_allow_overlapping ?? false,
        calendar_max_simultaneous: accountConfig.calendar_max_simultaneous ?? null,
        calendar_show_overlap_warning:
          accountConfig.calendar_show_overlap_warning ?? true,
      },
    ],
    calendar_event_types: [
      {
        id: "et-appt",
        account_id: "acc-1",
        slug: "appointment",
        name: "Appointment",
        color: "#3b82f6",
        icon: "calendar",
        default_duration_minutes: 30,
        blocks_availability: true,
        is_active: true,
        is_system: true,
        sort_order: 1,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
    ],
    calendar_events: [],
    calendar_event_history: [],
    profiles: [
      { account_id: "acc-1", user_id: "agent-1", full_name: "Agent 1", email: "a1@test.com", account_role: "agent" },
      { account_id: "acc-1", user_id: "agent-2", full_name: "Agent 2", email: "a2@test.com", account_role: "agent" },
    ],
    contacts: [],
    deals: [],
    conversations: [],
  };

  let nextId = 1;
  const makeBuilder = (table: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    let pendingInsert: Record<string, unknown> | null = null;
    let pendingUpdate: Record<string, unknown> | null = null;

    const runRows = () =>
      (tables[table] ?? []).filter((r) => filters.every((fn) => fn(r)));

    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => {
        filters.push((r) => r[c] === v);
        return b;
      },
      neq: (c: string, v: unknown) => {
        filters.push((r) => r[c] !== v);
        return b;
      },
      lt: (c: string, v: string) => {
        filters.push((r) => String(r[c]) < v);
        return b;
      },
      gt: (c: string, v: string) => {
        filters.push((r) => String(r[c]) > v);
        return b;
      },
      not: (c: string, op: string, val: unknown) => {
        if (op === "is" && val === null) filters.push((r) => r[c] !== null);
        return b;
      },
      in: (c: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[c]));
        return b;
      },
      or: () => b,
      order: () => b,
      limit: () => b,
      insert: (row: Record<string, unknown>) => {
        pendingInsert = {
          id: `${table}-${nextId++}`,
          created_at: "2026-12-15T00:00:00Z",
          updated_at: "2026-12-15T00:00:00Z",
          ...row,
        };
        tables[table].push(pendingInsert);
        return b;
      },
      update: (patch: Record<string, unknown>) => {
        pendingUpdate = patch;
        return b;
      },
      single: async () => {
        if (pendingInsert) return { data: pendingInsert, error: null };
        if (pendingUpdate) {
          const rows = runRows();
          if (rows[0]) Object.assign(rows[0], pendingUpdate);
          return { data: rows[0] ?? null, error: null };
        }
        return { data: runRows()[0] ?? null, error: null };
      },
      maybeSingle: async () => ({ data: runRows()[0] ?? null, error: null }),
      then: (resolve: (v: { data: unknown; error: unknown }) => void) => {
        if (pendingInsert) return resolve({ data: [pendingInsert], error: null });
        if (pendingUpdate) {
          const rows = runRows();
          if (rows[0]) Object.assign(rows[0], pendingUpdate);
          return resolve({ data: rows, error: null });
        }
        return resolve({ data: runRows(), error: null });
      },
    };
    return b;
  };

  return {
    supabase: {
      from: (table: string) => makeBuilder(table),
      rpc: async () => ({ data: null, error: null }),
    } as unknown as AccountContext["supabase"],
    userId: "admin-1",
    accountId: "acc-1",
    role,
    account: { id: "acc-1", name: "Nedvix Academy" },
  };
}

describe("Organization booking policy (strict / unlimited / finite capacity)", () => {
  it("allows only 1 booking in strict mode, all 3 in unlimited mode, and 2 in capacity=2 mode", async () => {
    // 1. Strict mode
    const strictCtx = makeBookingCtx({ calendar_allow_overlapping: false });
    await createEventWithPolicy(strictCtx, {
      title: "M1",
      start_at: "2026-12-20T11:00:00Z",
      end_at: "2026-12-20T11:30:00Z",
      assigned_user_id: "agent-1",
    });
    await expect(
      createEventWithPolicy(strictCtx, {
        title: "M2",
        start_at: "2026-12-20T11:00:00Z",
        end_at: "2026-12-20T11:30:00Z",
        assigned_user_id: "agent-1",
      }),
    ).rejects.toBeInstanceOf(CalendarConflictError);

    // Different team member in same slot succeeds even in strict mode
    const diffAgent = await createEventWithPolicy(strictCtx, {
      title: "M3 (Agent 2)",
      start_at: "2026-12-20T11:00:00Z",
      end_at: "2026-12-20T11:30:00Z",
      assigned_user_id: "agent-2",
    });
    expect(diffAgent.event.assigned_user_id).toBe("agent-2");

    // 2. Unlimited mode
    const unlimitedCtx = makeBookingCtx({
      calendar_allow_overlapping: true,
      calendar_max_simultaneous: null,
      calendar_show_overlap_warning: true,
    });
    await createEventWithPolicy(unlimitedCtx, {
      title: "G1",
      start_at: "2026-12-21T11:00:00Z",
      end_at: "2026-12-21T11:30:00Z",
      assigned_user_id: "agent-1",
    });
    const g2 = await createEventWithPolicy(unlimitedCtx, {
      title: "G2",
      start_at: "2026-12-21T11:00:00Z",
      end_at: "2026-12-21T11:30:00Z",
      assigned_user_id: "agent-1",
    });
    const g3 = await createEventWithPolicy(unlimitedCtx, {
      title: "G3",
      start_at: "2026-12-21T11:00:00Z",
      end_at: "2026-12-21T11:30:00Z",
      assigned_user_id: "agent-1",
    });
    expect(g2.overlap_count).toBe(1);
    expect(g2.overlap_warning).toContain("simultaneous bookings");
    expect(g3.overlap_count).toBe(2);

    // 3. Finite capacity = 2
    const cap2Ctx = makeBookingCtx({
      calendar_allow_overlapping: true,
      calendar_max_simultaneous: 2,
    });
    await createEventWithPolicy(cap2Ctx, {
      title: "C1",
      start_at: "2026-12-22T11:00:00Z",
      end_at: "2026-12-22T11:30:00Z",
      assigned_user_id: "agent-1",
    });
    await createEventWithPolicy(cap2Ctx, {
      title: "C2",
      start_at: "2026-12-22T11:00:00Z",
      end_at: "2026-12-22T11:30:00Z",
      assigned_user_id: "agent-1",
    });
    await expect(
      createEventWithPolicy(cap2Ctx, {
        title: "C3",
        start_at: "2026-12-22T11:00:00Z",
        end_at: "2026-12-22T11:30:00Z",
        assigned_user_id: "agent-1",
      }),
    ).rejects.toBeInstanceOf(CalendarConflictError);
  });

  it("restricts updateBookingSettings to admin/owner and warns on existing overlaps when disabling", async () => {
    const agentCtx = makeBookingCtx({}, "agent");
    await expect(
      updateBookingSettings(agentCtx, { allow_overlapping: true }),
    ).rejects.toBeInstanceOf(CalendarForbiddenError);

    const adminCtx = makeBookingCtx({
      calendar_allow_overlapping: true,
      calendar_max_simultaneous: null,
    });
    await createEventWithPolicy(adminCtx, {
      title: "O1",
      start_at: "2026-12-23T11:00:00Z",
      end_at: "2026-12-23T11:30:00Z",
      assigned_user_id: "agent-1",
    });
    await createEventWithPolicy(adminCtx, {
      title: "O2",
      start_at: "2026-12-23T11:00:00Z",
      end_at: "2026-12-23T11:30:00Z",
      assigned_user_id: "agent-1",
    });
    const res = await updateBookingSettings(adminCtx, { allow_overlapping: false });
    expect(res.settings.allow_overlapping).toBe(false);
    expect(res.existing_overlap_warning).toContain("overlapping appointment");
  });
});

describe("C3 WhatsApp appointment notifications & AI context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("validates 24-hour customer service window strictly", () => {
    const now = new Date("2026-12-15T12:00:00Z");
    expect(isCustomerServiceWindowOpen("2026-12-15T10:00:00Z", now)).toBe(true);
    expect(isCustomerServiceWindowOpen("2026-12-14T11:59:59Z", now)).toBe(false);
    expect(isCustomerServiceWindowOpen(null, now)).toBe(false);
  });

  it("renders deterministic variables and never leaves unresolved placeholders", () => {
    const { rendered, unresolvedVars } = renderAppointmentTemplate(
      "Hi {{contact.first_name}}, {{meeting.title}} at {{meeting.time}} {{unknown.field}}",
      {
        "contact.first_name": "Aarav",
        "meeting.title": "Demo Class",
        "meeting.time": "11:00 AM",
      },
    );
    expect(rendered).toBe("Hi Aarav, Demo Class at 11:00 AM");
    expect(unresolvedVars).toEqual(["unknown.field"]);
  });

  it("blocks sending when 24h window is closed and sends via sendMessageToConversation when open", async () => {
    const sampleEvent: CalendarEvent = {
      id: "ev-1",
      account_id: "acc-1",
      event_type_id: "et-appt",
      event_type_slug: "appointment",
      title: "Demo Class",
      description: null,
      start_at: "2026-12-20T11:00:00Z",
      end_at: "2026-12-20T11:30:00Z",
      all_day: false,
      timezone: "Asia/Kolkata",
      status: "scheduled",
      priority: "normal",
      blocks_availability: true,
      assigned_user_id: "agent-1",
      contact_id: "c-1",
      deal_id: null,
      conversation_id: "conv-1",
      meeting_mode: "online",
      meeting_link: "https://meet.google.com/xyz",
      location: null,
      notes: null,
      cancellation_reason: null,
      cancelled_at: null,
      created_by: "agent-1",
      updated_by: "agent-1",
      created_at: "2026-12-15T00:00:00Z",
      updated_at: "2026-12-15T00:00:00Z",
      contact: { id: "c-1", name: "Aarav Sharma", phone: "+919876543210" },
      assigned_user: {
        user_id: "agent-1",
        full_name: "Priya",
        email: "priya@test.com",
        account_role: "agent",
      },
    };

    const makeNotifCtx = (lastInboundAt: string | null) => {
      const logs: Array<Record<string, unknown>> = [];
      const templates = [
        {
          id: "tpl-1",
          account_id: "acc-1",
          name: "Appointment Scheduled",
          description: null,
          trigger_type: "appointment.created",
          event_type_id: null,
          body: "Hi {{contact.first_name}}, confirmed for {{meeting.date}}!",
          is_active: true,
          is_default: true,
          created_at: "2026-12-15T00:00:00Z",
          updated_at: "2026-12-15T00:00:00Z",
        },
      ];
      const rules = [
        {
          id: "rule-1",
          account_id: "acc-1",
          trigger_type: "appointment.created",
          is_enabled: true,
          default_send_on_schedule: true,
          template_id: "tpl-1",
          fallback_meta_template_name: null,
          fallback_meta_template_language: "en_US",
          updated_at: "2026-12-15T00:00:00Z",
        },
      ];
      const tables: Record<string, Array<Record<string, unknown>>> = {
        appointment_message_templates: templates,
        appointment_notification_rules: rules,
        appointment_notification_logs: logs,
        conversations: [{ id: "conv-1", account_id: "acc-1", last_inbound_at: lastInboundAt }],
        calendar_events: [sampleEvent as unknown as Record<string, unknown>],
      };

      const makeB = (table: string) => {
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];
        let pendingInsert: Record<string, unknown> | null = null;
        let pendingUpdate: Record<string, unknown> | null = null;
        const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
        const b: Record<string, unknown> = {
          select: () => b,
          eq: (c: string, v: unknown) => {
            filters.push((r) => r[c] === v);
            return b;
          },
          not: () => b,
          gte: () => b,
          order: () => b,
          limit: () => b,
          insert: (row: Record<string, unknown>) => {
            pendingInsert = { id: `${table}-${logs.length + 1}`, ...row };
            tables[table].push(pendingInsert);
            return b;
          },
          upsert: (row: Record<string, unknown>) => {
            pendingInsert = { id: `${table}-${logs.length + 1}`, ...row };
            tables[table].push(pendingInsert);
            return b;
          },
          update: (patch: Record<string, unknown>) => {
            pendingUpdate = patch;
            return b;
          },
          single: async () => ({ data: pendingInsert ?? rows()[0] ?? null, error: null }),
          maybeSingle: async () => ({ data: pendingInsert ?? rows()[0] ?? null, error: null }),
          then: (res: (v: { data: unknown; error: unknown }) => void) => {
            if (pendingUpdate) {
              for (const r of rows()) Object.assign(r, pendingUpdate);
            }
            return res({ data: rows(), error: null });
          },
        };
        return b;
      };

      return {
        supabase: {
          from: (t: string) => makeB(t),
          rpc: async () => ({ data: null, error: null }),
        } as unknown as AccountContext["supabase"],
        userId: "agent-1",
        accountId: "acc-1",
        role: "admin",
        account: { id: "acc-1", name: "Nedvix Academy" },
      } satisfies AccountContext;
    };

    vi.mocked(requireWorkspaceWhatsAppToken).mockResolvedValue({
      phoneNumberId: "12345",
      wabaId: "67890",
      accessToken: "secret-token",
      connectionType: "manual_api",
    } as never);

    // 1. Closed window -> blocked_window_closed
    const closedCtx = makeNotifCtx(null);
    const closedRes = await dispatchAppointmentNotification({
      ctx: closedCtx,
      event: sampleEvent,
      triggerType: "appointment.created",
      sendNotification: true,
    });
    expect(closedRes.status).toBe("blocked_window_closed");
    expect(sendMessageToConversation).not.toHaveBeenCalled();

    // 2. Open window -> sends via sendMessageToConversation
    vi.mocked(sendMessageToConversation).mockResolvedValueOnce({
      messageId: "msg-db-1",
      whatsappMessageId: "wamid.123",
    });
    const openCtx = makeNotifCtx(new Date(Date.now() - 60_000).toISOString());
    const openRes = await dispatchAppointmentNotification({
      ctx: openCtx,
      event: sampleEvent,
      triggerType: "appointment.created",
      sendNotification: true,
    });
    expect(openRes.status).toBe("accepted");
    expect(openRes.whatsapp_message_id).toBe("wamid.123");
    expect(sendMessageToConversation).toHaveBeenCalledWith(
      expect.anything(),
      "acc-1",
      expect.objectContaining({
        conversationId: "conv-1",
        messageType: "text",
        senderType: "bot",
        skipFlowPause: true,
      }),
    );

    // 3. Retry guard: accepted cannot be retried
    const retryRes = await retryAppointmentNotification(
      openCtx,
      openRes.log_id!,
      async () => ({ event: sampleEvent }),
    );
    expect(retryRes.status).toBe("accepted");

    // 4. AI Agent Appointment Awareness
    const aiText = await formatContactAppointmentsForAi(
      openCtx.supabase,
      "acc-1",
      "c-1",
    );
    expect(aiText).toContain("Demo Class");
    expect(aiText).toContain("do NOT ask them to book again");
  });

  it("formats 12h AM/PM times, dynamic meeting link labels, and auto-includes link section safely", () => {
    expect(buildMeetingLinkLabel("Demo Class")).toBe("Demo Class Link");
    expect(buildMeetingLinkLabel("Appointment")).toBe("Appointment Link");
    expect(buildMeetingLinkLabel("Counselling Session")).toBe("Counselling Session Link");
    expect(buildMeetingLinkLabel("Client Meeting")).toBe("Client Meeting Link");

    const section = buildMeetingLinkSection({
      eventTypeName: "Demo Class",
      meetingMode: "online",
      meetingLink: "https://meet.google.com/abc-defg-hij",
    });
    expect(section).toContain("🔗 *Demo Class Link:*");
    expect(section).toContain("https://meet.google.com/abc-defg-hij");

    // Omitted when offline or link missing
    expect(
      buildMeetingLinkSection({
        eventTypeName: "Demo Class",
        meetingMode: "offline",
        meetingLink: "https://meet.google.com/abc-defg-hij",
      }),
    ).toBe("");
    expect(
      buildMeetingLinkSection({
        eventTypeName: "Demo Class",
        meetingMode: "online",
        meetingLink: "",
      }),
    ).toBe("");

    const vars = buildAppointmentTemplateVariables({
      event: {
        id: "ev-link-1",
        account_id: "acc-1",
        title: "Demo with Anil",
        description: null,
        event_type_id: "et-demo",
        event_type_slug: "demo_class",
        start_at: "2026-12-15T12:00:00.000Z", // 05:30 PM IST
        end_at: "2026-12-15T12:45:00.000Z", // 06:15 PM IST
        all_day: false,
        timezone: "Asia/Kolkata",
        status: "scheduled",
        priority: "normal",
        blocks_availability: true,
        assigned_user_id: "agent-1",
        contact_id: "c-1",
        deal_id: null,
        conversation_id: "conv-1",
        meeting_mode: "online",
        meeting_link: "https://meet.google.com/abc-defg-hij",
        location: null,
        notes: null,
        cancellation_reason: null,
        cancelled_at: null,
        created_by: "agent-1",
        updated_by: "agent-1",
        created_at: "2026-12-15T00:00:00Z",
        updated_at: "2026-12-15T00:00:00Z",
        event_type: {
          id: "et-demo",
          name: "Demo Class",
          slug: "demo_class",
          color: "#8b5cf6",
          icon: "video",
        },
        contact: {
          id: "c-1",
          name: "Anil",
          phone: "+919876543210",
          email: null,
        },
      },
      organizationName: "Nedvix Academy",
    });

    expect(vars["meeting.time"]).toBe("05:30 PM");
    expect(vars["meeting.end_time"]).toBe("06:15 PM");
    expect(vars["meeting.link_label"]).toBe("Demo Class Link");
    expect(vars["meeting.link_section"]).toContain("🔗 *Demo Class Link:*");

    // Auto-include appends link_section once when template lacks {{meeting.link}} or {{meeting.link_section}}
    const customWithoutLink = renderAppointmentNotificationMessage({
      templateBody: "Hi {{contact.first_name}}, your {{meeting.type}} is at {{meeting.time}}.",
      variables: vars,
      autoIncludeMeetingLink: true,
    });
    expect(customWithoutLink.rendered).toContain("05:30 PM");
    expect(customWithoutLink.rendered).toContain("🔗 *Demo Class Link:*");
    expect(customWithoutLink.rendered).toContain("https://meet.google.com/abc-defg-hij");

    // Does NOT duplicate when template already uses {{meeting.link}} or {{meeting.link_section}}
    const customWithSection = renderAppointmentNotificationMessage({
      templateBody: "Hi {{contact.first_name}},\n\n{{meeting.link_section}}",
      variables: vars,
      autoIncludeMeetingLink: true,
    });
    expect(customWithSection.rendered.match(/https:\/\/meet\.google\.com\/abc-defg-hij/g)?.length).toBe(1);

    // Disabled autoIncludeMeetingLink leaves custom template untouched
    const disabledAuto = renderAppointmentNotificationMessage({
      templateBody: "Hi {{contact.first_name}}, your {{meeting.type}} is at {{meeting.time}}.",
      variables: vars,
      autoIncludeMeetingLink: false,
    });
    expect(disabledAuto.rendered).not.toContain("https://meet.google.com/abc-defg-hij");
  });
});

describe("069_calendar_meeting_link_and_default_template migration", () => {
  it("adds auto_include_meeting_link and updates default template seeder safely", () => {
    const sql = readFileSync(
      path.join(
        process.cwd(),
        "supabase/migrations/069_calendar_meeting_link_and_default_template.sql",
      ),
      "utf8",
    );
    const rollback = readFileSync(
      path.join(
        process.cwd(),
        "supabase/rollbacks/069_calendar_meeting_link_and_default_template.rollback.sql",
      ),
      "utf8",
    );
    expect(sql).toContain("auto_include_meeting_link");
    expect(sql).toContain("{{meeting.link_section}}");
    expect(rollback).toContain("DROP COLUMN IF EXISTS auto_include_meeting_link");
  });
});
