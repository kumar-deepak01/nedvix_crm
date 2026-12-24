import type {
  BillingInvoiceItemInput,
  GstMode,
  InvoiceStatus,
  MonthlyProrationPolicy,
  SalaryComponentItem,
  SalaryType,
} from "./types";

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export interface ComputedInvoiceTotals {
  items: Array<BillingInvoiceItemInput & { line_total: number }>;
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  round_off: number;
  grand_total: number;
}

/**
 * Server-authoritative invoice financial calculation.
 * Supports tax-free invoices, item-level tax rates, optional fixed/percent
 * invoice discount, and optional CGST+SGST / IGST breakdown.
 */
export function calculateInvoiceTotals(params: {
  items: BillingInvoiceItemInput[];
  discount_type: "fixed" | "percent";
  discount_value: number;
  gst_mode: GstMode;
  apply_round_off?: boolean;
}): ComputedInvoiceTotals {
  let subtotal = 0;
  const computedItems: Array<BillingInvoiceItemInput & { line_total: number; line_tax_rate: number }> = [];

  for (const item of params.items) {
    const qty = Math.max(0.001, Number(item.quantity) || 0);
    const unitPrice = Math.max(0, Number(item.unit_price) || 0);
    const lineDiscount = Math.max(0, Number(item.discount_amount) || 0);
    const taxRate = Math.max(0, Math.min(100, Number(item.tax_rate) || 0));

    const grossLine = roundMoney(qty * unitPrice);
    const netLine = Math.max(0, roundMoney(grossLine - lineDiscount));
    subtotal = roundMoney(subtotal + netLine);

    computedItems.push({
      ...item,
      quantity: qty,
      unit_price: roundMoney(unitPrice),
      discount_amount: roundMoney(lineDiscount),
      tax_rate: roundMoney(taxRate),
      line_total: netLine,
      line_tax_rate: taxRate,
    });
  }

  let discountAmount = 0;
  if (params.discount_type === "percent") {
    const pct = Math.max(0, Math.min(100, Number(params.discount_value) || 0));
    discountAmount = roundMoney((subtotal * pct) / 100);
  } else {
    discountAmount = Math.min(
      subtotal,
      Math.max(0, roundMoney(Number(params.discount_value) || 0)),
    );
  }

  const discountRatio = subtotal > 0 ? (subtotal - discountAmount) / subtotal : 1;
  let taxAmount = 0;
  for (const item of computedItems) {
    const taxableLine = roundMoney(item.line_total * discountRatio);
    taxAmount = roundMoney(taxAmount + (taxableLine * item.line_tax_rate) / 100);
  }

  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;
  if (params.gst_mode === "cgst_sgst" && taxAmount > 0) {
    cgstAmount = roundMoney(taxAmount / 2);
    sgstAmount = roundMoney(taxAmount - cgstAmount);
  } else if (params.gst_mode === "igst" && taxAmount > 0) {
    igstAmount = taxAmount;
  }

  const preRoundTotal = roundMoney(subtotal - discountAmount + taxAmount);
  const roundOff = params.apply_round_off
    ? roundMoney(Math.round(preRoundTotal) - preRoundTotal)
    : 0;
  const grandTotal = roundMoney(preRoundTotal + roundOff);

  return {
    items: computedItems.map(({ line_tax_rate: _ltr, ...rest }) => rest),
    subtotal,
    discount_amount: discountAmount,
    tax_amount: taxAmount,
    cgst_amount: cgstAmount,
    sgst_amount: sgstAmount,
    igst_amount: igstAmount,
    round_off: roundOff,
    grand_total: grandTotal,
  };
}

export function computeInvoiceStatus(params: {
  currentStatus: InvoiceStatus;
  grandTotal: number;
  amountPaid: number;
  dueDate: string;
  todayIso?: string;
}): InvoiceStatus {
  if (params.currentStatus === "draft" || params.currentStatus === "cancelled") {
    return params.currentStatus;
  }
  const balance = roundMoney(Math.max(0, params.grandTotal - params.amountPaid));
  if (balance <= 0 && params.grandTotal > 0) {
    return "paid";
  }
  if (params.amountPaid > 0 && balance > 0) {
    return "partially_paid";
  }
  const today = (params.todayIso ?? new Date().toISOString()).slice(0, 10);
  if (params.dueDate && params.dueDate < today) {
    return "overdue";
  }
  return "pending";
}

export function calculateSalarySlipTotals(params: {
  earnings: SalaryComponentItem[];
  deductions: SalaryComponentItem[];
}): {
  gross_earnings: number;
  total_deductions: number;
  net_pay: number;
} {
  const gross = roundMoney(
    params.earnings.reduce(
      (sum, item) => sum + Math.max(0, Number(item.amount) || 0),
      0,
    ),
  );
  const deductions = roundMoney(
    params.deductions.reduce(
      (sum, item) => sum + Math.max(0, Number(item.amount) || 0),
      0,
    ),
  );
  const net = roundMoney(Math.max(0, gross - deductions));
  return {
    gross_earnings: gross,
    total_deductions: deductions,
    net_pay: net,
  };
}

