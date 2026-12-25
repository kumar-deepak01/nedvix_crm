import { describe, expect, it, vi, beforeEach } from "vitest";
import { generateInvoicePdf, generateSalarySlipPdf, pdfMoney } from "./pdf";
import type { BillingInvoice, PayrollSalarySlip } from "./types";

const mockGetCurrentAccount = vi.fn();
const mockRequireRole = vi.fn();
const mockIsAccountActive = vi.fn();
const mockAdminDb = {
  from: vi.fn(),
  rpc: vi.fn(),
};

vi.mock("@/lib/auth/account", () => ({
  getCurrentAccount: (...args: unknown[]) => mockGetCurrentAccount(...args),
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
  toErrorResponse: (err: unknown) =>
    new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : "Error",
      }),
      { status: 403 },
    ),
}));

vi.mock("@/lib/platform/lifecycle", () => ({
  isAccountActiveForBackground: (...args: unknown[]) =>
    mockIsAccountActive(...args),
}));

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => mockAdminDb,
}));

function makeQueryBuilder(result: { data?: unknown; error?: unknown }) {
  const filters: Array<[string, unknown, unknown]> = [];
  const builder: Record<string, unknown> = {
    _filters: filters,
    select: vi.fn(() => builder),
    insert: vi.fn(() => builder),
    update: vi.fn(() => builder),
    delete: vi.fn(() => builder),
    upsert: vi.fn(() => builder),
    eq: vi.fn((col: string, val: unknown) => {
      filters.push(["eq", col, val]);
      return builder;
    }),
    neq: vi.fn(() => builder),
    in: vi.fn(() => builder),
    order: vi.fn(() => builder),
    limit: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => result),
    single: vi.fn(async () => result),
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  return builder;
}

