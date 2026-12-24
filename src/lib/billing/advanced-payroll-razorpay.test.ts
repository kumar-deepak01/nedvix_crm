import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { calculateFlexibleSalary } from "./calculations";
import { verifyRazorpayHmacSignature } from "./razorpay";
import {
  applyPayrollWhatsAppStatus,
  deliverSalarySlipViaWhatsApp,
} from "./whatsapp-salary";

const mockGetCurrentAccount = vi.fn();
const mockIsAccountActive = vi.fn();
const mockRequireToken = vi.fn();
const mockUploadMedia = vi.fn();
const mockSendMediaMessage = vi.fn();

const mockAdminDb = {
  from: vi.fn(),
  rpc: vi.fn(),
};

vi.mock("@/lib/auth/account", () => ({
  getCurrentAccount: (...args: unknown[]) => mockGetCurrentAccount(...args),
  requireModule: vi.fn(),
}));

vi.mock("@/lib/platform/lifecycle", () => ({
  isAccountActiveForBackground: (...args: unknown[]) =>
    mockIsAccountActive(...args),
}));

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => mockAdminDb,
}));

vi.mock("@/lib/whatsapp/encryption", () => ({
  encrypt: (v: string) => `enc:${v}`,
  decrypt: (v: string) => v.replace(/^enc:/, ""),
}));

vi.mock("@/lib/whatsapp/require-token", () => ({
  requireWorkspaceWhatsAppToken: (...args: unknown[]) => mockRequireToken(...args),
}));

vi.mock("@/lib/whatsapp/meta-api", () => ({
  uploadWhatsAppPdf: (...args: unknown[]) => mockUploadMedia(...args),
  sendWhatsAppPdf: (...args: unknown[]) => mockSendMediaMessage(...args),
  sendTemplateMessage: vi.fn(),
}));

function makeBuilder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {
    select: vi.fn(() => b),
    insert: vi.fn(() => b),
    update: vi.fn(() => b),
    upsert: vi.fn(() => b),
    eq: vi.fn(() => b),
    in: vi.fn(() => b),
    order: vi.fn(() => b),
    limit: vi.fn(() => b),
    maybeSingle: vi.fn(async () => result),
    single: vi.fn(async () => result),
    then: (res: (v: unknown) => unknown) => Promise.resolve(result).then(res),
  };
  return b;
}

describe("Flexible Salary Calculation Engine", () => {
  it("supports all 8 salary types and proration examples accurately", () => {
    // 1. Daily: ₹1,000/day × 26 days = ₹26,000
    const daily = calculateFlexibleSalary({
      salary_type: "daily",
      rate: 1000,
      pay_month: 12,
      pay_year: 2026,
      paid_days: 26,
    });
    expect(daily.net_pay).toBe(26000);

    // 2. Hourly: ₹500/hour × 40 hours = ₹20,000
    const hourly = calculateFlexibleSalary({
      salary_type: "hourly",
      rate: 500,
      pay_month: 12,
      pay_year: 2026,
      hours_worked: 40,
    });
    expect(hourly.net_pay).toBe(20000);

    // 3. Fixed monthly prorated: ₹30,000/month × 28/30 = ₹28,000
    const monthly = calculateFlexibleSalary({
      salary_type: "fixed_monthly",
      rate: 30000,
      pay_month: 11,
      pay_year: 2026,
      proration_policy: "fixed_30",
      paid_days: 28,
    });
    expect(monthly.net_pay).toBe(28000);

    // 4. Per session
    const session = calculateFlexibleSalary({
      salary_type: "per_session",
      rate: 750,
      pay_month: 12,
      pay_year: 2026,
      sessions_count: 16,
    });
    expect(session.net_pay).toBe(12000);

    // 5. Internship stipend with half-day and bonus
    const intern = calculateFlexibleSalary({
      salary_type: "internship_stipend",
      rate: 15000,
      pay_month: 11,
      pay_year: 2026,
      proration_policy: "fixed_30",
      paid_days: 30,
      bonus_amount: 1000,
    });
    expect(intern.net_pay).toBe(16000);

    // 6. Commission-only
    const comm = calculateFlexibleSalary({
      salary_type: "commission",
      rate: 0,
      pay_month: 12,
      pay_year: 2026,
      sales_amount: 200000,
      commission_rate: 5,
    });
    expect(comm.net_pay).toBe(10000);

    // 7. Fixed + Commission + Overtime - Advance
    const fixedPlus = calculateFlexibleSalary({
      salary_type: "fixed_plus_commission",
      rate: 20000,
      pay_month: 11,
      pay_year: 2026,
      proration_policy: "fixed_30",
      paid_days: 30,
      commission_amount: 4500,
      overtime_amount: 1500,
      advance_deduction: 2000,
    });
    expect(fixedPlus.gross_earnings).toBe(26000);
    expect(fixedPlus.total_deductions).toBe(2000);
    expect(fixedPlus.net_pay).toBe(24000);

    // 8. Custom structure
    const custom = calculateFlexibleSalary({
      salary_type: "custom",
      rate: 0,
      pay_month: 12,
      pay_year: 2026,
      extra_earnings: [{ label: "Retainer", amount: 18000 }],
      extra_deductions: [{ label: "TDS", amount: 1800 }],
    });
    expect(custom.net_pay).toBe(16200);
  });
});

