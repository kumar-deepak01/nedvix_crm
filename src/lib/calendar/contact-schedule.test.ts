import { describe, expect, it, vi } from "vitest";
import {
  computeDraftIsoRange,
  createDefaultScheduleDraft,
  resolveDraftDurationMinutes,
} from "@/components/calendar/contact-schedule-fields";

describe("C2 contact schedule draft helpers", () => {
  it("defaults Schedule Meeting toggle to disabled", () => {
    const draft = createDefaultScheduleDraft("user-1");
    expect(draft.enabled).toBe(false);
    expect(draft.assigned_user_id).toBe("user-1");
    expect(draft.duration_preset).toBe("30");
  });

  it("resolves preset and custom durations with bounds", () => {
    const base = createDefaultScheduleDraft(null);
    expect(resolveDraftDurationMinutes({ ...base, duration_preset: "45" })).toBe(45);
    expect(
      resolveDraftDurationMinutes({
        ...base,
        duration_preset: "custom",
        custom_duration_minutes: 75,
      }),
    ).toBe(75);
    expect(
      resolveDraftDurationMinutes({
        ...base,
        duration_preset: "custom",
        custom_duration_minutes: 1,
      }),
    ).toBe(5);
  });

  it("computes ISO start and end timestamps from date, start_time and duration", () => {
    const draft = {
      ...createDefaultScheduleDraft(null),
      date: "2026-12-20",
      start_time: "10:00",
      duration_preset: "45" as const,
    };
    const range = computeDraftIsoRange(draft);
    expect(range).not.toBeNull();
    const diffMins = Math.round(
      (Date.parse(range!.endIso) - Date.parse(range!.startIso)) / 60000,
    );
    expect(diffMins).toBe(45);
  });
});

vi.mock("@/lib/auth/account", () => ({
  requireRole: vi.fn(),
  toErrorResponse: vi.fn((err: unknown) => {
    const status = (err as { status?: number })?.status ?? 500;
    return new Response(JSON.stringify({ error: "auth error" }), { status });
  }),
}));

vi.mock("@/lib/calendar/service", async () => {
  const actual = await vi.importActual<typeof import("./service")>("./service");
  return {
    ...actual,
    listContactAppointments: vi.fn(),
  };
});

import { requireRole } from "@/lib/auth/account";
import { CalendarForbiddenError, listContactAppointments } from "./service";
import { GET } from "@/app/api/calendar/contacts/[contactId]/appointments/route";

describe("GET /api/calendar/contacts/[contactId]/appointments", () => {
  it("returns 403 when agent requests appointments for a restricted contact", async () => {
    vi.mocked(requireRole).mockResolvedValueOnce({
      userId: "agent-1",
      accountId: "acc-1",
      role: "agent",
    } as never);
    vi.mocked(listContactAppointments).mockRejectedValueOnce(
      new CalendarForbiddenError("Restricted contact"),
    );

    const res = await GET(new Request("http://localhost/api/calendar/contacts/c1/appointments"), {
      params: Promise.resolve({ contactId: "c1" }),
    });
    expect(res.status).toBe(403);
  });

  it("returns 200 with contact appointments for authorized caller", async () => {
    vi.mocked(requireRole).mockResolvedValueOnce({
      userId: "admin-1",
      accountId: "acc-1",
      role: "admin",
    } as never);
    vi.mocked(listContactAppointments).mockResolvedValueOnce([
      { id: "ev-1", title: "Demo Class" } as never,
    ]);

    const res = await GET(new Request("http://localhost/api/calendar/contacts/c1/appointments"), {
      params: Promise.resolve({ contactId: "c1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.appointments).toHaveLength(1);
    expect(body.appointments[0].title).toBe("Demo Class");
  });
});