export function formatMoney(amount: number, currency = "INR"): string {
  const code = (currency || "INR").trim().toUpperCase();
  const locale = code === "INR" ? "en-IN" : "en-US";
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(roundMoney(amount));
  } catch {
    return `${code} ${roundMoney(amount).toLocaleString(locale)}`;
  }
}

export function maskBankAccountNumber(accountNumber?: string | null): string | null {
  const clean = (accountNumber ?? "").trim();
  if (!clean) return null;
  if (clean.length <= 4) return "••••";
  return `${"•".repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = [
  "",
  "",
  "Twenty",
  "Thirty",
  "Forty",
  "Fifty",
  "Sixty",
  "Seventy",
  "Eighty",
  "Ninety",
];

function twoDigitsToWords(n: number): string {
  if (n < 20) return ONES[n] ?? "";
  return `${TENS[Math.floor(n / 10)] ?? ""}${n % 10 ? ` ${ONES[n % 10]}` : ""}`.trim();
}

function threeDigitsToWords(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", rem ? twoDigitsToWords(rem) : ""]
    .filter(Boolean)
    .join(" ");
}

function integerToIndianWords(num: number): string {
  if (num === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(num / 10_000_000);
  const lakh = Math.floor((num % 10_000_000) / 100_000);
  const thousand = Math.floor((num % 100_000) / 1_000);
  const rem = num % 1_000;

  if (crore) parts.push(`${integerToIndianWords(crore)} Crore`);
  if (lakh) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (rem) parts.push(threeDigitsToWords(rem));
  return parts.join(" ");
}

export function amountInWords(amount: number, currency = "INR"): string {
  const rounded = roundMoney(Math.max(0, amount));
  const whole = Math.floor(rounded);
  const fraction = Math.round((rounded - whole) * 100);
  const code = (currency || "INR").trim().toUpperCase();

  const unitLabel =
    code === "INR"
      ? "Rupees"
      : code === "USD"
        ? "Dollars"
        : code === "EUR"
          ? "Euros"
          : code === "GBP"
            ? "Pounds"
            : code;
  const subLabel = code === "INR" ? "Paise" : "Cents";

  const mainWords = integerToIndianWords(whole);
  if (fraction > 0) {
    return `${unitLabel} ${mainWords} and ${twoDigitsToWords(fraction)} ${subLabel} Only`;
  }
  return `${unitLabel} ${mainWords} Only`;
}

export interface FlexibleSalaryInput {
  salary_type: SalaryType;
  rate: number;
  pay_month: number;
  pay_year: number;
  proration_policy?: MonthlyProrationPolicy;
  working_days?: number;
  paid_days?: number;
  half_days?: number;
  paid_leave_days?: number;
  unpaid_leave_days?: number;
  hours_worked?: number;
  sessions_count?: number;
  overtime_amount?: number;
  bonus_amount?: number;
  incentive_amount?: number;
  commission_amount?: number;
  sales_amount?: number;
  commission_rate?: number;
  advance_deduction?: number;
  extra_earnings?: SalaryComponentItem[];
  extra_deductions?: SalaryComponentItem[];
}

export interface FlexibleSalaryResult {
  base_label: string;
  base_amount: number;
  effective_paid_days: number;
  proration_denominator: number;
  earnings: SalaryComponentItem[];
  deductions: SalaryComponentItem[];
  gross_earnings: number;
  total_deductions: number;
  net_pay: number;
}

export function daysInMonth(month: number, year: number): number {
  const m = Math.max(1, Math.min(12, Math.floor(month || 1)));
  const y = Math.max(2000, Math.min(2100, Math.floor(year || 2026)));
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function calculateFlexibleSalary(
  input: FlexibleSalaryInput,
): FlexibleSalaryResult {
  const rate = Math.max(0, Number(input.rate) || 0);
  const policy: MonthlyProrationPolicy =
    input.proration_policy ?? "calendar_days";
  const calDays = daysInMonth(input.pay_month, input.pay_year);
  const workingDays = Math.max(1, Number(input.working_days ?? calDays) || calDays);
  const denominator =
    policy === "fixed_30"
      ? 30
      : policy === "working_days"
        ? workingDays
        : calDays;

  const paidDays = Math.max(0, Number(input.paid_days ?? denominator) || 0);
  const halfDays = Math.max(0, Number(input.half_days ?? 0) || 0);
  const paidLeave = Math.max(0, Number(input.paid_leave_days ?? 0) || 0);
  const unpaidLeave = Math.max(0, Number(input.unpaid_leave_days ?? 0) || 0);

  const effectivePaidDays = Math.max(
    0,
    paidDays + paidLeave + halfDays * 0.5 - unpaidLeave,
  );

  let baseLabel = "Basic Salary";
  let baseAmount = 0;

  switch (input.salary_type) {
    case "fixed_monthly": {
      baseLabel = "Basic Monthly Salary";
      const ratio = Math.min(1, effectivePaidDays / denominator);
      baseAmount = roundMoney(rate * ratio);
      break;
    }
    case "daily": {
      baseLabel = `Daily Wages (${effectivePaidDays} days × ${rate})`;
      baseAmount = roundMoney(rate * effectivePaidDays);
      break;
    }
    case "hourly": {
      const hrs = Math.max(0, Number(input.hours_worked ?? 0) || 0);
      baseLabel = `Hourly Pay (${hrs} hrs × ${rate})`;
      baseAmount = roundMoney(rate * hrs);
      break;
    }
    case "per_session": {
      const sessions = Math.max(0, Math.floor(Number(input.sessions_count ?? 0) || 0));
      baseLabel = `Session Pay (${sessions} sessions × ${rate})`;
      baseAmount = roundMoney(rate * sessions);
      break;
    }
    case "internship_stipend": {
      baseLabel = "Internship Stipend";
      const ratio = Math.min(1, effectivePaidDays / denominator);
      baseAmount = roundMoney(rate * ratio);
      break;
    }
    case "commission": {
      baseLabel = "Commission";
      const explicitComm = Math.max(0, Number(input.commission_amount ?? 0) || 0);
      const computedComm =
        explicitComm > 0
          ? explicitComm
          : roundMoney(
              (Math.max(0, Number(input.sales_amount ?? 0) || 0) *
                Math.max(0, Number(input.commission_rate ?? 0) || 0)) /
                100,
            );
      baseAmount = roundMoney(computedComm);
      break;
    }
    case "fixed_plus_commission": {
      baseLabel = "Base Salary";
      const ratio = Math.min(1, effectivePaidDays / denominator);
      baseAmount = roundMoney(rate * ratio);
      break;
    }
    case "custom": {
      baseLabel = "Base Pay";
      baseAmount = roundMoney(rate);
      break;
    }
  }

  const earnings: SalaryComponentItem[] = [];
  if (baseAmount > 0 || input.salary_type !== "custom") {
    earnings.push({ label: baseLabel, amount: baseAmount, is_recurring: true });
  }

  if (input.salary_type === "fixed_plus_commission") {
    const explicitComm = Math.max(0, Number(input.commission_amount ?? 0) || 0);
    const comm =
      explicitComm > 0
        ? explicitComm
        : roundMoney(
            (Math.max(0, Number(input.sales_amount ?? 0) || 0) *
              Math.max(0, Number(input.commission_rate ?? 0) || 0)) /
              100,
          );
    if (comm > 0) {
      earnings.push({ label: "Commission", amount: comm, is_recurring: false });
    }
  }

  const overtime = roundMoney(Math.max(0, Number(input.overtime_amount ?? 0) || 0));
  if (overtime > 0) {
    earnings.push({ label: "Overtime", amount: overtime, is_recurring: false });
  }
  const bonus = roundMoney(Math.max(0, Number(input.bonus_amount ?? 0) || 0));
  if (bonus > 0) {
    earnings.push({ label: "Bonus", amount: bonus, is_recurring: false });
  }
  const incentive = roundMoney(Math.max(0, Number(input.incentive_amount ?? 0) || 0));
  if (incentive > 0) {
    earnings.push({ label: "Incentive", amount: incentive, is_recurring: false });
  }

  for (const extra of input.extra_earnings ?? []) {
    if (extra.label.trim() && Number(extra.amount) >= 0) {
      earnings.push({
        label: extra.label.trim(),
        amount: roundMoney(Number(extra.amount) || 0),
        is_recurring: extra.is_recurring ?? true,
      });
    }
  }

  const deductions: SalaryComponentItem[] = [];
  const advance = roundMoney(Math.max(0, Number(input.advance_deduction ?? 0) || 0));
  if (advance > 0) {
    deductions.push({
      label: "Advance Recovery",
      amount: advance,
      is_recurring: false,
    });
  }
  for (const extra of input.extra_deductions ?? []) {
    if (extra.label.trim() && Number(extra.amount) >= 0) {
      deductions.push({
        label: extra.label.trim(),
        amount: roundMoney(Number(extra.amount) || 0),
        is_recurring: extra.is_recurring ?? true,
      });
    }
  }

  const totals = calculateSalarySlipTotals({ earnings, deductions });

  return {
    base_label: baseLabel,
    base_amount: baseAmount,
    effective_paid_days: effectivePaidDays,
    proration_denominator: denominator,
    earnings,
    deductions,
    ...totals,
  };
}

/**
 * Derives a short uppercase organization prefix from the workspace name
 * for auto-generated Employee IDs (e.g. "My JEE Mentor" -> "MJM").
 */
export function deriveOrgEmployeePrefix(accountName?: string | null): string {
  const words = (accountName || "")
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) return "EMP";
  if (words.length === 1) {
    const clean = words[0].toUpperCase();
    return clean.slice(0, Math.min(3, clean.length)) || "EMP";
  }
  const initials = words
    .slice(0, 4)
    .map((w) => w[0]?.toUpperCase() || "")
    .join("");
  return initials.length >= 2 ? initials : "EMP";
}

export function formatOrgEmployeeCode(
  accountName: string | null | undefined,
  seqNumber: number,
): string {
  const prefix = deriveOrgEmployeePrefix(accountName);
  const seq = Math.max(1, Math.floor(Number(seqNumber) || 101));
  return `${prefix}${seq}`;
}
