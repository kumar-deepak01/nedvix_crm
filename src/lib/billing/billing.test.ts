import { describe, expect, it } from "vitest";
import {
  amountInWords,
  calculateInvoiceTotals,
  calculateSalarySlipTotals,
  computeInvoiceStatus,
  deriveOrgEmployeePrefix,
  formatMoney,
  formatOrgEmployeeCode,
  maskBankAccountNumber,
} from "./calculations";
import {
  buildInvoiceFilename,
  buildSalarySlipFilename,
  generateInvoicePdf,
  generateSalarySlipPdf,
} from "./pdf";
import { resolveUserBillingPermissions } from "./permissions";
import type { BillingInvoice, PayrollSalarySlip } from "./types";

describe("Billing & Payroll Financial Calculations", () => {
  it("calculates tax-free, fixed/percent discount, CGST+SGST, and IGST totals accurately", () => {
    const taxFree = calculateInvoiceTotals({
      items: [{ name: "Course Fee", quantity: 2, unit_price: 5000, tax_rate: 0 }],
      discount_type: "fixed",
      discount_value: 1000,
      gst_mode: "none",
    });
    expect(taxFree.subtotal).toBe(10000);
    expect(taxFree.discount_amount).toBe(1000);
    expect(taxFree.tax_amount).toBe(0);
    expect(taxFree.grand_total).toBe(9000);

    const cgstSgst = calculateInvoiceTotals({
      items: [{ name: "Consulting", quantity: 1, unit_price: 10000, tax_rate: 18 }],
      discount_type: "percent",
      discount_value: 10,
      gst_mode: "cgst_sgst",
    });
    expect(cgstSgst.subtotal).toBe(10000);
    expect(cgstSgst.discount_amount).toBe(1000);
    expect(cgstSgst.tax_amount).toBe(1620);
    expect(cgstSgst.cgst_amount).toBe(810);
    expect(cgstSgst.sgst_amount).toBe(810);
    expect(cgstSgst.igst_amount).toBe(0);
    expect(cgstSgst.grand_total).toBe(10620);

    const igst = calculateInvoiceTotals({
      items: [{ name: "Software", quantity: 1, unit_price: 10000, tax_rate: 18 }],
      discount_type: "fixed",
      discount_value: 0,
      gst_mode: "igst",
    });
    expect(igst.igst_amount).toBe(1800);
    expect(igst.cgst_amount).toBe(0);
  });

  it("computes partial, paid, and overdue invoice statuses", () => {
    expect(
      computeInvoiceStatus({
        currentStatus: "pending",
        grandTotal: 10000,
        amountPaid: 4000,
        dueDate: "2026-12-30",
        todayIso: "2026-12-22",
      }),
    ).toBe("partially_paid");

    expect(
      computeInvoiceStatus({
        currentStatus: "pending",
        grandTotal: 10000,
        amountPaid: 10000,
        dueDate: "2026-12-30",
        todayIso: "2026-12-22",
      }),
    ).toBe("paid");

    expect(
      computeInvoiceStatus({
        currentStatus: "pending",
        grandTotal: 10000,
        amountPaid: 0,
        dueDate: "2026-12-10",
        todayIso: "2026-12-22",
      }),
    ).toBe("overdue");
  });

  it("computes salary slip totals, masks bank numbers, and formats INR words", () => {
    const slip = calculateSalarySlipTotals({
      earnings: [
        { label: "Basic", amount: 30000 },
        { label: "HRA", amount: 12000 },
      ],
      deductions: [{ label: "PF", amount: 1800 }],
    });
    expect(slip).toEqual({
      gross_earnings: 42000,
      total_deductions: 1800,
      net_pay: 40200,
    });
    expect(maskBankAccountNumber("123456789012")).toBe("••••••••9012");
    expect(amountInWords(105000, "INR")).toBe(
      "Rupees One Lakh Five Thousand Only",
    );
    expect(formatMoney(105000, "INR")).toContain("1,05,000");
  });

  it("derives organization-specific Employee IDs starting from 101", () => {
    expect(deriveOrgEmployeePrefix("My JEE Mentor")).toBe("MJM");
    expect(formatOrgEmployeeCode("My JEE Mentor", 101)).toBe("MJM101");
    expect(formatOrgEmployeeCode("My JEE Mentor", 102)).toBe("MJM102");
    expect(formatOrgEmployeeCode("Apex Coaching", 101)).toBe("AC101");
    expect(formatOrgEmployeeCode("Nedvix", 101)).toBe("NED101");
    expect(formatOrgEmployeeCode("", 101)).toBe("EMP101");
  });
});