describe("Isolated WhatsApp Salary Slip Delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("never sends drafts and never touches shared inbox tables", async () => {
    const fromSpy = vi.fn((table: string) => {
      if (table === "payroll_salary_slips") {
        return makeBuilder({
          data: { id: "slip-1", status: "draft", employee_id: "emp-1" },
          error: null,
        });
      }
      return makeBuilder({ data: null, error: null });
    });

    const res = await deliverSalarySlipViaWhatsApp({
      adminDb: { from: fromSpy } as never,
      accountId: "org-a",
      slipId: "slip-1",
      actorUserId: "owner-1",
    });

    expect(res.ok).toBe(false);
    expect(res.status).toBe("skipped");
    expect(fromSpy).not.toHaveBeenCalledWith("conversations");
    expect(fromSpy).not.toHaveBeenCalledWith("messages");
  });

  it("prevents duplicate delivery when already queued/sent", async () => {
    const fromSpy = vi.fn((table: string) => {
      if (table === "payroll_salary_slips") {
        return makeBuilder({
          data: { id: "slip-1", status: "issued", employee_id: "emp-1" },
          error: null,
        });
      }
      if (table === "payroll_employees") {
        return makeBuilder({
          data: {
            id: "emp-1",
            full_name: "Aarav",
            whatsapp_country_code: "+91",
            whatsapp_number: "9876543210",
            whatsapp_consent: true,
            whatsapp_verified: true,
          },
          error: null,
        });
      }
      if (table === "payroll_whatsapp_deliveries") {
        return makeBuilder({
          data: {
            id: "del-1",
            status: "sent",
            provider_message_id: "wamid.123",
          },
          error: null,
        });
      }
      return makeBuilder({ data: null, error: null });
    });

    const res = await deliverSalarySlipViaWhatsApp({
      adminDb: { from: fromSpy } as never,
      accountId: "org-a",
      slipId: "slip-1",
      actorUserId: "owner-1",
    });

    expect(res.ok).toBe(true);
    expect(res.deduplicated).toBe(true);
    expect(mockSendMediaMessage).not.toHaveBeenCalled();
  });

  it("supports salary_credit_confirmation on paid slips with dynamic language & params, and marks submitted", async () => {
    mockRequireToken.mockResolvedValue({
      phoneNumberId: "pn-1",
      accessToken: "wa-tok",
    });
    mockUploadMedia.mockResolvedValue("media-123");
    mockSendMediaMessage.mockResolvedValue({ messageId: "wamid.sub.1" });

    const fromSpy = vi.fn((table: string) => {
      if (table === "payroll_salary_slips") {
        return makeBuilder({
          data: {
            id: "slip-paid-1",
            status: "paid",
            slip_number: "SAL-1001",
            pay_month: 12,
            pay_year: 2026,
            issue_date: "2026-12-24",
            working_days: 30,
            paid_days: 30,
            lwp_days: 0,
            gross_earnings: 25000,
            total_deductions: 0,
            net_pay: 25000,
            payment_method: "bank_transfer",
            employee_id: "emp-1",
            employee_snapshot: { full_name: "Aarav Sharma", employee_code: "MJM101" },
            branding_snapshot: { business_name: "My JEE Mentor" },
            items: [],
          },
          error: null,
        });
      }
      if (table === "payroll_employees") {
        return makeBuilder({
          data: {
            id: "emp-1",
            full_name: "Aarav Sharma",
            whatsapp_country_code: "+91",
            whatsapp_number: "9876543210",
            whatsapp_consent: true,
            whatsapp_verified: true,
          },
          error: null,
        });
      }
      if (table === "payroll_whatsapp_deliveries") {
        const b = makeBuilder({ data: null, error: null });
        b.insert = vi.fn(() => makeBuilder({ data: { id: "del-new" }, error: null }));
        return b;
      }
      if (table === "accounts") {
        return makeBuilder({
          data: { id: "org-a", name: "My JEE Mentor", default_currency: "INR" },
          error: null,
        });
      }
      if (table === "billing_settings") {
        return makeBuilder({
          data: { salary_slip_template_name: "salary_credit_confirmation" },
          error: null,
        });
      }
      if (table === "message_templates") {
        return makeBuilder({
          data: {
            name: "salary_credit_confirmation",
            language: "en",
            body_text: "Hi {{1}}, salary for {{2}} from {{3}} is credited.",
          },
          error: null,
        });
      }
      return makeBuilder({ data: null, error: null });
    });

    const res = await deliverSalarySlipViaWhatsApp({
      adminDb: { from: fromSpy } as never,
      accountId: "org-a",
      slipId: "slip-paid-1",
      actorUserId: "owner-1",
    });

    expect(res.ok).toBe(true);
    expect(res.status).toBe("submitted");
    expect(res.providerMessageId).toBe("wamid.sub.1");
    expect(mockSendMediaMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        template: {
          name: "salary_credit_confirmation",
          language: "en",
          bodyParams: ["Aarav Sharma", "December 2026", "My JEE Mentor"],
        },
      }),
    );
  });

  it("advances Meta delivery status monotonically and prevents regression", async () => {
    const updateCalls: Array<{ table: string; patch: Record<string, unknown> }> = [];
    const makeTrackBuilder = (table: string, initialData: unknown) => {
      const b = makeBuilder({ data: initialData, error: null });
      b.update = vi.fn((patch: Record<string, unknown>) => {
        updateCalls.push({ table, patch });
        return makeBuilder({ data: initialData, error: null });
      });
      return b;
    };

    // 1. submitted -> delivered advances cleanly
    const db1 = {
      from: vi.fn((table: string) => {
        if (table === "payroll_whatsapp_deliveries") {
          return makeTrackBuilder(table, {
            id: "del-1",
            account_id: "org-a",
            slip_id: "slip-1",
            status: "submitted",
          });
        }
        return makeTrackBuilder(table, null);
      }),
    };
    const advanced = await applyPayrollWhatsAppStatus(db1 as never, {
      wamid: "wamid.1",
      status: "delivered",
      occurredAt: "2026-12-24T09:00:00Z",
    });
    expect(advanced).toBe(true);
    expect(updateCalls[0]?.patch.status).toBe("delivered");
    expect(updateCalls[0]?.patch.delivered_at).toBe("2026-12-24T09:00:00Z");

    // 2. delivered -> sent (regression) is ignored
    updateCalls.length = 0;
    const db2 = {
      from: vi.fn((table: string) => {
        if (table === "payroll_whatsapp_deliveries") {
          return makeTrackBuilder(table, {
            id: "del-1",
            account_id: "org-a",
            slip_id: "slip-1",
            status: "delivered",
          });
        }
        return makeTrackBuilder(table, null);
      }),
    };
    const regressed = await applyPayrollWhatsAppStatus(db2 as never, {
      wamid: "wamid.1",
      status: "sent",
      occurredAt: "2026-12-24T09:01:00Z",
    });
    expect(regressed).toBe(false);
    expect(updateCalls.length).toBe(0);
  });
});

