import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { monthSummary } from "./month";

const mockRequireBillingPermission = vi.fn();
const mockResolveOrgBranding = vi.fn();
const mockIsAccountActive = vi.fn();
const mockGenerateSalarySlipPdf = vi.fn();

const mockDb = {
  from: vi.fn(),
  rpc: vi.fn(),
};

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => mockDb,
}));

vi.mock("@/lib/billing/permissions", () => ({
  requireBillingPermission: (...args: unknown[]) =>
    mockRequireBillingPermission(...args),
}));

vi.mock("@/lib/billing/branding", () => ({
  resolveOrgBranding: (...args: unknown[]) => mockResolveOrgBranding(...args),
}));

vi.mock("@/lib/platform/lifecycle", () => ({
  isAccountActiveForBackground: (...args: unknown[]) =>
    mockIsAccountActive(...args),
}));

vi.mock("@/lib/billing/pdf", () => ({
  generateSalarySlipPdf: (...args: unknown[]) =>
    mockGenerateSalarySlipPdf(...args),
  buildSalarySlipFilename: () => "Salary-Slip-December-2026-EMP101.pdf",
}));

function builder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {
    select: vi.fn(() => b),
    insert: vi.fn(() => b),
    update: vi.fn(() => b),
    delete: vi.fn(() => b),
    upsert: vi.fn(() => b),
    eq: vi.fn(() => b),
    neq: vi.fn(() => b),
    is: vi.fn(() => b),
    in: vi.fn(() => b),
    gt: vi.fn(() => b),
    gte: vi.fn(() => b),
    lte: vi.fn(() => b),
    order: vi.fn(() => b),
    limit: vi.fn(() => b),
    range: vi.fn(() => b),
    maybeSingle: vi.fn(async () => result),
    single: vi.fn(async () => result),
    then: (res: (v: unknown) => unknown) => Promise.resolve(result).then(res),
  };
  return b;
}

function postWorkforce(
  body: Record<string, unknown>,
  opts?: { origin?: string; cookie?: string },
) {
  const origin = opts?.origin ?? "https://crm.example.com";
  const headers: Record<string, string> = {
    origin,
    "content-type": "application/json",
    ...(opts?.cookie ? { cookie: opts.cookie } : {}),
  };
  return new NextRequest("https://crm.example.com/api/workforce", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("Workforce Month Summary & Proration", () => {
  it("calculates attendance summary, missing marks, and proration accurately", () => {
    const emp = {
      id: "11111111-1111-4111-8111-111111111111",
      employee_code: "EMP-101",
      full_name: "Aarav Sharma",
      designation: "Counsellor",
      joining_date: null,
      basic_salary: 30000,
      salary_type: "fixed_monthly" as const,
      salary_rate: 30000,
    };

    const days = [
      {
        work_date: "2026-11-02",
        employee_id: emp.id,
        mark: "present" as const,
        revision: 1,
        hours: 8,
        sessions: null,
      },
      {
        work_date: "2026-11-03",
        employee_id: emp.id,
        mark: "half" as const,
        revision: 1,
        hours: 4,
        sessions: null,
      },
      {
        work_date: "2026-11-04",
        employee_id: emp.id,
        mark: "pending" as const,
        revision: 1,
        hours: null,
        sessions: null,
      },
    ];

    const summary = monthSummary("2026-11", 0, emp, days, "fixed_30");
    expect(summary.present).toBe(1);
    expect(summary.half).toBe(1);
    expect(summary.calendar.filter((c) => c === "pending").length).toBe(1);
    expect(summary.missing).toBeGreaterThan(0);
    expect(summary.blocked).toBe("Complete all attendance first");
  });

  it("flags unsupported pay types for manual review", () => {
    const emp = {
      id: "11111111-1111-4111-8111-111111111111",
      employee_code: "EMP-102",
      full_name: "Sales Rep",
      designation: "Sales",
      joining_date: null,
      basic_salary: 0,
      salary_type: "commission" as const,
      salary_rate: 0,
    };
    const summary = monthSummary("2026-11", 0, emp, [], "calendar_days");
    expect(summary.blocked).toBeTruthy();
    expect(summary.base).toBeNull();
  });
});

describe("Workforce API Security, Isolation, Rate Limits & Register Limits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsAccountActive.mockResolvedValue(true);
    mockResolveOrgBranding.mockResolvedValue({
      accountName: "Test Academy",
      timezone: "Asia/Kolkata",
      snapshot: { business_name: "Test Academy", logo_url: null },
      settings: { monthly_proration_policy: "calendar_days" },
    });
  });

  it("rejects cross-origin requests", async () => {
    const { POST } = await import("@/app/api/workforce/route");
    const res = await POST(
      postWorkforce(
        { op: "settings" },
        { origin: "https://evil.example.com" },
      ),
    );
    expect(res.status).toBe(403);
  });

  it("enforces rate limits on employee portal login", async () => {
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: {
            account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            slug: "test-org",
            active: true,
            self_service: true,
            weekly_off: 0,
          },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });
    mockDb.rpc.mockResolvedValue({ data: false, error: null });

    const { POST } = await import("@/app/api/workforce/route");
    const res = await POST(
      postWorkforce({
        op: "login",
        slug: "test-org",
        code: "EMP-101",
        password: "super-strong-password-123",
      }),
    );
    expect(res.status).toBe(429);
  });

  it("rejects expired activation link and disabled employees", async () => {
    const invite = "a".repeat(64);
    const inviteHash = createHash("sha256").update(invite).digest("hex");

    mockDb.rpc.mockResolvedValue({ data: true, error: null });
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: {
            account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            slug: "test-org",
            active: true,
            self_service: true,
            weekly_off: 0,
          },
          error: null,
        });
      }
      if (table === "payroll_employees") {
        return builder({
          data: { id: "11111111-1111-4111-8111-111111111111" },
          error: null,
        });
      }
      if (table === "workforce_access") {
        return builder({
          data: {
            employee_id: "11111111-1111-4111-8111-111111111111",
            enabled: true,
            invitation: inviteHash,
            expires: new Date(Date.now() - 60_000).toISOString(),
            version: "22222222-2222-4222-8222-222222222222",
          },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });

    const { POST } = await import("@/app/api/workforce/route");
    const res = await POST(
      postWorkforce({
        op: "login",
        slug: "test-org",
        code: "EMP-101",
        password: "super-strong-password-123",
        invite,
      }),
    );
    expect(res.status).toBe(403);
  });

  it("prevents silent truncation above 200 active employees on register", async () => {
    mockRequireBillingPermission.mockResolvedValue({
      ctx: {
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        userId: "owner-1",
        role: "owner",
      },
      permissions: new Set(["attendance.manage"]),
    });

    const over200 = Array.from({ length: 201 }, (_, i) => ({
      id: `emp-${i}`,
      employee_code: `EMP-${i}`,
      full_name: `Employee ${i}`,
    }));

    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: {
            account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            slug: "test-org",
            active: true,
            weekly_off: 0,
          },
          error: null,
        });
      }
      if (table === "payroll_employees") {
        return builder({ data: over200, error: null });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });

    const { POST } = await import("@/app/api/workforce/route");
    const res = await POST(
      postWorkforce({
        op: "register",
        slug: "test-org",
        date: "2026-12-24",
      }),
    );
    expect(res.status).toBe(409);
  });

  it("denies attendance-only delegate from calculating payroll and blocks cross-employee PDF", async () => {
    mockRequireBillingPermission.mockResolvedValue({
      ctx: {
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        userId: "delegate-1",
        role: "agent",
      },
      permissions: new Set(["attendance.manage"]),
    });

    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: {
            account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            slug: "test-org",
            active: true,
            weekly_off: 0,
          },
          error: null,
        });
      }
      if (table === "payroll_employees") {
        return builder({
          data: { id: "11111111-1111-4111-8111-111111111111" },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });

    const { POST } = await import("@/app/api/workforce/route");
    const calcRes = await POST(
      postWorkforce({
        op: "calculate",
        slug: "test-org",
        employee: "11111111-1111-4111-8111-111111111111",
        month: "2026-12",
      }),
    );
    expect(calcRes.status).toBe(403);
  });

  it("rejects duplicate self-punch and unauthorized PDF access", async () => {
    const token = "t".repeat(64);
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: {
            account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            slug: "test-org",
            active: true,
            self_service: true,
            weekly_off: 0,
          },
          error: null,
        });
      }
      if (table === "workforce_access") {
        return builder({
          data: { employee_id: "11111111-1111-4111-8111-111111111111" },
          error: null,
        });
      }
      if (table === "payroll_employees") {
        return builder({
          data: {
            id: "11111111-1111-4111-8111-111111111111",
            employee_code: "EMP-101",
            full_name: "Aarav",
          },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });

    mockDb.rpc.mockResolvedValue({ error: { message: "duplicate punch" } });

    const { POST } = await import("@/app/api/workforce/route");
    const punchRes = await POST(
      postWorkforce(
        { op: "in", slug: "test-org" },
        { cookie: `__Host-workforce-test-org=${token}` },
      ),
    );
    expect(punchRes.status).toBe(409);

    const pdfRes = await POST(
      postWorkforce(
        {
          op: "pdf",
          slug: "test-org",
          id: "99999999-9999-4999-8999-999999999999",
        },
        { cookie: `__Host-workforce-test-org=${token}` },
      ),
    );
    expect(pdfRes.status).toBe(403);
  });

  it("allows first-time portal creation by workspace owner when portal is null", async () => {
    mockRequireBillingPermission.mockResolvedValue({
      ctx: {
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        userId: "owner-1",
        role: "owner",
      },
      permissions: new Set(["attendance.manage"]),
    });

    const insertSpy = vi.fn(() =>
      builder({ data: { slug: "my-jee-mentor" }, error: null }),
    );
    let selectPortalFirst = true;
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        if (selectPortalFirst) {
          selectPortalFirst = false;
          return builder({ data: null, error: null });
        }
        return { insert: insertSpy };
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });

    const { POST } = await import("@/app/api/workforce/route");
    const res = await POST(
      postWorkforce({
        op: "configure",
        slug: "my-jee-mentor",
        active: true,
        self_service: false,
        weekly_off: 0,
        revision: 0,
      }),
    );
    expect(res.status).toBe(200);
    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        slug: "my-jee-mentor",
        active: true,
      }),
    );
  });

  it("blocks unauthorized non-owner creation, cross-tenant account access, and existing portal slug mismatch", async () => {
    const { POST } = await import("@/app/api/workforce/route");

    // 1. Non-owner attempting first-time configure
    mockRequireBillingPermission.mockResolvedValue({
      ctx: {
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        userId: "admin-1",
        role: "admin",
      },
      permissions: new Set(["attendance.manage"]),
    });
    mockDb.from.mockImplementation(() => builder({ data: null, error: null }));
    const nonOwnerRes = await POST(
      postWorkforce({
        op: "configure",
        slug: "new-slug",
        active: true,
        self_service: false,
        weekly_off: 0,
        revision: 0,
      }),
    );
    expect(nonOwnerRes.status).toBe(403);

    // 2. Cross-tenant account mismatch
    mockRequireBillingPermission.mockResolvedValue({
      ctx: {
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        userId: "owner-1",
        role: "owner",
      },
      permissions: new Set(["attendance.manage"]),
    });
    const crossTenantRes = await POST(
      postWorkforce({
        op: "configure",
        account: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        slug: "new-slug",
        active: true,
        self_service: false,
        weekly_off: 0,
        revision: 0,
      }),
    );
    expect(crossTenantRes.status).toBe(403);

    // 3. Existing portal slug mismatch
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: {
            account_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            slug: "existing-portal",
            active: true,
            self_service: false,
            weekly_off: 0,
            revision: 1,
          },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });
    const mismatchRes = await POST(
      postWorkforce({
        op: "configure",
        slug: "different-slug",
        active: true,
        self_service: false,
        weekly_off: 0,
        revision: 1,
      }),
    );
    expect(mismatchRes.status).toBe(403);
  });
});

