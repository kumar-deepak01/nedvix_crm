import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetCurrentAccount,
  mockIsAccountActive,
  mockSupabaseAdmin,
} = vi.hoisted(() => ({
  mockGetCurrentAccount: vi.fn(),
  mockIsAccountActive: vi.fn(),
  mockSupabaseAdmin: vi.fn(),
}));

vi.mock("@/lib/auth/account", () => ({
  getCurrentAccount: mockGetCurrentAccount,
}));

vi.mock("@/lib/platform/lifecycle", () => ({
  isAccountActiveForBackground: mockIsAccountActive,
}));

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: mockSupabaseAdmin,
}));

vi.mock("@/lib/billing/whatsapp-salary", () => ({
  deliverSalarySlipViaWhatsApp: vi.fn(),
}));

import { GET as overviewGet } from "@/app/api/billing/overview/route";
import { POST as bulkPost } from "@/app/api/payroll/salary-slips/bulk/route";
import { POST as invoicesPost } from "@/app/api/billing/invoices/route";
import { requireBillingPermission } from "@/lib/billing/permissions";

function makeChain(result: unknown) {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = vi.fn(self);
  chain.eq = vi.fn(self);
  chain.neq = vi.fn(self);
  chain.in = vi.fn(self);
  chain.gte = vi.fn(self);
  chain.lte = vi.fn(self);
  chain.maybeSingle = vi.fn(async () => result);
  chain.single = vi.fn(async () => result);
  chain.then = (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

describe("P1.4 Tier A — API, Payroll & Billing Read Parallelization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentAccount.mockResolvedValue({
      accountId: "acc-1",
      userId: "user-1",
      role: "owner",
    });
    mockIsAccountActive.mockResolvedValue(true);
  });

  it("GET /api/billing/overview queries billing_settings only once and computes exact parallel totals", async () => {
    const tableCalls: Record<string, number> = {};
    mockSupabaseAdmin.mockReturnValue({
      from: (table: string) => {
        tableCalls[table] = (tableCalls[table] ?? 0) + 1;
        if (table === "accounts") {
          return makeChain({
            data: { id: "acc-1", name: "My JEE Mentor", default_currency: "INR" },
          });
        }
        if (table === "billing_settings") {
          return makeChain({ data: { employee_next_seq: 109 } });
        }
        if (table === "billing_invoices") {
          return makeChain({
            data: [
              {
                status: "paid",
                grand_total: 1000,
                amount_paid: 1000,
                balance_due: 0,
                due_date: "2026-12-01",
              },
              {
                status: "pending",
                grand_total: 500,
                amount_paid: 200,
                balance_due: 300,
                due_date: "2026-01-01",
              },
            ],
          });
        }
        if (table === "payroll_salary_slips") {
          return makeChain({
            data: [{ net_pay: 25000, status: "issued" }],
          });
        }
        return makeChain({ data: null });
      },
    });

    const res = await overviewGet(
      new Request("https://example.com/api/billing/overview"),
    );
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(tableCalls.billing_settings).toBe(1);
    expect(json.next_employee_code).toBe("MJM109");
    expect(json.summary).toEqual({
      collected: 1200,
      paid_invoices: 1,
      outstanding: 300,
      unpaid_invoices: 1,
      overdue_invoices: 1,
      net_payroll: 25000,
      issued_salary_slips: 1,
    });
  });

  it("requireBillingPermission fails closed (403) when organization is inactive under Promise.all", async () => {
    mockIsAccountActive.mockResolvedValue(false);
    mockSupabaseAdmin.mockReturnValue({
      from: () => makeChain({ data: { permissions: ["billing.view"] } }),
    });

    await expect(requireBillingPermission("billing.view")).rejects.toMatchObject({
      status: 403,
    });
  });

  it("POST /api/payroll/salary-slips/bulk batch-fetches employees in 1 query and handles missing & duplicate entries", async () => {
    const empId1 = "11111111-1111-4111-8111-111111111111";
    const empId2 = "22222222-2222-4222-8222-222222222222";
    const empIdMissing = "33333333-3333-4333-8333-333333333333";

    let employeeSelectCount = 0;
    let slipInsertCount = 0;
    let seq = 1001;

    mockSupabaseAdmin.mockReturnValue({
      rpc: vi.fn(async () => ({ data: `SAL-${seq++}`, error: null })),
      from: (table: string) => {
        if (table === "accounts") {
          return makeChain({
            data: { id: "acc-1", name: "My JEE Mentor", default_currency: "INR" },
          });
        }
        if (table === "billing_settings") {
          return makeChain({ data: { auto_send_salary_slip_whatsapp: false } });
        }
        if (table === "payroll_employees") {
          employeeSelectCount += 1;
          return makeChain({
            data: [
              {
                id: empId1,
                employee_code: "MJM101",
                full_name: "Alice",
                designation: "Dev",
                department: "Tech",
                payment_method: "bank_transfer",
                bank_details: { account_number: "1234567890" },
              },
              {
                id: empId2,
                employee_code: "MJM102",
                full_name: "Bob",
                designation: "Sales",
                department: "Growth",
                payment_method: "upi",
                bank_details: {},
              },
            ],
          });
        }
        if (table === "payroll_salary_slips") {
          return {
            insert: vi.fn(() => {
              slipInsertCount += 1;
              if (slipInsertCount === 2) {
                return makeChain({
                  data: null,
                  error: { code: "23505", message: "duplicate key" },
                });
              }
              return makeChain({
                data: {
                  id: `slip-${slipInsertCount}`,
                  slip_number: `SAL-${1000 + slipInsertCount}`,
                },
                error: null,
              });
            }),
          };
        }
        if (table === "payroll_salary_slip_items") {
          return { insert: vi.fn(async () => ({ error: null })) };
        }
        return makeChain({ data: null });
      },
    });

    const res = await bulkPost(
      new Request("https://example.com/api/payroll/salary-slips/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pay_month: 12,
          pay_year: 2026,
          issue_date: "2026-12-25",
          confirmed: true,
          entries: [
            { employee_id: empId1, basic_salary: 30000, additional_earnings: 2000, deductions: 500 },
            { employee_id: empId2, basic_salary: 20000 },
            { employee_id: empIdMissing, basic_salary: 15000 },
          ],
        }),
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(employeeSelectCount).toBe(1);
    expect(json.results).toEqual([
      { employee_id: empId1, status: "created", slip_number: "SAL-1001" },
      { employee_id: empId2, status: "skipped_duplicate", error: "duplicate key" },
      { employee_id: empIdMissing, status: "error", error: "Employee not found" },
    ]);
  });

  it("POST /api/billing/invoices short-circuits idempotency hits without allocating a new invoice number or reading branding", async () => {
    const rpcMock = vi.fn();
    let brandingReads = 0;
    mockSupabaseAdmin.mockReturnValue({
      rpc: rpcMock,
      from: (table: string) => {
        if (table === "billing_invoices") {
          return makeChain({
            data: { id: "inv-existing", invoice_number: "INV-1001", items: [] },
          });
        }
        if (table === "accounts" || table === "billing_settings") {
          brandingReads += 1;
          return makeChain({
            data: { id: "acc-1", name: "My JEE Mentor", default_currency: "INR" },
          });
        }
        return makeChain({ data: null });
      },
    });

    const res = await invoicesPost(
      new Request("https://example.com/api/billing/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: "idem-1",
          customer_name: "Aarav",
          issue_date: "2026-12-25",
          due_date: "2026-12-30",
          items: [{ name: "Tuition", quantity: 1, unit_price: 5000 }],
        }),
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.deduplicated).toBe(true);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(brandingReads).toBe(0);
  });

  it("POST /api/payroll/salary-slips/bulk returns 500 on batch employee query failure without creating partial or duplicate slips", async () => {
    const rpcMock = vi.fn();
    const slipInsertMock = vi.fn();
    mockSupabaseAdmin.mockReturnValue({
      rpc: rpcMock,
      from: (table: string) => {
        if (table === "accounts") {
          return makeChain({
            data: { id: "acc-1", name: "My JEE Mentor", default_currency: "INR" },
          });
        }
        if (table === "billing_settings") {
          return makeChain({ data: { auto_send_salary_slip_whatsapp: false } });
        }
        if (table === "payroll_employees") {
          return makeChain({ data: null, error: { message: "connection timeout" } });
        }
        if (table === "payroll_salary_slips") {
          return { insert: slipInsertMock };
        }
        return makeChain({ data: null });
      },
    });

    const res = await bulkPost(
      new Request("https://example.com/api/payroll/salary-slips/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pay_month: 12,
          pay_year: 2026,
          issue_date: "2026-12-25",
          confirmed: true,
          entries: [
            { employee_id: "11111111-1111-4111-8111-111111111111", basic_salary: 30000 },
          ],
        }),
      }),
    );

    expect(res.status).toBe(500);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(slipInsertMock).not.toHaveBeenCalled();
  });

  it("POST /api/payroll/salary-slips/bulk rejects inactive accounts (403) before querying employees", async () => {
    mockIsAccountActive.mockResolvedValue(false);
    const empSelectSpy = vi.fn();
    mockSupabaseAdmin.mockReturnValue({
      from: (table: string) => {
        if (table === "payroll_employees") empSelectSpy();
        return makeChain({ data: null });
      },
    });

    const res = await bulkPost(
      new Request("https://example.com/api/payroll/salary-slips/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pay_month: 12,
          pay_year: 2026,
          issue_date: "2026-12-25",
          confirmed: true,
          entries: [
            { employee_id: "11111111-1111-4111-8111-111111111111", basic_salary: 30000 },
          ],
        }),
      }),
    );

    expect(res.status).toBe(403);
    expect(empSelectSpy).not.toHaveBeenCalled();
  });
});