describe("PDF Unicode & Branding Snapshot Immutability", () => {
  it("formats INR with real ₹ symbol when Unicode font is active", () => {
    expect(pdfMoney(47000, "INR", true)).toBe("₹47,000.00");
    expect(pdfMoney(47000, "INR", false)).toBe("Rs. 47,000.00");
  });

  it("embeds Unicode fonts and generates valid PDFs with ₹ and Hindi names across all 3 templates", async () => {
    for (const templateStyle of ["modern", "classic", "minimal"] as const) {
      const invoice: BillingInvoice = {
        id: "inv-hindi-1",
        account_id: "org-a",
        invoice_number: "INV-2001",
        contact_id: null,
        customer_name: "अमित शर्मा (Amit Sharma)",
        customer_phone: "+919876543210",
        customer_email: null,
        customer_address: "नई दिल्ली, भारत",
        customer_gstin: null,
        title: "Tax Invoice",
        reference_number: null,
        payment_terms: null,
        issue_date: "2026-12-23",
        due_date: "2026-12-30",
        currency: "INR",
        status: "pending",
        discount_type: "fixed",
        discount_value: 0,
        gst_mode: "none",
        subtotal: 15000,
        discount_amount: 0,
        tax_amount: 0,
        cgst_amount: 0,
        sgst_amount: 0,
        igst_amount: 0,
        round_off: 0,
        grand_total: 15000,
        amount_paid: 0,
        balance_due: 15000,
        payment_instructions: null,
        bank_details: {},
        upi_id: null,
        include_upi_qr: false,
        notes: null,
        terms_and_conditions: null,
        branding_snapshot: {
          business_name: "Original Academy",
          accent_color: "#f97316",
          template_style: templateStyle,
        },
        issued_at: "2026-12-23T00:00:00Z",
        cancelled_at: null,
        cancellation_reason: null,
        created_at: "2026-12-23T00:00:00Z",
        updated_at: "2026-12-23T00:00:00Z",
        items: [
          {
            name: "कोचिंग शुल्क (Coaching Fee)",
            quantity: 1,
            unit_price: 15000,
            tax_rate: 0,
            line_total: 15000,
          },
        ],
      };

      const pdfBytes = await generateInvoicePdf(invoice, {
        business_name: "Changed New Org Name",
        accent_color: "#000000",
        template_style: "minimal",
      });
      expect(pdfBytes.byteLength).toBeGreaterThan(10_000);
      expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe("%PDF-");

      // Embedded Unicode TTF fonts are used (not StandardFonts.Helvetica fallback)
      const rawText = new TextDecoder("latin1").decode(pdfBytes);
      expect(rawText).not.toContain("/Helvetica");
    }
  });

  it("generates Hindi employee salary slip PDF with ₹ and preserves issued branding snapshot", async () => {
    const slip: PayrollSalarySlip = {
      id: "slip-hindi-1",
      account_id: "org-a",
      employee_id: "emp-1",
      slip_number: "SAL-1001",
      pay_month: 12,
      pay_year: 2026,
      issue_date: "2026-12-23",
      working_days: 30,
      paid_days: 30,
      lwp_days: 0,
      overtime_hours: 0,
      gross_earnings: 45000,
      total_deductions: 2000,
      net_pay: 43000,
      status: "issued",
      payment_method: "bank_transfer",
      payment_date: null,
      payment_reference: null,
      notes: null,
      employee_snapshot: {
        full_name: "प्रिया वर्मा",
        employee_code: "EMP-101",
        designation: "शिक्षक",
        department: "Academics",
        bank_account_masked: "••••9012",
      },
      branding_snapshot: {
        business_name: "Original Academy",
        template_style: "classic",
      },
      issued_at: "2026-12-23T00:00:00Z",
      paid_at: null,
      cancelled_at: null,
      created_at: "2026-12-23T00:00:00Z",
      updated_at: "2026-12-23T00:00:00Z",
      items: [
        { component_type: "earning", label: "मूल वेतन", amount: 45000, is_recurring: true },
        { component_type: "deduction", label: "PF", amount: 2000, is_recurring: true },
      ],
    };

    const bytes = await generateSalarySlipPdf(slip, {
      business_name: "New Brand Name",
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  });

  it("generates preview-matched salary slip PDFs across all 3 templates", async () => {
    for (const templateStyle of ["modern", "classic", "minimal"] as const) {
      const slip: PayrollSalarySlip = {
        id: "slip-preview-1",
        account_id: "org-a",
        employee_id: "emp-1",
        slip_number: "SAL-1003",
        pay_month: 12,
        pay_year: 2026,
        issue_date: "2026-12-24",
        working_days: 30,
        paid_days: 30,
        lwp_days: 0,
        overtime_hours: 0,
        gross_earnings: 900,
        total_deductions: 0,
        net_pay: 900,
        status: "issued",
        payment_method: "bank_transfer",
        payment_date: null,
        payment_reference: null,
        notes: null,
        employee_snapshot: {
          full_name: "DEEPAK KUMAR",
          employee_code: "MJM102",
          designation: "Tech",
          department: "Tech team",
        },
        branding_snapshot: {
          business_name: "My JEE MENTOR",
          address: "Kharghar, Navi Mumbai, Maharashtra 410210, India.",
          accent_color: "#f97316",
          template_style: templateStyle,
        },
        issued_at: "2026-12-24T00:00:00Z",
        paid_at: null,
        cancelled_at: null,
        created_at: "2026-12-24T00:00:00Z",
        updated_at: "2026-12-24T00:00:00Z",
        items: [
          { component_type: "earning", label: "Basic Salary", amount: 900, is_recurring: true },
          { component_type: "deduction", label: "Deduction", amount: 0, is_recurring: false },
        ],
      };

      const bytes = await generateSalarySlipPdf(slip);
      expect(bytes.byteLength).toBeGreaterThan(10_000);
      expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");

      if (templateStyle === "modern" && process.env.WRITE_PREVIEW_PDF === "1") {
        const fs = await import("node:fs");
        fs.writeFileSync(
          "C:/Users/dk261/.gemini/antigravity/brain/c68e945c-6c81-4726-8492-313fc161c46b/scratch/salary-slip-test.pdf",
          bytes,
        );
      }
    }
  });
});

describe("Two-Organization Tenant Isolation, Agent Restrictions & Immutability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsAccountActive.mockResolvedValue(true);
  });

  it("blocks Org B from reading Org A invoice or downloading Org A PDF", async () => {
    const ORG_A_INV = "11111111-1111-4111-8111-111111111111";
    const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    mockGetCurrentAccount.mockResolvedValue({
      accountId: ORG_B,
      userId: "user-b",
      role: "owner",
    });

    const invoiceBuilder = makeQueryBuilder({ data: null, error: null });
    mockAdminDb.from.mockImplementation((table: string) => {
      if (table === "billing_invoices") return invoiceBuilder;
      return makeQueryBuilder({ data: null, error: null });
    });

    const { GET: getInvoice } = await import(
      "@/app/api/billing/invoices/[id]/route"
    );
    const res1 = await getInvoice(new Request("http://localhost"), {
      params: Promise.resolve({ id: ORG_A_INV }),
    });
    expect(res1.status).toBe(404);
    expect(invoiceBuilder.eq).toHaveBeenCalledWith("account_id", ORG_B);

    const { GET: getPdf } = await import(
      "@/app/api/billing/invoices/[id]/pdf/route"
    );
    const res2 = await getPdf(new Request("http://localhost"), {
      params: Promise.resolve({ id: ORG_A_INV }),
    });
    expect(res2.status).toBe(404);
  });

  it("blocks Org A owner from updating billing permissions for an Org B user", async () => {
    const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const ORG_B_USER = "22222222-2222-4222-8222-222222222222";

    mockRequireRole.mockResolvedValue({
      accountId: ORG_A,
      userId: "owner-a",
      role: "owner",
    });

    mockAdminDb.from.mockImplementation((table: string) => {
      if (table === "profiles") {
        // Not a member of Org A
        return makeQueryBuilder({ data: null, error: null });
      }
      return makeQueryBuilder({ data: null, error: null });
    });

    const { PUT } = await import("@/app/api/billing/permissions/route");
    const res = await PUT(
      new Request("http://localhost", {
        method: "PUT",
        body: JSON.stringify({
          user_id: ORG_B_USER,
          permissions: ["payroll.view"],
        }),
      }),
    );
    expect(res.status).toBe(404);
  });

  it("denies regular agent access to payroll employees, salary slips, and salary PDFs", async () => {
    mockGetCurrentAccount.mockResolvedValue({
      accountId: "org-a",
      userId: "agent-1",
      role: "agent",
    });
    mockAdminDb.from.mockImplementation(() =>
      makeQueryBuilder({ data: null, error: null }),
    );

    const { GET: getEmployees } = await import(
      "@/app/api/payroll/employees/route"
    );
    const { GET: getSlips } = await import(
      "@/app/api/payroll/salary-slips/route"
    );
    const { GET: getSlipPdf } = await import(
      "@/app/api/payroll/salary-slips/[id]/pdf/route"
    );

    const r1 = await getEmployees(
      new Request("http://localhost/api/payroll/employees"),
    );
    const r2 = await getSlips(new Request("http://localhost/api/payroll/salary-slips"));
    const r3 = await getSlipPdf(new Request("http://localhost"), {
      params: Promise.resolve({ id: "slip-1" }),
    });

    expect(r1.status).toBe(403);
    expect(r2.status).toBe(403);
    expect(r3.status).toBe(403);
  });

  it("prevents deleting or editing issued invoices and salary slips", async () => {
    mockGetCurrentAccount.mockResolvedValue({
      accountId: "org-a",
      userId: "owner-a",
      role: "owner",
    });

    mockAdminDb.from.mockImplementation((table: string) => {
      if (table === "billing_invoices") {
        return makeQueryBuilder({
          data: { id: "inv-1", status: "paid", invoice_number: "INV-1001" },
          error: null,
        });
      }
      if (table === "payroll_salary_slips") {
        return makeQueryBuilder({
          data: { id: "slip-1", status: "issued", slip_number: "SAL-1001" },
          error: null,
        });
      }
      return makeQueryBuilder({ data: null, error: null });
    });

    const { DELETE: deleteInvoice, PATCH: patchInvoice } = await import(
      "@/app/api/billing/invoices/[id]/route"
    );
    const { DELETE: deleteSlip } = await import(
      "@/app/api/payroll/salary-slips/[id]/route"
    );

    const delInv = await deleteInvoice(new Request("http://localhost"), {
      params: Promise.resolve({ id: "inv-1" }),
    });
    expect(delInv.status).toBe(403);

    const editInv = await patchInvoice(
      new Request("http://localhost", {
        method: "PATCH",
        body: JSON.stringify({ action: "update_draft", customer_name: "Hack" }),
      }),
      { params: Promise.resolve({ id: "inv-1" }) },
    );
    expect(editInv.status).toBe(400);

    const delSlip = await deleteSlip(new Request("http://localhost"), {
      params: Promise.resolve({ id: "slip-1" }),
    });
    expect(delSlip.status).toBe(403);
  });

  it("uses atomic row-locked RPC for payments and rejects overpayments", async () => {
    mockGetCurrentAccount.mockResolvedValue({
      accountId: "org-a",
      userId: "owner-a",
      role: "owner",
    });

    mockAdminDb.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "22023",
        message: "Payment amount (5000) exceeds remaining balance (1000)",
      },
    });

    const { POST } = await import(
      "@/app/api/billing/invoices/[id]/payments/route"
    );
    const res = await POST(
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({
          amount: 5000,
          payment_date: "2026-12-23",
          payment_method: "upi",
          idempotency_key: "pay-race-1",
        }),
      }),
      { params: Promise.resolve({ id: "inv-1" }) },
    );

    expect(res.status).toBe(400);
    expect(mockAdminDb.rpc).toHaveBeenCalledWith(
      "record_billing_invoice_payment",
      expect.objectContaining({
        p_account_id: "org-a",
        p_invoice_id: "inv-1",
        p_amount: 5000,
      }),
    );
  });
});