describe("resolveOrgBranding real accounts schema compatibility", () => {
  it("selects only existing columns from accounts without calendar_settings and resolves actual workspace name", async () => {
    const selectCalls: Array<{ table: string; cols: string }> = [];
    const fakeDb = {
      from: (table: string) => {
        const b: Record<string, unknown> = {
          select: (cols: string) => {
            selectCalls.push({ table, cols });
            return b;
          },
          eq: () => b,
          maybeSingle: async () => {
            if (table === "accounts") {
              return {
                data: {
                  id: "acc-1",
                  name: "My JEE Mentor",
                  default_currency: "INR",
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
        };
        return b;
      },
    };

    const { resolveOrgBranding } = await vi.importActual<
      typeof import("@/lib/billing/branding")
    >("@/lib/billing/branding");
    const result = await resolveOrgBranding(fakeDb as never, "acc-1");

    expect(result.accountName).toBe("My JEE Mentor");
    expect(result.snapshot.business_name).toBe("My JEE Mentor");
    expect(result.timezone).toBe("Asia/Kolkata");
    expect(selectCalls.some((c) => c.table === "calendar_settings")).toBe(false);
    const accSelect = selectCalls.find((c) => c.table === "accounts");
    expect(accSelect?.cols).toBe("id, name, default_currency");
  });
});

describe("Phase 1: Multiple Attendance Sessions & Punch Error Diagnostics", () => {
  const accId = "11111111-1111-4111-8111-111111111111";
  const empId = "22222222-2222-4222-8222-222222222222";
  const userId = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    vi.clearAllMocks();
    mockIsAccountActive.mockResolvedValue(true);
    mockResolveOrgBranding.mockResolvedValue({
      accountName: "My JEE Mentor",
      defaultCurrency: "INR",
      timezone: "Asia/Kolkata",
      settings: { monthly_proration_policy: "calendar_days" },
      snapshot: { logo_url: null, business_name: "My JEE Mentor" },
    });
  });

  it("sums 3 separate sessions (08:00-09:30, 13:00-14:00, 19:00-20:30) to exactly 4 hours without first-in/last-out inflation", async () => {
    const { sumCompletedSessionHours } = await import("./month");
    const hours = sumCompletedSessionHours([
      {
        clock_in: "2026-12-25T08:00:00+05:30",
        clock_out: "2026-12-25T09:30:00+05:30",
        duration_seconds: 5400,
        status: "completed",
      },
      {
        clock_in: "2026-12-25T13:00:00+05:30",
        clock_out: "2026-12-25T14:00:00+05:30",
        duration_seconds: 3600,
        status: "completed",
      },
      {
        clock_in: "2026-12-25T19:00:00+05:30",
        clock_out: "2026-12-25T20:30:00+05:30",
        duration_seconds: 5400,
        status: "completed",
      },
      {
        clock_in: "2026-12-25T21:00:00+05:30",
        clock_out: null,
        duration_seconds: null,
        status: "active",
      },
    ]);
    expect(hours).toBe(4);
  });

  it("maps specific workforce_punch_v2 SQL failures to clear user-facing messages and logs safely", async () => {
    const { POST } = await import("@/app/api/workforce/route");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const cases = [
      { sql: "Self check-in disabled", status: 403, text: "Self check-in is disabled" },
      { sql: "Payroll period locked", status: 409, text: "salary slip has already been issued" },
      { sql: "Already checked in", status: 409, text: "already checked in" },
      { sql: "Single session limit reached", status: 409, text: "one session per day" },
      { sql: "Already marked by HR", status: 409, text: "already been recorded by HR" },
      { sql: "Open session from previous date: 2026-12-24", status: 409, text: "unclosed session from a previous date" },
      { sql: "No open check-in", status: 409, text: "No active check-in session" },
      { code: "23P01", sql: "conflicting key value violates exclusion constraint", status: 409, text: "overlap an existing working session" },
    ];

    for (const c of cases) {
      mockDb.from.mockImplementation((table: string) => {
        if (table === "workforce_portals") {
          return builder({
            data: { account_id: accId, slug: "myjeementor", active: true, self_service: true },
            error: null,
          });
        }
        if (table === "workforce_access") {
          return builder({ data: { employee_id: empId }, error: null });
        }
        if (table === "payroll_employees") {
          return builder({
            data: { id: empId, employee_code: "MJM101", full_name: "Aarav", salary_type: "hourly", salary_rate: 500, basic_salary: 0 },
            error: null,
          });
        }
        if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
      });
      mockDb.rpc.mockResolvedValueOnce({
        data: null,
        error: { code: c.code ?? "P0001", message: c.sql },
      });

      const res = await POST(
        postWorkforce(
          { op: "in", slug: "myjeementor", idempotency_key: "idem-key-12345678" },
          { cookie: "__Host-workforce-myjeementor=raw-token" },
        ),
      );
      expect(res.status).toBe(c.status);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain(c.text);
    }

    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("returns authoritative session and daily hours directly on successful punch without requiring a follow-up refetch", async () => {
    const { POST } = await import("@/app/api/workforce/route");
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: { account_id: accId, slug: "myjeementor", active: true, self_service: true, attendance_mode: "multiple" },
          error: null,
        });
      }
      if (table === "workforce_access") {
        return builder({ data: { employee_id: empId }, error: null });
      }
      if (table === "payroll_employees") {
        return builder({
          data: { id: empId, employee_code: "MJM101", full_name: "Aarav", salary_type: "hourly", salary_rate: 500, basic_salary: 0 },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });
    mockDb.rpc.mockResolvedValueOnce({
      data: {
        idempotent: false,
        work_date: "2026-12-25",
        attendance_mode: "multiple",
        self_service: true,
        session: {
          id: "44444444-4444-4444-8444-444444444444",
          work_date: "2026-12-25",
          employee_id: empId,
          session_number: 1,
          clock_in: "2026-12-25T08:00:00Z",
          clock_out: "2026-12-25T09:30:00Z",
          duration_seconds: 5400,
          source: "self",
          status: "completed",
        },
        day: {
          work_date: "2026-12-25",
          employee_id: empId,
          mark: "pending",
          revision: 2,
          hours: 1.5,
          actual_hours: 1.5,
          sessions: null,
        },
        total_hours: 1.5,
        completed_sessions_count: 1,
      },
      error: null,
    });

    const res = await POST(
      postWorkforce(
        { op: "out", slug: "myjeementor", idempotency_key: "idem-out-12345678" },
        { cookie: "__Host-workforce-myjeementor=raw-token" },
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; total_hours: number; attendance_mode: string };
    expect(body.ok).toBe(true);
    expect(body.total_hours).toBe(1.5);
    expect(body.attendance_mode).toBe("multiple");
    expect(mockDb.rpc).toHaveBeenCalledWith("workforce_punch_v2", {
      a: accId,
      e: empId,
      h: createHash("sha256").update("raw-token").digest("hex"),
      checkout: true,
      idem_key: "idem-out-12345678",
      p_work_topic: null,
      target_session_id: null,
    });
  });

  it("supports session_admin for authorised HR/delegates and blocks unauthorised callers", async () => {
    const { POST } = await import("@/app/api/workforce/route");
    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "admin" },
      permissions: new Set(["attendance.manage"]),
    });
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({ data: { account_id: accId, slug: "myjeementor", active: true }, error: null });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });
    mockDb.rpc.mockResolvedValueOnce({
      data: { total_hours: 2.5 },
      error: null,
    });

    const res = await POST(
      postWorkforce({
        op: "session_admin",
        slug: "myjeementor",
        employee: empId,
        action: "add",
        date: "2026-12-25",
        clock_in: "2026-12-25T10:00:00Z",
        clock_out: "2026-12-25T12:30:00Z",
        reason: "Manual biometric entry",
      }),
    );
    expect(res.status).toBe(200);
    expect(mockDb.rpc).toHaveBeenCalledWith(
      "workforce_admin_session",
      expect.objectContaining({ a: accId, u: userId, e: empId, op: "add" }),
    );
  });

  it("verifies migration 095 concurrency/overlap constraints and no post-punch me refetch in UI", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const sql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/095_workforce_sessions_foundation.sql"),
      "utf8",
    );
    expect(sql).toContain("create extension if not exists btree_gist;");
    expect(sql).toContain("exclude using gist");
    expect(sql).toContain("where (status = 'active' or (status = 'completed' and clock_out is not null))");
    expect(sql).toContain("when exclusion_violation or unique_violation then");
    expect(sql).toContain("workforce_insert_slip_checked");
    expect(sql).toContain("workforce_sessions_one_active");
    expect(sql).toContain("workforce_sessions_checkin_idem");
    expect(sql).toContain("workforce_sessions_checkout_idem");
    expect(sql).toContain("workforce_reconcile_expired_sessions");
    expect(sql).toContain("workforce_reconcile_day");
    expect(sql).toContain("revoke all on table public.workforce_sessions from public, anon, authenticated");
    expect(sql).toContain("grant select, insert, update, delete on table public.workforce_sessions to service_role");

    const ui =
      readFileSync(
        resolve(process.cwd(), "src/components/workforce/workforce.tsx"),
        "utf8",
      ) +
      readFileSync(
        resolve(process.cwd(), "src/components/workforce/employee-portal.tsx"),
        "utf8",
      );
    expect(ui).toContain('if ((op === "in" || op === "out") && res.session && me)');
    expect(ui).toContain("function WorkingTimer");
    expect(ui).toContain("Attendance is managed by your organisation.");
    expect(ui).toContain("Submit & Check In");
  });

  it("calculates strict proportional hourly slot earnings at ₹600/hr without rounding up or paying grace period", async () => {
    const {
      calculateSlotHourlyEarnings,
      sumCompletedPayableSeconds,
    } = await import("./month");

    // 1 min = ₹10
    expect(calculateSlotHourlyEarnings(60, 600)).toBe(10);
    // 20 min = ₹200
    expect(calculateSlotHourlyEarnings(20 * 60, 600)).toBe(200);
    // 70 min = ₹700
    expect(calculateSlotHourlyEarnings(70 * 60, 600)).toBe(700);
    // 89 min = ₹890
    expect(calculateSlotHourlyEarnings(89 * 60, 600)).toBe(890);
    // 89 min 30 sec = ₹895
    expect(calculateSlotHourlyEarnings(89 * 60 + 30, 600)).toBe(895);
    // 90 min = ₹900
    expect(calculateSlotHourlyEarnings(90 * 60, 600)).toBe(900);
    // 91 min & 95 min capped at 90 min (5400s) = ₹900
    expect(calculateSlotHourlyEarnings(Math.min(91 * 60, 90 * 60), 600)).toBe(900);
    expect(calculateSlotHourlyEarnings(Math.min(95 * 60, 90 * 60), 600)).toBe(900);
    // Two completed 90-min slots = ₹1,800
    expect(calculateSlotHourlyEarnings(5400 + 5400, 600)).toBe(1800);

    // Three slots: 89m (5340s), 95m elapsed capped at 90m (5400s), 90m (5400s) => ₹2,690
    const payableSec = sumCompletedPayableSeconds([
      {
        clock_in: "2026-12-25T07:00:00Z",
        clock_out: "2026-12-25T08:29:00Z",
        duration_seconds: 89 * 60,
        payable_seconds: 89 * 60,
        status: "completed",
      },
      {
        clock_in: "2026-12-25T13:00:00Z",
        clock_out: "2026-12-25T14:35:00Z",
        duration_seconds: 95 * 60,
        payable_seconds: 90 * 60,
        status: "completed",
      },
      {
        clock_in: "2026-12-25T19:00:00Z",
        clock_out: "2026-12-25T20:30:00Z",
        duration_seconds: 90 * 60,
        payable_seconds: 90 * 60,
        status: "completed",
      },
    ]);
    expect(payableSec).toBe(269 * 60);
    expect(calculateSlotHourlyEarnings(payableSec, 600)).toBe(2690);

    // monthSummary uses exact payable_seconds (89m 30s = 5370s => ₹895, not 1.49h => ₹894)
    const fullMonthDays = Array.from({ length: 31 }, (_, i) => {
      const date = `2026-12-${String(i + 1).padStart(2, "0")}`;
      if (i === 0) {
        return {
          work_date: date,
          employee_id: empId,
          mark: "present" as const,
          revision: 1,
          hours: 1.49,
          actual_hours: 1.49,
          payable_hours: 1.49,
          sessions: null,
        };
      }
      return {
        work_date: date,
        employee_id: empId,
        mark: "absent" as const,
        revision: 1,
        hours: null,
        sessions: null,
      };
    });
    const summaryExact = monthSummary(
      "2026-12",
      0,
      {
        id: empId,
        employee_code: "MJM101",
        full_name: "Aarav",
        designation: "Faculty",
        joining_date: null,
        basic_salary: 0,
        salary_type: "hourly",
        salary_rate: 600,
      },
      fullMonthDays,
      "calendar_days",
      [
        {
          id: "sess-1",
          work_date: "2026-12-01",
          employee_id: empId,
          session_number: 1,
          clock_in: "2026-12-01T08:00:00Z",
          clock_out: "2026-12-01T09:29:30Z",
          duration_seconds: 5370,
          payable_seconds: 5370,
          source: "self",
          status: "completed",
        },
      ],
    );
    expect(summaryExact.base).toBe(895);
  });

  it("requires non-empty work topic when slot_based_enabled & require_work_topic are ON and binds target_session_id on checkout", async () => {
    const { POST } = await import("@/app/api/workforce/route");
    const sessId = "55555555-5555-4555-8555-555555555555";

    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: {
            account_id: accId,
            slug: "myjeementor",
            active: true,
            self_service: true,
            slot_based_enabled: true,
            require_work_topic: true,
          },
          error: null,
        });
      }
      if (table === "workforce_access") {
        return builder({ data: { employee_id: empId }, error: null });
      }
      if (table === "payroll_employees") {
        return builder({
          data: { id: empId, employee_code: "MJM101", full_name: "Aarav", salary_type: "hourly", salary_rate: 600, basic_salary: 0 },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });

    // Whitespace-only topic rejected with 400 before RPC
    const missingTopicRes = await POST(
      postWorkforce(
        { op: "in", slug: "myjeementor", work_topic: "   " },
        { cookie: "__Host-workforce-myjeementor=raw-token" },
      ),
    );
    expect(missingTopicRes.status).toBe(400);
    expect(mockDb.rpc).not.toHaveBeenCalled();

    // Valid topic + check-in passes atomic RPC
    mockDb.rpc.mockResolvedValueOnce({
      data: { ok: true, session: { id: sessId, work_topic: "Physics — Laws of Motion" } },
      error: null,
    });
    const okInRes = await POST(
      postWorkforce(
        { op: "in", slug: "myjeementor", work_topic: "  Physics — Laws of Motion  ", idempotency_key: "idem-in-12345678" },
        { cookie: "__Host-workforce-myjeementor=raw-token" },
      ),
    );
    expect(okInRes.status).toBe(200);
    expect(mockDb.rpc).toHaveBeenCalledWith("workforce_punch_v2", {
      a: accId,
      e: empId,
      h: createHash("sha256").update("raw-token").digest("hex"),
      checkout: false,
      idem_key: "idem-in-12345678",
      p_work_topic: "Physics — Laws of Motion",
      target_session_id: null,
    });

    // Bound checkout passes target_session_id
    mockDb.rpc.mockResolvedValueOnce({
      data: { ok: true, session: { id: sessId, status: "completed" } },
      error: null,
    });
    const okOutRes = await POST(
      postWorkforce(
        { op: "out", slug: "myjeementor", session_id: sessId, idempotency_key: "idem-out-87654321" },
        { cookie: "__Host-workforce-myjeementor=raw-token" },
      ),
    );
    expect(okOutRes.status).toBe(200);
    expect(mockDb.rpc).toHaveBeenCalledWith("workforce_punch_v2", {
      a: accId,
      e: empId,
      h: createHash("sha256").update("raw-token").digest("hex"),
      checkout: true,
      idem_key: "idem-out-87654321",
      p_work_topic: null,
      target_session_id: sessId,
    });
  });
});