describe("Razorpay Webhooks & RazorpayX Payout Safety", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsAccountActive.mockResolvedValue(true);
  });

  it("verifies HMAC-SHA256 signature and rejects invalid webhook signatures", async () => {
    expect(
      verifyRazorpayHmacSignature({
        rawBody: '{"event":"payment.captured"}',
        signatureHeader: "bad-sig",
        webhookSecret: "sec_123",
      }),
    ).toBe(false);

    const payload = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_123",
            amount: 500000,
            notes: { account_id: "org-a", invoice_id: "inv-1" },
          },
        },
      },
    });
    const validSig = crypto
      .createHmac("sha256", "sec_123")
      .update(payload)
      .digest("hex");

    mockAdminDb.from.mockImplementation((table: string) => {
      if (table === "billing_razorpay_configs") {
        return makeBuilder({
          data: {
            is_active: true,
            key_id: "rzp_test_1",
            encrypted_key_secret: "enc:ksec",
            encrypted_webhook_secret: "enc:sec_123",
          },
          error: null,
        });
      }
      return makeBuilder({ data: null, error: null });
    });
    mockAdminDb.rpc.mockResolvedValue({ data: { deduplicated: false }, error: null });

    const { POST } = await import("@/app/api/billing/razorpay/webhook/route");
    const badRes = await POST(
      new Request("http://localhost/api/billing/razorpay/webhook", {
        method: "POST",
        headers: { "x-razorpay-signature": "wrong" },
        body: payload,
      }),
    );
    expect(badRes.status).toBe(401);

    const okRes = await POST(
      new Request("http://localhost/api/billing/razorpay/webhook", {
        method: "POST",
        headers: { "x-razorpay-signature": validSig },
        body: payload,
      }),
    );
    expect(okRes.status).toBe(200);
    expect(mockAdminDb.rpc).toHaveBeenCalledWith(
      "record_billing_invoice_payment",
      expect.objectContaining({
        p_account_id: "org-a",
        p_invoice_id: "inv-1",
        p_amount: 5000,
        p_idempotency_key: "rzp:pay_123",
      }),
    );
  });

  it("requires explicit confirmation and never marks slip paid when RazorpayX payout fails", async () => {
    mockGetCurrentAccount.mockResolvedValue({
      accountId: "org-a",
      userId: "owner-a",
      role: "owner",
    });

    const { POST } = await import(
      "@/app/api/payroll/salary-slips/[id]/payout/route"
    );

    // Unconfirmed request rejected
    const unconfirmed = await POST(
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({ payout_mode: "IMPS" }),
      }),
      { params: Promise.resolve({ id: "slip-1" }) },
    );
    expect(unconfirmed.status).toBe(400);

    // Confirmed request with failed RazorpayX API does NOT mark slip paid
    mockAdminDb.from.mockImplementation((table: string) => {
      if (table === "billing_razorpay_configs") {
        return makeBuilder({
          data: {
            razorpayx_enabled: true,
            razorpayx_account_number: "232323",
            razorpayx_key_id: "rzp_x_1",
            encrypted_razorpayx_key_secret: "enc:xsec",
          },
          error: null,
        });
      }
      if (table === "payroll_salary_slips") {
        return makeBuilder({
          data: { id: "slip-1", employee_id: "emp-1", net_pay: 25000, status: "issued" },
          error: null,
        });
      }
      if (table === "payroll_employees") {
        return makeBuilder({
          data: {
            id: "emp-1",
            full_name: "Aarav",
            bank_details: { account_number: "1234567890", ifsc_code: "HDFC0001234" },
          },
          error: null,
        });
      }
      return makeBuilder({ data: null, error: null });
    });
    mockAdminDb.rpc.mockResolvedValue({
      data: { payout: { id: "po-1", status: "processing" }, deduplicated: false },
      error: null,
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { description: "Insufficient funds" } }), {
        status: 400,
      }),
    ) as typeof fetch;

    try {
      const failRes = await POST(
        new Request("http://localhost", {
          method: "POST",
          body: JSON.stringify({ confirmed: true, payout_mode: "IMPS" }),
        }),
        { params: Promise.resolve({ id: "slip-1" }) },
      );
      expect(failRes.status).toBe(502);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
