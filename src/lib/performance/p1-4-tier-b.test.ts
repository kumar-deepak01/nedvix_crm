import { describe, expect, it, vi } from "vitest";
import {
  generateInvoicePdf,
  generateSalarySlipPdf,
  type PdfImageBytesCache,
} from "@/lib/billing/pdf";
import type { BillingInvoice, PayrollSalarySlip } from "@/lib/billing/types";

function makeSampleSlip(fullName: string): PayrollSalarySlip {
  return {
    id: "slip-1",
    account_id: "acc-1",
    employee_id: "emp-1",
    slip_number: "SAL-1001",
    pay_month: 12,
    pay_year: 2026,
    issue_date: "2026-12-25",
    working_days: 30,
    paid_days: 30,
    lwp_days: 0,
    overtime_hours: 0,
    gross_earnings: 27000,
    total_deductions: 0,
    net_pay: 27000,
    status: "issued",
    payment_method: "bank_transfer",
    payment_date: null,
    payment_reference: null,
    notes: null,
    employee_snapshot: {
      employee_code: "MJM101",
      full_name: fullName,
      designation: "Counsellor",
      department: "Admissions",
    },
    branding_snapshot: {
      business_name: "My JEE Mentor",
      address: "Kharghar, Navi Mumbai, Maharashtra 410210",
      accent_color: "#f97316",
      template_style: "modern",
    },
    items: [
      {
        id: "item-1",
        component_type: "earning",
        label: "Basic Salary",
        amount: 27000,
        is_recurring: true,
      },
    ],
    issued_at: "2026-12-25T00:00:00Z",
    paid_at: null,
    cancelled_at: null,
    created_at: "2026-12-25T00:00:00Z",
    updated_at: "2026-12-25T00:00:00Z",
  };
}

function makeSampleInvoice(customerName: string): BillingInvoice {
  return {
    id: "inv-1",
    account_id: "acc-1",
    invoice_number: "INV-1001",
    contact_id: null,
    customer_name: customerName,
    customer_phone: "+919876543210",
    customer_email: null,
    customer_address: null,
    customer_gstin: null,
    title: "Tax Invoice",
    reference_number: null,
    payment_terms: "Due on receipt",
    issue_date: "2026-12-25",
    due_date: "2026-12-30",
    currency: "INR",
    status: "pending",
    discount_type: "fixed",
    discount_value: 0,
    gst_mode: "none",
    subtotal: 10000,
    discount_amount: 0,
    tax_amount: 0,
    cgst_amount: 0,
    sgst_amount: 0,
    igst_amount: 0,
    round_off: 0,
    grand_total: 10000,
    amount_paid: 0,
    balance_due: 10000,
    payment_instructions: null,
    bank_details: {},
    upi_id: null,
    include_upi_qr: false,
    notes: null,
    terms_and_conditions: null,
    branding_snapshot: {
      business_name: "My JEE Mentor",
      accent_color: "#f97316",
      template_style: "modern",
    },
    items: [
      {
        id: "inv-item-1",
        item_id: null,
        name: "JEE Course Fee",
        description: null,
        hsn_sac: null,
        quantity: 1,
        unit_price: 10000,
        discount_amount: 0,
        tax_rate: 0,
        line_total: 10000,
      },
    ],
    issued_at: "2026-12-25T00:00:00Z",
    cancelled_at: null,
    cancellation_reason: null,
    created_at: "2026-12-25T00:00:00Z",
    updated_at: "2026-12-25T00:00:00Z",
  };
}

describe("P1.4 Tier B — Conditional Devanagari Embedding & Request-Scoped Image Reuse", () => {
  it("generates valid smaller PDFs for Latin+₹ inputs by skipping Devanagari font embedding", async () => {
    const latinSlip = makeSampleSlip("Deepak Kumar");
    const hindiSlip = makeSampleSlip("दीपक कुमार");
    const mixedSlip = makeSampleSlip("Deepak कुमार");

    // Warm up bundled font buffers
    await generateSalarySlipPdf(latinSlip);

    const tLatin0 = performance.now();
    const latinBytes = await generateSalarySlipPdf(latinSlip);
    const latinMs = performance.now() - tLatin0;

    const tHindi0 = performance.now();
    const hindiBytes = await generateSalarySlipPdf(hindiSlip);
    const hindiMs = performance.now() - tHindi0;

    const tMixed0 = performance.now();
    const mixedBytes = await generateSalarySlipPdf(mixedSlip);
    const mixedMs = performance.now() - tMixed0;

    expect(Buffer.from(latinBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(Buffer.from(hindiBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(Buffer.from(mixedBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(latinBytes.byteLength).toBeLessThan(hindiBytes.byteLength);

    const tInvLatin0 = performance.now();
    const latinInv = await generateInvoicePdf(makeSampleInvoice("Aarav Sharma"));
    const invLatinMs = performance.now() - tInvLatin0;

    const tInvHindi0 = performance.now();
    const hindiInv = await generateInvoicePdf(makeSampleInvoice("आरव शर्मा"));
    const invHindiMs = performance.now() - tInvHindi0;

    expect(Buffer.from(latinInv.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(Buffer.from(hindiInv.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(latinInv.byteLength).toBeLessThan(hindiInv.byteLength);

    console.info(
      `[PDF Benchmark] Slip Latin+₹: ${latinMs.toFixed(1)}ms (${latinBytes.byteLength}B) | Slip Hindi+₹: ${hindiMs.toFixed(1)}ms (${hindiBytes.byteLength}B) | Slip Mixed+₹: ${mixedMs.toFixed(1)}ms (${mixedBytes.byteLength}B) | Inv Latin+₹: ${invLatinMs.toFixed(1)}ms (${latinInv.byteLength}B) | Inv Hindi+₹: ${invHindiMs.toFixed(1)}ms (${hindiInv.byteLength}B)`,
    );
  });

  it("reuses raw image bytes within a request-scoped PdfImageBytesCache without cross-document mutable state", async () => {
    // 1x1 transparent PNG
    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    );
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      headers: new Headers({ "content-type": "image/png" }),
      arrayBuffer: async () =>
        png1x1.buffer.slice(png1x1.byteOffset, png1x1.byteOffset + png1x1.byteLength),
    }));
    vi.stubGlobal("fetch", fetchSpy);

    try {
      const imageBytesCache: PdfImageBytesCache = new Map();
      const slip = makeSampleSlip("Deepak Kumar");
      slip.branding_snapshot.logo_url = "https://cdn.example.com/logo.png";

      const [p1, p2, p3] = await Promise.all([
        generateSalarySlipPdf(slip, undefined, { imageBytesCache }),
        generateSalarySlipPdf(slip, undefined, { imageBytesCache }),
        generateSalarySlipPdf(slip, undefined, { imageBytesCache }),
      ]);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(Buffer.from(p1.slice(0, 5)).toString("ascii")).toBe("%PDF-");
      expect(Buffer.from(p2.slice(0, 5)).toString("ascii")).toBe("%PDF-");
      expect(Buffer.from(p3.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