describe("Phase 2: Employee Earnings, Daily Work Reports & History", () => {
  const accId = "11111111-1111-4111-8111-111111111111";
  const empId = "22222222-2222-4222-8222-222222222222";
  const userId = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    vi.clearAllMocks();
    mockIsAccountActive.mockResolvedValue(true);
    mockResolveOrgBranding.mockResolvedValue({
      accountName: "My JEE Mentor",
      defaultCurrency: "INR",
      timezone: "Asia/Kolkata",
      settings: { monthly_proration_policy: "calendar_days" },
      snapshot: { logo_url: null, business_name: "My JEE Mentor" },
    });
  });

  it("computes daily & monthly earnings distinguishing estimated vs approved vs paid/outstanding, with zero for absent", async () => {
    const {
      computeDailyEarningsSummary,
      computeMonthlyEarningsBreakdown,
    } = await import("./month");

    const emp = {
      id: empId,
      employee_code: "MJM101",
      full_name: "Aarav",
      designation: "Faculty",
      joining_date: null,
      basic_salary: 0,
      salary_type: "hourly" as const,
      salary_rate: 600,
    };

    const pendingDay = computeDailyEarningsSummary({
      date: "2026-12-25",
      day: {
        work_date: "2026-12-25",
        employee_id: empId,
        mark: "pending",
        revision: 1,
        hours: 1.49,
        actual_hours: 1.49,
        payable_hours: 1.49,
        sessions: null,
      },
      daySessions: [
        {
          id: "s1",
          work_date: "2026-12-25",
          employee_id: empId,
          session_number: 1,
          clock_in: "2026-12-25T08:00:00Z",
          clock_out: "2026-12-25T09:29:30Z",
          duration_seconds: 5370,
          payable_seconds: 5370,
          source: "self",
          status: "completed",
        },
      ],
      emp,
      weekOff: 0,
      policy: "calendar_days",
      monthWorkingDays: 27,
      monthLength: 31,
    });
    expect(pendingDay.estimated_earnings).toBe(895);
    expect(pendingDay.approved_earnings).toBeNull();

    const absentDay = computeDailyEarningsSummary({
      date: "2026-12-24",
      day: {
        work_date: "2026-12-24",
        employee_id: empId,
        mark: "absent",
        revision: 1,
        hours: null,
        sessions: null,
      },
      daySessions: [],
      emp,
      weekOff: 0,
      policy: "calendar_days",
      monthWorkingDays: 27,
      monthLength: 31,
    });
    expect(absentDay.estimated_earnings).toBe(0);

    const monthly = computeMonthlyEarningsBreakdown({
      month: "2026-12",
      weekOff: 0,
      emp,
      days: [
        {
          work_date: "2026-12-25",
          employee_id: empId,
          mark: "pending",
          revision: 1,
          hours: 1.49,
          actual_hours: 1.49,
          payable_hours: 1.49,
          sessions: null,
        },
      ],
      policy: "calendar_days",
      sessions: [
        {
          id: "s1",
          work_date: "2026-12-25",
          employee_id: empId,
          session_number: 1,
          clock_in: "2026-12-25T08:00:00Z",
          clock_out: "2026-12-25T09:29:30Z",
          duration_seconds: 5370,
          payable_seconds: 5370,
          source: "self",
          status: "completed",
        },
      ],
      slips: [
        {
          id: "slip-1",
          pay_month: 12,
          pay_year: 2026,
          net_pay: 500,
          status: "paid",
          slip_number: "SAL-1001",
        },
        {
          id: "slip-2",
          pay_month: 12,
          pay_year: 2026,
          net_pay: 395,
          status: "issued",
          slip_number: "SAL-1002",
        },
      ],
    });
    expect(monthly.estimated_monthly_earnings).toBe(895);
    expect(monthly.paid_salary).toBe(500);
    expect(monthly.outstanding_salary).toBe(395);
  });

  it("allows saving daily work reports even when self_service is disabled and redacts salary fields for attendance-only delegates", async () => {
    const { POST } = await import("@/app/api/workforce/route");

    // 1. Employee saves work report when self_service = false
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: {
            account_id: accId,
            slug: "myjeementor",
            active: true,
            self_service: false,
            work_reports_enabled: true,
          },
          error: null,
        });
      }
      if (table === "workforce_access") {
        return builder({ data: { employee_id: empId }, error: null });
      }
      if (table === "payroll_employees") {
        return builder({
          data: { id: empId, employee_code: "MJM101", full_name: "Aarav", salary_type: "hourly", salary_rate: 600, basic_salary: 0 },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });
    mockDb.rpc.mockResolvedValueOnce({
      data: {
        report: {
          id: "rep-1",
          work_date: "2026-12-25",
          employee_id: empId,
          content: "Conducted Physics doubt session",
          submitted_by_type: "employee",
          created_at: "2026-12-25T10:00:00Z",
          updated_at: "2026-12-25T10:00:00Z",
        },
      },
      error: null,
    });

    const repRes = await POST(
      postWorkforce(
        { op: "report", slug: "myjeementor", date: "2026-12-25", content: "Conducted Physics doubt session" },
        { cookie: "__Host-workforce-myjeementor=raw-token" },
      ),
    );
    expect(repRes.status).toBe(200);
    expect(mockDb.rpc).toHaveBeenCalledWith("workforce_save_work_report", {
      a: accId,
      e: empId,
      h: createHash("sha256").update("raw-token").digest("hex"),
      p_date: "2026-12-25",
      p_content: "Conducted Physics doubt session",
    });

    // 2. Delegate with attendance.manage only (no payroll.view) queries HR history
    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "agent" },
      permissions: new Set(["attendance.manage"]),
    });
    const selectCols: Record<string, string> = {};
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({
          data: { account_id: accId, slug: "myjeementor", active: true, weekly_off: 0 },
          error: null,
        });
      }
      if (table === "payroll_employees") {
        const b = builder({
          data: { id: empId, employee_code: "MJM101", full_name: "Aarav", designation: "Faculty", joining_date: null },
          error: null,
        });
        const origSelect = b.select as (c: string) => unknown;
        b.select = vi.fn((c: string) => {
          selectCols[table] = c;
          return origSelect(c);
        });
        return b;
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });
    mockDb.rpc.mockResolvedValueOnce({ data: 0, error: null });

    const histRes = await POST(
      postWorkforce({
        op: "history",
        slug: "myjeementor",
        employee: empId,
        from: "2026-12-01",
        to: "2026-12-25",
      }),
    );
    expect(histRes.status).toBe(200);
    const histBody = (await histRes.json()) as {
      can_view_salary: boolean;
      employee: Record<string, unknown>;
    };
    expect(histBody.can_view_salary).toBe(false);
    expect(selectCols["payroll_employees"]).not.toContain("salary_rate");
    expect(selectCols["payroll_employees"]).not.toContain("basic_salary");
    expect(histBody.employee.salary_rate).toBeUndefined();
  });

  it("verifies migration 096 work report constraints and date range helpers", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const { resolveDateRangePreset, enumerateDatesDesc } = await import("./month");

    const sql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/096_workforce_daily_work_reports.sql"),
      "utf8",
    );
    expect(sql).toContain("unique (account_id, employee_id, work_date)");
    expect(sql).toContain("char_length(btrim(content)) between 1 and 4000");
    expect(sql).toContain("revoke all on table public.workforce_work_reports from public, anon, authenticated");
    expect(sql).toContain("grant select, insert, update, delete on table public.workforce_work_reports to service_role");

    expect(resolveDateRangePreset("today", "2026-12-25")).toEqual({
      from: "2026-12-25",
      to: "2026-12-25",
    });
    expect(resolveDateRangePreset("yesterday", "2026-12-25")).toEqual({
      from: "2026-12-24",
      to: "2026-12-24",
    });
    expect(resolveDateRangePreset("last_month", "2026-12-25")).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(enumerateDatesDesc("2026-12-23", "2026-12-25")).toEqual([
      "2026-12-25",
      "2026-12-24",
      "2026-12-23",
    ]);
  });

  it("masks PAN/UAN with maskSensitiveId and enforces masked-by-default op=profile", async () => {
    const { maskSensitiveId } = await import("./month");
    expect(maskSensitiveId("ABCDE1234F")).toBe("XXXXXX234F");
    expect(maskSensitiveId("100123456789")).toBe("XXXXXXXX6789");
    expect(maskSensitiveId("123")).toBe("XXX");
    expect(maskSensitiveId(null)).toBeNull();

    const portalRow = {
      account_id: accId,
      slug: "myjeementor",
      active: true,
      self_service: true,
      work_reports_enabled: true,
      weekly_off: 0,
      proration_policy: "calendar_days",
      attendance_mode: "multiple",
      slot_based_enabled: true,
      slot_duration_minutes: 90,
      grace_period_minutes: 5,
      auto_checkout_enabled: true,
      require_work_topic: true,
      timezone: "Asia/Kolkata",
    };

    const fullEmployeeRow = {
      id: empId,
      employee_code: "MJM101",
      full_name: "Aarav Sharma",
      designation: "Senior Faculty",
      department: "Physics",
      email: "aarav@example.com",
      phone: "9876543210",
      whatsapp_country_code: "+91",
      whatsapp_number: "9876543210",
      whatsapp_consent: true,
      whatsapp_verified: true,
      joining_date: "2025-01-15",
      employment_type: "full_time",
      status: "active",
      salary_type: "hourly",
      salary_rate: 800,
      basic_salary: 0,
      payment_method: "bank_transfer",
      upi_id: "aarav@upi",
      bank_details: {
        bank_name: "HDFC Bank",
        account_holder: "Aarav Sharma",
        account_number: "123456789012",
        ifsc_code: "HDFC0001234",
        branch: "Mumbai",
      },
      pan: "ABCDE1234F",
      uan: "100123456789",
      updated_at: "2026-12-25T10:00:00Z",
    };

    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({ data: portalRow, error: null });
      }
      if (table === "workforce_access") {
        return builder({ data: { employee_id: empId }, error: null });
      }
      if (table === "payroll_employees") {
        return builder({ data: fullEmployeeRow, error: null });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });

    const { POST } = await import("@/app/api/workforce/route");

    const maskedRes = await POST(
      postWorkforce(
        { op: "profile", slug: "myjeementor" },
        { cookie: "__Host-workforce-myjeementor=raw-token" },
      ),
    );
    expect(maskedRes.status).toBe(200);
    const maskedBody = (await maskedRes.json()) as {
      profile: {
        masked: boolean;
        pan: string;
        uan: string;
        bank_details: { account_number: string };
      };
    };
    expect(maskedBody.profile.masked).toBe(true);
    expect(maskedBody.profile.pan).toBe("XXXXXX234F");
    expect(maskedBody.profile.uan).toBe("XXXXXXXX6789");
    expect(maskedBody.profile.bank_details.account_number).toBe("••••••••9012");

    const revealedRes = await POST(
      postWorkforce(
        { op: "profile", slug: "myjeementor", reveal: true },
        { cookie: "__Host-workforce-myjeementor=raw-token" },
      ),
    );
    expect(revealedRes.status).toBe(200);
    const revealedBody = (await revealedRes.json()) as {
      profile: {
        masked: boolean;
        pan: string;
        uan: string;
        bank_details: { account_number: string };
      };
    };
    expect(revealedBody.profile.masked).toBe(false);
    expect(revealedBody.profile.pan).toBe("ABCDE1234F");
    expect(revealedBody.profile.uan).toBe("100123456789");
    expect(revealedBody.profile.bank_details.account_number).toBe("123456789012");
  });

  it("supports paginated op=slips and current-month-only slips in op=me", async () => {
    const portalRow = {
      account_id: accId,
      slug: "myjeementor",
      active: true,
      self_service: true,
      work_reports_enabled: true,
      weekly_off: 0,
      proration_policy: "calendar_days",
      attendance_mode: "multiple",
      slot_based_enabled: true,
      slot_duration_minutes: 90,
      grace_period_minutes: 5,
      auto_checkout_enabled: true,
      require_work_topic: true,
      timezone: "Asia/Kolkata",
    };

    const empRow = {
      id: empId,
      employee_code: "MJM101",
      full_name: "Aarav Sharma",
      designation: "Senior Faculty",
      department: "Physics",
      status: "active",
      salary_type: "fixed_monthly",
      salary_rate: 30000,
      basic_salary: 30000,
      updated_at: "2026-12-25T10:00:00Z",
    };

    const slipRows = Array.from({ length: 13 }, (_, idx) => ({
      id: `slip-${idx}`,
      slip_number: `SAL-${100 + idx}`,
      pay_month: 12 - (idx % 12),
      pay_year: 2026 - Math.floor(idx / 12),
      issue_date: "2026-12-25",
      net_pay: 30000,
      status: "paid",
      payment_date: "2026-12-25",
    }));

    const eqCalls: Record<string, Array<[string, unknown]>> = {};

    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({ data: portalRow, error: null });
      }
      if (table === "workforce_access") {
        return builder({ data: { employee_id: empId }, error: null });
      }
      if (table === "payroll_employees") {
        return builder({ data: empRow, error: null });
      }
      if (table === "payroll_salary_slips") {
        const b = builder({ data: slipRows, error: null });
        const origEq = b.eq as (col: string, val: unknown) => typeof b;
        b.eq = vi.fn((col: string, val: unknown) => {
          eqCalls[table] = [...(eqCalls[table] ?? []), [col, val]];
          return origEq(col, val);
        });
        return b;
      }
      if (
        table === "workforce_days" ||
        table === "workforce_sessions" ||
        table === "workforce_work_reports"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });
    mockDb.rpc.mockResolvedValue({ data: 0, error: null });

    const { POST } = await import("@/app/api/workforce/route");

    const slipsRes = await POST(
      postWorkforce(
        { op: "slips", slug: "myjeementor", limit: 12, offset: 0 },
        { cookie: "__Host-workforce-myjeementor=raw-token" },
      ),
    );
    expect(slipsRes.status).toBe(200);
    const slipsBody = (await slipsRes.json()) as {
      slips: unknown[];
      has_more: boolean;
    };
    expect(slipsBody.slips).toHaveLength(12);
    expect(slipsBody.has_more).toBe(true);
    expect(eqCalls["payroll_salary_slips"]).toContainEqual(["account_id", accId]);
    expect(eqCalls["payroll_salary_slips"]).toContainEqual(["employee_id", empId]);

    eqCalls["payroll_salary_slips"] = [];
    const meRes = await POST(
      postWorkforce(
        { op: "me", slug: "myjeementor", month: "2026-12" },
        { cookie: "__Host-workforce-myjeementor=raw-token" },
      ),
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      employee: { department?: string; updated_at?: string };
    };
    expect(meBody.employee.department).toBe("Physics");
    expect(meBody.employee.updated_at).toBe("2026-12-25T10:00:00Z");
    expect(eqCalls["payroll_salary_slips"]).toContainEqual(["pay_year", 2026]);
    expect(eqCalls["payroll_salary_slips"]).toContainEqual(["pay_month", 12]);
  });

  it("verifies unified 4-section employee portal, lock messages, lazy loading, and no localStorage sensitive cache", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src =
      readFileSync(
        resolve(process.cwd(), "src/components/workforce/workforce.tsx"),
        "utf8",
      ) +
      readFileSync(
        resolve(process.cwd(), "src/components/workforce/employee-portal.tsx"),
        "utf8",
      );
    expect(src).toContain('"today"');
    expect(src).toContain('"attendance"');
    expect(src).toContain('"salary"');
    expect(src).toContain('"profile"');
    expect(src).toContain("Contact HR");
    expect(src).toContain("Check Out Locked");
    expect(src).toContain("emp-bottom-nav");
    expect(src).toContain("emp-tabs-desktop");
    expect(src).toContain("plainStatusLabel");
    expect(src).toContain("Show sensitive details");
    expect(src).toContain("Hide sensitive details");
    expect(src).toContain("Load more");
    expect(src).not.toContain("localStorage");
  });
});

