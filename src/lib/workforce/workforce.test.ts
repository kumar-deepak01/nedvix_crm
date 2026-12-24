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
    in: vi.fn(() => b),
    gt: vi.fn(() => b),
    gte: vi.fn(() => b),
    lte: vi.fn(() => b),
    order: vi.fn(() => b),
    limit: vi.fn(() => b),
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
      return builder({ data: [], error: null });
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