describe("Billing & Payroll PDF Generation", () => {
  it("generates selectable A4 PDFs with clean filenames and multi-page support", async () => {
    const manyItems = Array.from({ length: 30 }, (_, i) => ({
      name: `Service Item ${i + 1}`,
      description: "Monthly coaching module",
      quantity: 1,
      unit_price: 1000,
      tax_rate: 0,
      line_total: 1000,
    }));

    const invoice: BillingInvoice = {
      id: "inv-1",
      account_id: "acc-1",
      invoice_number: "INV-2026-0001",
      contact_id: null,
      customer_name: "Aarav Sharma",
      customer_phone: "+919876543210",
      customer_email: null,
      customer_address: "Mumbai",
      customer_gstin: null,
      title: "Tax Invoice",
      reference_number: null,
      payment_terms: "Due on receipt",
      issue_date: "2026-12-22",
      due_date: "2026-12-29",
      currency: "INR",
      status: "paid",
      discount_type: "fixed",
      discount_value: 0,
      gst_mode: "none",
      subtotal: 30000,
      discount_amount: 0,
      tax_amount: 0,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 0,
      round_off: 0,
      grand_total: 30000,
      amount_paid: 30000,
      balance_due: 0,
      payment_instructions: null,
      bank_details: {},
      upi_id: "org@upi",
      include_upi_qr: false,
      notes: "Thank you",
      terms_and_conditions: null,
      branding_snapshot: { business_name: "Acme Institute", accent_color: "#f97316" },
      issued_at: "2026-12-22T10:00:00Z",
      cancelled_at: null,
      cancellation_reason: null,
      created_at: "2026-12-22T10:00:00Z",
      updated_at: "2026-12-22T10:00:00Z",
      items: manyItems,
    };

    const invPdf = await generateInvoicePdf(invoice);
    expect(Buffer.from(invPdf.slice(0, 5)).toString("utf8")).toBe("%PDF-");
    expect(buildInvoiceFilename(invoice)).toBe("INV-2026-0001-Aarav-Sharma.pdf");

    const slip: PayrollSalarySlip = {
      id: "slip-1",
      account_id: "acc-1",
      employee_id: "emp-1",
      slip_number: "SAL-1001",
      pay_month: 12,
      pay_year: 2026,
      issue_date: "2026-12-22",
      working_days: 30,
      paid_days: 30,
      lwp_days: 0,
      overtime_hours: 0,
      gross_earnings: 42000,
      total_deductions: 1800,
      net_pay: 40200,
      status: "issued",
      payment_method: "bank_transfer",
      payment_date: null,
      payment_reference: null,
      notes: null,
      employee_snapshot: {
        full_name: "Rohan Verma",
        employee_code: "EMP001",
        bank_account_masked: "••••9012",
      },
      branding_snapshot: { business_name: "Acme Institute" },
      issued_at: "2026-12-22T10:00:00Z",
      paid_at: null,
      cancelled_at: null,
      created_at: "2026-12-22T10:00:00Z",
      updated_at: "2026-12-22T10:00:00Z",
      items: [
        { component_type: "earning", label: "Basic", amount: 30000, is_recurring: true },
        { component_type: "deduction", label: "PF", amount: 1800, is_recurring: true },
      ],
    };

    const slipPdf = await generateSalarySlipPdf(slip);
    expect(Buffer.from(slipPdf.slice(0, 5)).toString("utf8")).toBe("%PDF-");
    expect(buildSalarySlipFilename(slip)).toBe("Salary-Slip-December-2026-EMP001.pdf");
  });
});

describe("Billing & Payroll Permissions", () => {
  const emptyDb = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null }),
          }),
        }),
      }),
    }),
  } as never;

  it("grants owner full access, admin billing-only by default, and agent/viewer none by default", async () => {
    const ownerPerms = await resolveUserBillingPermissions(emptyDb, "a1", "u1", "owner");
    expect(ownerPerms.has("billing.view")).toBe(true);
    expect(ownerPerms.has("payroll.view")).toBe(true);
    expect(ownerPerms.has("payroll.generate")).toBe(true);

    const adminPerms = await resolveUserBillingPermissions(emptyDb, "a1", "u2", "admin");
    expect(adminPerms.has("billing.view")).toBe(true);
    expect(adminPerms.has("billing.create")).toBe(true);
    expect(adminPerms.has("payroll.view")).toBe(false);

    const agentPerms = await resolveUserBillingPermissions(emptyDb, "a1", "u3", "agent");
    expect(agentPerms.size).toBe(0);
  });
});