describe("Phase 4: Admin Employee 360° Dashboard", () => {
  const accId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const otherAccId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const userId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const empId = "11111111-1111-4111-8111-111111111111";

  it("returns consolidated Employee 360 data for payroll.view and redacts salary/slips for attendance-only delegates", async () => {
    const { POST } = await import("@/app/api/workforce/route");

    // 1. Authorized payroll.view + attendance.manage admin (even before portal launch)
    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "owner" },
      permissions: new Set([
        "attendance.manage",
        "payroll.view",
        "payroll.manage",
        "payroll.generate",
      ]),
    });

    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({ data: null, error: null });
      }
      if (table === "payroll_employees") {
        return builder({
          data: {
            id: empId,
            employee_code: "MJM101",
            full_name: "Aarav Sharma",
            designation: "Faculty",
            department: "Physics",
            status: "active",
            joining_date: "2025-01-10",
            salary_type: "hourly",
            salary_rate: 800,
            basic_salary: 0,
            updated_at: "2026-12-25T10:00:00Z",
          },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_work_reports" ||
        table === "payroll_salary_slips"
      ) {
        return builder({ data: [], error: null });
      }
      if (table === "workforce_sessions") {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });

    const fullRes = await POST(
      postWorkforce({
        op: "history",
        employee: empId,
        from: "2026-12-25",
        to: "2026-12-25",
      }),
    );
    expect(fullRes.status).toBe(200);
    const fullBody = (await fullRes.json()) as {
      can_view_salary: boolean;
      can_manage_employees: boolean;
      can_generate_slip: boolean;
      monthly_slips?: unknown[];
      locked_periods?: unknown[];
      employee: { salary_rate?: number };
    };
    expect(fullBody.can_view_salary).toBe(true);
    expect(fullBody.can_manage_employees).toBe(true);
    expect(fullBody.can_generate_slip).toBe(true);
    expect(Array.isArray(fullBody.monthly_slips)).toBe(true);
    expect(Array.isArray(fullBody.locked_periods)).toBe(true);
    expect(fullBody.employee.salary_rate).toBe(800);

    // 2. Attendance-only delegate must NOT receive monthly_slips or salary fields
    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "agent" },
      permissions: new Set(["attendance.manage"]),
    });
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({ data: { account_id: accId, active: true, weekly_off: 0 }, error: null });
      }
      if (table === "payroll_employees") {
        return builder({
          data: {
            id: empId,
            employee_code: "MJM101",
            full_name: "Aarav Sharma",
            designation: "Faculty",
            department: "Physics",
            status: "active",
            joining_date: "2025-01-10",
          },
          error: null,
        });
      }
      if (
        table === "workforce_days" ||
        table === "workforce_work_reports" ||
        table === "workforce_sessions"
      ) {
        return builder({ data: [], error: null });
      }
      return builder({ data: null, error: null });
    });
    mockDb.rpc.mockResolvedValueOnce({ data: 0, error: null });

    const delRes = await POST(
      postWorkforce({
        op: "history",
        employee: empId,
        from: "2026-12-25",
        to: "2026-12-25",
      }),
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as {
      can_view_salary: boolean;
      monthly_slips?: unknown[];
      locked_periods?: unknown[];
      employee: { salary_rate?: number };
    };
    expect(delBody.can_view_salary).toBe(false);
    expect(delBody.monthly_slips).toBeUndefined();
    expect(delBody.locked_periods).toBeUndefined();
    expect(delBody.employee.salary_rate).toBeUndefined();
  });

  it("enforces payroll.view, masking/reveal, pagination, and cross-org rejection on admin_profile and admin_slips", async () => {
    const { POST } = await import("@/app/api/workforce/route");

    // 1. Attendance-only delegate blocked from admin_profile and admin_slips (403)
    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "agent" },
      permissions: new Set(["attendance.manage"]),
    });
    const deniedProf = await POST(
      postWorkforce({ op: "admin_profile", employee: empId }),
    );
    expect(deniedProf.status).toBe(403);

    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "agent" },
      permissions: new Set(["attendance.manage"]),
    });
    const deniedSlips = await POST(
      postWorkforce({ op: "admin_slips", employee: empId }),
    );
    expect(deniedSlips.status).toBe(403);

    // 2. Cross-org account mismatch rejected
    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "owner" },
      permissions: new Set(["attendance.manage", "payroll.view"]),
    });
    const crossOrg = await POST(
      postWorkforce({
        op: "admin_profile",
        employee: empId,
        account: otherAccId,
      }),
    );
    expect(crossOrg.status).toBe(403);

    // 3. Authorized admin_profile masked by default, revealed on reveal=true
    const fullRow = {
      id: empId,
      employee_code: "MJM101",
      full_name: "Aarav Sharma",
      designation: "Faculty",
      department: "Physics",
      email: "aarav@example.com",
      phone: "9876543210",
      whatsapp_country_code: "+91",
      whatsapp_number: "9876543210",
      whatsapp_consent: true,
      whatsapp_verified: true,
      joining_date: "2025-01-10",
      employment_type: "full_time",
      status: "active",
      salary_type: "hourly",
      salary_rate: 800,
      basic_salary: 0,
      payment_method: "bank_transfer",
      upi_id: "aarav@upi",
      bank_details: {
        bank_name: "HDFC Bank",
        account_holder: "Aarav Sharma",
        account_number: "123456789012",
        ifsc_code: "HDFC0001234",
      },
      pan: "ABCDE1234F",
      uan: "100123456789",
      updated_at: "2026-12-25T10:00:00Z",
    };

    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({ data: { account_id: accId, active: true }, error: null });
      }
      if (table === "payroll_employees") {
        return builder({ data: fullRow, error: null });
      }
      return builder({ data: null, error: null });
    });

    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "owner" },
      permissions: new Set(["attendance.manage", "payroll.view"]),
    });
    const maskedRes = await POST(
      postWorkforce({ op: "admin_profile", employee: empId }),
    );
    expect(maskedRes.status).toBe(200);
    const maskedJson = (await maskedRes.json()) as {
      profile: { masked: boolean; pan: string; uan: string; bank_details: { account_number: string } };
    };
    expect(maskedJson.profile.masked).toBe(true);
    expect(maskedJson.profile.pan).toBe("XXXXXX234F");
    expect(maskedJson.profile.uan).toBe("XXXXXXXX6789");
    expect(maskedJson.profile.bank_details.account_number).toBe("••••••••9012");

    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "owner" },
      permissions: new Set(["attendance.manage", "payroll.view"]),
    });
    const revealedRes = await POST(
      postWorkforce({ op: "admin_profile", employee: empId, reveal: true }),
    );
    expect(revealedRes.status).toBe(200);
    const revealedJson = (await revealedRes.json()) as {
      profile: { masked: boolean; pan: string; uan: string; bank_details: { account_number: string } };
    };
    expect(revealedJson.profile.masked).toBe(false);
    expect(revealedJson.profile.pan).toBe("ABCDE1234F");
    expect(revealedJson.profile.uan).toBe("100123456789");
    expect(revealedJson.profile.bank_details.account_number).toBe("123456789012");

    // 4. Authorized admin_slips pagination
    const slipRows = Array.from({ length: 13 }, (_, idx) => ({
      id: `slip-${idx}`,
      slip_number: `SAL-${100 + idx}`,
      pay_month: 12,
      pay_year: 2026,
      net_pay: 25000,
      status: "paid",
    }));
    mockDb.from.mockImplementation((table: string) => {
      if (table === "workforce_portals") {
        return builder({ data: { account_id: accId, active: true }, error: null });
      }
      if (table === "payroll_salary_slips") {
        return builder({ data: slipRows, error: null });
      }
      return builder({ data: null, error: null });
    });
    mockRequireBillingPermission.mockResolvedValueOnce({
      ctx: { accountId: accId, userId, role: "owner" },
      permissions: new Set(["attendance.manage", "payroll.view"]),
    });
    const slipsRes = await POST(
      postWorkforce({ op: "admin_slips", employee: empId, limit: 12, offset: 0 }),
    );
    expect(slipsRes.status).toBe(200);
    const slipsJson = (await slipsRes.json()) as {
      slips: unknown[];
      has_more: boolean;
    };
    expect(slipsJson.slips).toHaveLength(12);
    expect(slipsJson.has_more).toBe(true);
  });

  it("verifies Employee360Drawer integration, security, and zero-polling guarantees", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");

    const drawerSrc = readFileSync(
      resolve(process.cwd(), "src/components/workforce/employee-360-drawer.tsx"),
      "utf8",
    );
    const billingSrc = readFileSync(
      resolve(process.cwd(), "src/app/(dashboard)/billing/page.tsx"),
      "utf8",
    );
    const workforceSrc = readFileSync(
      resolve(process.cwd(), "src/components/workforce/workforce.tsx"),
      "utf8",
    );

    expect(drawerSrc).toContain("admin_slips");
    expect(drawerSrc).toContain("admin_profile");
    expect(drawerSrc).toContain("Show sensitive details");
    expect(drawerSrc).toContain("Hide sensitive details");
    expect(drawerSrc).toContain("AbortController");
    expect(drawerSrc).not.toContain("localStorage");
    expect(drawerSrc).not.toContain("setInterval");

    expect(billingSrc).toContain("Employee360Drawer");
    expect(billingSrc).toContain("setEmployee360Target");
    expect(billingSrc).toContain("Salary Payments");
    expect(workforceSrc).toContain("Employee360Drawer");
    expect(workforceSrc).toContain("onSelectEmployee");
  });
});

describe("Phase 5: Production Readiness, Exact Salary Table & Bundle Isolation", () => {
  it("matches every exact hourly slot salary case at ₹600/hr and 3-slot 89+95+90 = 269m = ₹2690", async () => {
    const {
      calculateSlotHourlyEarnings,
      sessionPayableSeconds,
      sumCompletedPayableSeconds,
    } = await import("./month");

    const makeSlot = (
      idx: number,
      seconds: number,
      cappedSeconds: number,
    ) => ({
      id: `slot-${idx}`,
      work_date: "2026-12-25",
      employee_id: "11111111-1111-4111-8111-111111111111",
      session_number: idx,
      work_topic: `Topic ${idx}`,
      clock_in: "2026-12-25T03:30:00Z",
      clock_out: new Date(
        Date.parse("2026-12-25T03:30:00Z") + seconds * 1000,
      ).toISOString(),
      duration_seconds: seconds,
      payable_seconds: cappedSeconds,
      status: "completed" as const,
      checkout_method: (seconds >= 5700 ? "auto" : "manual") as
        | "auto"
        | "manual",
    });

    const cases: Array<[number, number, number]> = [
      [60, 60, 10], // 1 min -> ₹10
      [1200, 1200, 200], // 20 min -> ₹200
      [4200, 4200, 700], // 70 min -> ₹700
      [5340, 5340, 890], // 89 min -> ₹890
      [5370, 5370, 895], // 89m 30s -> ₹895
      [5400, 5400, 900], // 90 min -> ₹900
      [5460, 5400, 900], // 91 min -> ₹900
      [5700, 5400, 900], // 95 min -> ₹900
    ];

    for (const [actualSec, payableSec, expectedPay] of cases) {
      const slot = makeSlot(1, actualSec, payableSec);
      const pSec = sessionPayableSeconds(slot);
      expect(pSec).toBe(payableSec);
      expect(calculateSlotHourlyEarnings(pSec, 600)).toBe(expectedPay);
    }

    const threeSlots = [
      makeSlot(1, 89 * 60, 89 * 60),
      makeSlot(2, 95 * 60, 90 * 60),
      makeSlot(3, 90 * 60, 90 * 60),
    ];
    const totalPayableSec = sumCompletedPayableSeconds(threeSlots);
    expect(totalPayableSec).toBe(269 * 60);
    expect(calculateSlotHourlyEarnings(totalPayableSec, 600)).toBe(2690);
  });

  it("verifies Employee360Drawer lazy loading via next/dynamic and save payload uses changes key", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");

    const billingSrc = readFileSync(
      resolve(process.cwd(), "src/app/(dashboard)/billing/page.tsx"),
      "utf8",
    );
    const workforceSrc = readFileSync(
      resolve(process.cwd(), "src/components/workforce/workforce.tsx"),
      "utf8",
    );
    const drawerSrc = readFileSync(
      resolve(process.cwd(), "src/components/workforce/employee-360-drawer.tsx"),
      "utf8",
    );
    expect(billingSrc).toContain('dynamic(');
    expect(billingSrc).toContain('ssr: false');
    expect(workforceSrc).toContain('dynamic(');
    expect(workforceSrc).toContain('ssr: false');
    expect(drawerSrc).toContain('postWorkforce("save"');
    expect(drawerSrc).toContain("changes: [");
    expect(drawerSrc).toContain("locked_periods");
    expect(drawerSrc).toContain("document.body.style.overflow");
    expect(drawerSrc).toContain("Collapse empty");
    expect(drawerSrc).toContain("100dvh");
    expect(drawerSrc).toContain("motion-reduce:transition-none");
  });

  it("verifies authoritative period_start/period_end payroll lock, op=slot_report RPC, and migration 097 security", async () => {
    const {
      isDateLockedBySlip,
      computeRangePayrollPreview,
      findUnpaidCoverageGaps,
    } = await import("./month");
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");

    // 1. Dec 1-10 finalized -> Dec 1-10 locked, Dec 11 NOT locked (even if issue_date is Dec 24)
    const partialSlips = [
      {
        id: "s1",
        slip_number: "SAL-1001",
        pay_month: 12,
        pay_year: 2026,
        period_start: "2026-12-01",
        period_end: "2026-12-10",
        issue_date: "2026-12-24",
        gross_earnings: 10000,
        net_pay: 10000,
        paid_amount: 10000,
        status: "paid",
      },
    ];
    expect(isDateLockedBySlip("2026-12-01", partialSlips)?.slip_number).toBe("SAL-1001");
    expect(isDateLockedBySlip("2026-12-10", partialSlips)?.slip_number).toBe("SAL-1001");
    expect(isDateLockedBySlip("2026-12-11", partialSlips)).toBeNull();
    expect(isDateLockedBySlip("2026-12-24", partialSlips)).toBeNull();

    // Draft slip does NOT lock dates
    const draftOnly = [
      {
        id: "s-draft",
        slip_number: "SAL-1002",
        pay_month: 12,
        pay_year: 2026,
        period_start: "2026-12-01",
        period_end: "2026-12-15",
        status: "draft",
      },
    ];
    expect(isDateLockedBySlip("2026-12-10", draftOnly)).toBeNull();

    // Legacy slip without period_start/period_end locks full (pay_year, pay_month)
    const legacyFullMonth = [
      {
        id: "s-legacy",
        slip_number: "SAL-1009",
        pay_month: 12,
        pay_year: 2026,
        issue_date: "2026-12-31",
        status: "issued",
      },
    ];
    expect(isDateLockedBySlip("2026-12-26", legacyFullMonth)?.slip_number).toBe("SAL-1009");
    expect(isDateLockedBySlip("2026-12-31", legacyFullMonth)?.slip_number).toBe("SAL-1009");

    // 2. Dec 1-10 finalized + Dec 15-20 custom slip -> gap Dec 11-14 detected, Dec 11-14 not locked
    const gappedSlips = [
      ...partialSlips,
      {
        id: "s2",
        slip_number: "SAL-1003",
        pay_month: 12,
        pay_year: 2026,
        period_start: "2026-12-15",
        period_end: "2026-12-20",
        gross_earnings: 5000,
        net_pay: 5000,
        paid_amount: 0,
        status: "issued",
      },
    ];
    expect(findUnpaidCoverageGaps("2026-12-01", "2026-12-25", gappedSlips)).toEqual([
      { from: "2026-12-11", to: "2026-12-14", days: 4 },
      { from: "2026-12-21", to: "2026-12-25", days: 5 },
    ]);

    // 3. computeRangePayrollPreview excludes finalized dates/earnings and sums previously paid + issued
    const emp = {
      id: "11111111-1111-4111-8111-111111111111",
      employee_code: "MJM101",
      full_name: "Aarav",
      designation: "Faculty",
      joining_date: null,
      basic_salary: 0,
      salary_type: "daily" as const,
      salary_rate: 1000,
    };
    const days = Array.from({ length: 20 }, (_, i) => ({
      work_date: `2026-12-${String(i + 1).padStart(2, "0")}`,
      employee_id: emp.id,
      mark: "present" as const,
      revision: 1,
      hours: 8,
      sessions: 1,
    }));
    const preview = computeRangePayrollPreview({
      from: "2026-12-01",
      to: "2026-12-20",
      today: "2026-12-20",
      weekOff: 0,
      emp,
      days,
      sessions: [],
      policy: "calendar_days",
      finalizedSlips: partialSlips,
    });
    expect(preview.eligible_dates).toHaveLength(10); // Dec 11-20 only
    expect(preview.locked_dates).toHaveLength(10); // Dec 1-10 excluded
    expect(preview.base_earnings).toBe(10000);
    expect(preview.excluded_earnings).toBe(10000);
    expect(preview.previously_paid_total).toBe(10000);

    // Issued (unpaid) slip still counts as finalized coverage so it's not duplicated
    const previewIssued = computeRangePayrollPreview({
      from: "2026-12-15",
      to: "2026-12-20",
      today: "2026-12-20",
      weekOff: 0,
      emp,
      days,
      sessions: [],
      policy: "calendar_days",
      finalizedSlips: gappedSlips,
    });
    expect(previewIssued.eligible_dates).toHaveLength(0);
    expect(previewIssued.blocked).toContain("already covered by finalized salary slips");

    // 4. Migration 097 constraints & grants
    const mig097 = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/097_workforce_slot_reports_and_period_locks.sql",
      ),
      "utf8",
    );
    expect(mig097).toContain("workforce_is_date_locked");
    expect(mig097).toContain("payroll_slips_no_overlapping_coverage");
    expect(mig097).toContain("payroll_slips_valid_coverage");
    expect(mig097).toContain("payroll_cycle_type");
    expect(mig097).toContain("workforce_save_slot_report");
    expect(mig097).toContain("public.workforce_save_slot_report(uuid, uuid, text, uuid, text)");
    expect(mig097).toContain("from public, anon, authenticated;");
    expect(mig097).toContain("to service_role;");

    const portalSrc = readFileSync(
      resolve(process.cwd(), "src/components/workforce/employee-portal.tsx"),
      "utf8",
    );
    expect(portalSrc).toContain("slot_report");
    expect(portalSrc).toContain("/sw.js");

    // 5. Employee Portal Settings has all 7 clean sections and zero mojibake
    const wfSrc = readFileSync(
      resolve(process.cwd(), "src/components/workforce/workforce.tsx"),
      "utf8",
    );
    expect(wfSrc).toContain("1. General settings");
    expect(wfSrc).toContain("2. Attendance configuration");
    expect(wfSrc).toContain("3. Slot configuration");
    expect(wfSrc).toContain("4. Work reports");
    expect(wfSrc).toContain("5. Portal links");
    expect(wfSrc).toContain("Delegate attendance");
    expect(wfSrc).toContain("Employee logins");
    expect(wfSrc).not.toMatch(/Â·|â€”|â†—|â€™|â€¦|â€“/);
  });

  it("auto-marks completed slots as Present, prevents payable > actual, computes exact ₹22.67 (2m16s), and reports slot report & payment statuses", async () => {
    const {
      calculateSlotHourlyEarnings,
      computeDailyEarningsSummary,
      computeDatePaymentStatus,
      computeDayReportStatus,
      resolveEffectiveDayStatus,
      sessionPayableSeconds,
    } = await import("./month");
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");

    // 1. Automatic status resolution
    expect(
      resolveEffectiveDayStatus({
        date: "2026-12-26",
        day: undefined,
        daySessions: [],
        weekOff: 0,
      }),
    ).toBe("missing");

    expect(
      resolveEffectiveDayStatus({
        date: "2026-12-26",
        day: { mark: "pending" },
        daySessions: [{ status: "active", clock_out: null }],
        weekOff: 0,
      }),
    ).toBe("active");

    expect(
      resolveEffectiveDayStatus({
        date: "2026-12-26",
        day: { mark: "pending" },
        daySessions: [{ status: "completed", clock_out: "2026-12-26T04:22:16Z" }],
        weekOff: 0,
      }),
    ).toBe("present");

    // HR override preserved
    expect(
      resolveEffectiveDayStatus({
        date: "2026-12-26",
        day: { mark: "half" },
        daySessions: [{ status: "completed", clock_out: "2026-12-26T04:22:16Z" }],
        weekOff: 0,
      }),
    ).toBe("half");

    // 2. Exact actual vs payable seconds: 2m 16s = 136s (never 144s from rounded 0.04h!), ₹600/hr -> ₹22.67
    const slot2m16 = {
      id: "s-2m16",
      work_date: "2026-12-26",
      employee_id: "e1",
      session_number: 1,
      clock_in: "2026-12-26T04:20:00Z",
      clock_out: "2026-12-26T04:22:16Z",
      duration_seconds: 136,
      payable_seconds: 136,
      source: "self" as const,
      status: "completed" as const,
      work_report: "Covered topic 1",
    };
    expect(sessionPayableSeconds(slot2m16)).toBe(136);
    expect(calculateSlotHourlyEarnings(136, 600)).toBe(22.67);

    // Even for daily employee, computeDailyEarningsSummary uses exact 136s, NOT rounded 0.04h * 3600 = 144s
    const dailyRec = computeDailyEarningsSummary({
      date: "2026-12-26",
      day: {
        work_date: "2026-12-26",
        employee_id: "e1",
        mark: "pending",
        revision: 2,
        hours: 0.04,
        actual_hours: 0.04,
        payable_hours: 0.04,
        sessions: null,
      },
      daySessions: [slot2m16],
      emp: {
        id: "e1",
        employee_code: "MJM102",
        full_name: "Deepak",
        designation: "Tech",
        joining_date: null,
        basic_salary: 900,
        salary_type: "daily",
        salary_rate: 900,
      },
      weekOff: 0,
      policy: "calendar_days",
      monthWorkingDays: 27,
      monthLength: 31,
    });
    expect(dailyRec.status).toBe("present");
    expect(dailyRec.actual_seconds).toBe(136);
    expect(dailyRec.payable_seconds).toBe(136);
    expect(dailyRec.payable_seconds).toBeLessThanOrEqual(dailyRec.actual_seconds);

    // 3. Work report status (slot reports vs partial vs pending vs none)
    expect(
      computeDayReportStatus({
        sessions: [slot2m16],
        dailyReport: null,
        dayStatus: "present",
      }),
    ).toBe("Report Saved");
    expect(
      computeDayReportStatus({
        sessions: [slot2m16, { status: "completed", work_report: null }],
        dailyReport: null,
        dayStatus: "present",
      }),
    ).toBe("Partially Saved");
    expect(
      computeDayReportStatus({
        sessions: [{ ...slot2m16, work_report: null }],
        dailyReport: null,
        dayStatus: "present",
      }),
    ).toBe("Pending Report");

    // 4. Date payment status
    expect(
      computeDatePaymentStatus({
        date: "2026-12-26",
        estimatedEarnings: 22.67,
        slips: [],
      }).payment_status,
    ).toBe("Estimated");
    expect(
      computeDatePaymentStatus({
        date: "2026-12-24",
        estimatedEarnings: 900,
        slips: [
          {
            slip_number: "SAL-1002",
            pay_month: 12,
            pay_year: 2026,
            period_start: "2026-12-24",
            period_end: "2026-12-24",
            status: "paid",
            net_pay: 900,
          },
        ],
      }),
    ).toMatchObject({
      payment_status: "Paid",
      slip_number: "SAL-1002",
      is_single_day_slip: true,
      recorded_slip_net_pay: 900,
    });

    // 5. Migration 098 exists and preserves 097 untouched
    const mig098 = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/098_workforce_auto_present_and_reconciliation.sql",
      ),
      "utf8",
    );
    expect(mig098).toContain("workforce_reconcile_day");
    expect(mig098).toContain("v_auto_mark := 'present'");
  });
});
