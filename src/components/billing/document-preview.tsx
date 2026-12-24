"use client";

import { amountInWords, formatMoney } from "@/lib/billing/calculations";
import type {
  BillingInvoiceItemInput,
  BrandingSnapshot,
  GstMode,
  SalaryComponentItem,
} from "@/lib/billing/types";

interface InvoicePreviewProps {
  branding: Partial<BrandingSnapshot>;
  invoiceNumber: string;
  title: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  customerAddress?: string;
  customerGstin?: string;
  items: Array<BillingInvoiceItemInput & { line_total: number }>;
  subtotal: number;
  discountAmount: number;
  gstMode: GstMode;
  taxAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  roundOff: number;
  grandTotal: number;
  amountPaid?: number;
  balanceDue?: number;
  notes?: string;
  terms?: string;
  upiId?: string;
}

export function InvoiceA4Preview({
  branding,
  invoiceNumber,
  title,
  issueDate,
  dueDate,
  currency,
  customerName,
  customerPhone,
  customerEmail,
  customerAddress,
  customerGstin,
  items,
  subtotal,
  discountAmount,
  gstMode,
  taxAmount,
  cgstAmount,
  sgstAmount,
  igstAmount,
  roundOff,
  grandTotal,
  amountPaid = 0,
  balanceDue = grandTotal,
  notes,
  terms,
  upiId,
}: InvoicePreviewProps) {
  const accent = branding.accent_color || "#f97316";
  const template = branding.template_style || "modern";

  return (
    <div
      className="mx-auto w-full max-w-[680px] rounded-lg border border-slate-200 bg-white text-slate-900 shadow-sm overflow-hidden print:border-0 print:shadow-none"
      style={{ fontFamily: "system-ui, -apple-system, sans-serif" }}
    >
      {template === "modern" && (
        <div className="h-2 w-full" style={{ backgroundColor: accent }} />
      )}
      <div className="p-6 sm:p-8 space-y-6">
        <div
          className={`flex flex-wrap items-start justify-between gap-4 pb-5 ${
            template === "classic"
              ? "rounded-md border border-slate-300 bg-slate-50/70 p-4"
              : "border-b border-slate-200"
          }`}
        >
          <div className="space-y-1">
            {branding.logo_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={branding.logo_url}
                alt={branding.business_name || "Logo"}
                className="h-10 w-auto object-contain mb-2"
              />
            )}
            <h2 className="text-lg font-bold text-slate-900">
              {branding.business_name || "Organization"}
            </h2>
            {branding.address && (
              <p className="text-xs text-slate-500 max-w-xs">{branding.address}</p>
            )}
            {(branding.phone || branding.email) && (
              <p className="text-xs text-slate-500">
                {[branding.phone, branding.email].filter(Boolean).join(" · ")}
              </p>
            )}
            {branding.gstin && (
              <p className="text-[11px] font-medium text-slate-600">
                GSTIN: {branding.gstin}
              </p>
            )}
          </div>

          <div className="text-right space-y-1">
            <p
              className="text-xl font-bold uppercase tracking-wide"
              style={{ color: template === "minimal" ? "#0f172a" : accent }}
            >
              {title || "Invoice"}
            </p>
            <p className="text-xs font-semibold text-slate-800">
              {invoiceNumber || "AUTO-GENERATED"}
            </p>
            <p className="text-xs text-slate-500">Issue: {issueDate || "—"}</p>
            <p className="text-xs text-slate-500">Due: {dueDate || "—"}</p>
          </div>
        </div>

        <div className="space-y-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Bill To
          </p>
          <p className="text-sm font-semibold text-slate-900">
            {customerName || "Customer Name"}
          </p>
          {customerAddress && (
            <p className="text-xs text-slate-500">{customerAddress}</p>
          )}
          {(customerPhone || customerEmail) && (
            <p className="text-xs text-slate-500">
              {[customerPhone, customerEmail].filter(Boolean).join(" · ")}
            </p>
          )}
          {customerGstin && (
            <p className="text-[11px] text-slate-600">GSTIN: {customerGstin}</p>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-y border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-2 px-2">#</th>
                <th className="py-2 px-2">Item</th>
                <th className="py-2 px-2 text-right">Qty</th>
                <th className="py-2 px-2 text-right">Rate</th>
                <th className="py-2 px-2 text-right">Tax</th>
                <th className="py-2 px-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {items.map((item, idx) => (
                <tr key={idx}>
                  <td className="py-2.5 px-2 text-slate-400">{idx + 1}</td>
                  <td className="py-2.5 px-2">
                    <p className="font-medium text-slate-900">
                      {item.name || "Untitled item"}
                    </p>
                    {item.description && (
                      <p className="text-[11px] text-slate-500">
                        {item.description}
                      </p>
                    )}
                  </td>
                  <td className="py-2.5 px-2 text-right text-slate-700">
                    {item.quantity}
                  </td>
                  <td className="py-2.5 px-2 text-right text-slate-700">
                    {formatMoney(item.unit_price, currency)}
                  </td>
                  <td className="py-2.5 px-2 text-right text-slate-500">
                    {item.tax_rate ?? 0}%
                  </td>
                  <td className="py-2.5 px-2 text-right font-semibold text-slate-900">
                    {formatMoney(item.line_total, currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-col sm:flex-row justify-between gap-4 border-t border-slate-200 pt-4">
          <div className="space-y-1.5 text-xs text-slate-500 max-w-xs">
            <p className="font-medium text-slate-700">
              {amountInWords(grandTotal, currency)}
            </p>
            {(upiId || branding.upi_id) && (
              <p>UPI ID: {upiId || branding.upi_id}</p>
            )}
            {notes && <p>Notes: {notes}</p>}
            {terms && <p className="text-[11px]">Terms: {terms}</p>}
          </div>

          <div className="w-full sm:w-56 space-y-1.5 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span>{formatMoney(subtotal, currency)}</span>
            </div>
            {discountAmount > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Discount</span>
                <span>-{formatMoney(discountAmount, currency)}</span>
              </div>
            )}
            {gstMode === "cgst_sgst" && taxAmount > 0 && (
              <>
                <div className="flex justify-between text-slate-600">
                  <span>CGST</span>
                  <span>{formatMoney(cgstAmount, currency)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>SGST</span>
                  <span>{formatMoney(sgstAmount, currency)}</span>
                </div>
              </>
            )}
            {gstMode === "igst" && taxAmount > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>IGST</span>
                <span>{formatMoney(igstAmount, currency)}</span>
              </div>
            )}
            {gstMode === "none" && taxAmount > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Tax</span>
                <span>{formatMoney(taxAmount, currency)}</span>
              </div>
            )}
            {roundOff !== 0 && (
              <div className="flex justify-between text-slate-500">
                <span>Round off</span>
                <span>{formatMoney(roundOff, currency)}</span>
              </div>
            )}
            <div
              className="flex justify-between border-t border-slate-200 pt-2 text-sm font-bold"
              style={{ color: template === "minimal" ? "#0f172a" : accent }}
            >
              <span>Grand Total</span>
              <span>{formatMoney(grandTotal, currency)}</span>
            </div>
            {amountPaid > 0 && (
              <>
                <div className="flex justify-between text-emerald-700">
                  <span>Paid</span>
                  <span>{formatMoney(amountPaid, currency)}</span>
                </div>
                <div className="flex justify-between font-semibold text-slate-900">
                  <span>Balance Due</span>
                  <span>{formatMoney(balanceDue, currency)}</span>
                </div>
              </>
            )}
          </div>
        </div>

        {(branding.authorized_signature_url || branding.company_stamp_url) && (
          <div className="flex items-end justify-end gap-4 pt-4 border-t border-slate-100">
            {branding.company_stamp_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={branding.company_stamp_url}
                alt="Company Stamp"
                className="h-12 w-auto object-contain opacity-90"
              />
            )}
            <div className="text-right">
              {branding.authorized_signature_url && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={branding.authorized_signature_url}
                  alt="Authorized Signature"
                  className="h-10 w-auto object-contain ml-auto mb-1"
                />
              )}
              <p className="border-t border-slate-300 pt-1 text-[10px] text-slate-500">
                Authorized Signatory
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

interface SalarySlipPreviewProps {
  branding: Partial<BrandingSnapshot>;
  slipNumber: string;
  payMonth: number;
  payYear: number;
  issueDate: string;
  currency: string;
  employeeName: string;
  employeeCode: string;
  designation?: string;
  department?: string;
  workingDays: number;
  paidDays: number;
  lwpDays: number;
  earnings: SalaryComponentItem[];
  deductions: SalaryComponentItem[];
  grossEarnings: number;
  totalDeductions: number;
  netPay: number;
}

export function SalarySlipA4Preview({
  branding,
  slipNumber,
  payMonth,
  payYear,
  issueDate,
  currency,
  employeeName,
  employeeCode,
  designation,
  department,
  workingDays,
  paidDays,
  lwpDays,
  earnings,
  deductions,
  grossEarnings,
  totalDeductions,
  netPay,
}: SalarySlipPreviewProps) {
  const accent = branding.accent_color || "#f97316";
  const template = branding.template_style || "modern";
  const headingColor = template === "minimal" ? "#0f172a" : accent;
  const monthLabel = MONTHS[(payMonth || 1) - 1] ?? "Month";

  return (
    <div className="mx-auto w-full max-w-[680px] rounded-lg border border-slate-200 bg-white text-slate-900 shadow-sm overflow-hidden">
      {template === "modern" && (
        <div className="h-2 w-full" style={{ backgroundColor: accent }} />
      )}
      <div className="p-6 sm:p-8 space-y-5">
        <div
          className={`flex flex-wrap items-start justify-between gap-4 pb-4 ${
            template === "classic"
              ? "rounded-md border border-slate-300 bg-slate-50/70 p-4"
              : "border-b border-slate-200"
          }`}
        >
          <div>
            {branding.logo_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={branding.logo_url}
                alt={branding.business_name || "Logo"}
                className="h-9 w-auto object-contain mb-1.5"
              />
            )}
            <h2 className="text-lg font-bold text-slate-900">
              {branding.business_name || "Organization"}
            </h2>
            {branding.address && (
              <p className="text-xs text-slate-500">{branding.address}</p>
            )}
          </div>
          <div className="text-right">
            <p className="text-base font-bold uppercase" style={{ color: headingColor }}>
              Salary Slip · {monthLabel} {payYear}
            </p>
            <p className="text-xs font-medium text-slate-700">
              {slipNumber || "AUTO-GENERATED"}
            </p>
            <p className="text-xs text-slate-500">Issue Date: {issueDate}</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-xs">
          <div>
            <span className="text-slate-500">Employee: </span>
            <strong className="text-slate-900">{employeeName || "Select employee"}</strong>
          </div>
          <div>
            <span className="text-slate-500">Employee ID: </span>
            <strong className="text-slate-900">{employeeCode || "—"}</strong>
          </div>
          <div>
            <span className="text-slate-500">Designation: </span>
            <span>{designation || "—"}</span>
          </div>
          <div>
            <span className="text-slate-500">Department: </span>
            <span>{department || "—"}</span>
          </div>
          <div className="col-span-2 text-slate-600">
            Working Days: <strong>{workingDays}</strong> · Paid Days:{" "}
            <strong>{paidDays}</strong> · LWP: <strong>{lwpDays}</strong>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="rounded-lg border border-slate-200 overflow-hidden">
            <div className="bg-slate-50 px-3 py-2 text-[11px] font-bold uppercase text-slate-600 border-b border-slate-200">
              Earnings
            </div>
            <div className="divide-y divide-slate-100 px-3 text-xs">
              {earnings.map((e, i) => (
                <div key={i} className="flex justify-between py-2">
                  <span>{e.label || "Earning"}</span>
                  <span className="font-semibold">
                    {formatMoney(e.amount, currency)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 overflow-hidden">
            <div className="bg-slate-50 px-3 py-2 text-[11px] font-bold uppercase text-slate-600 border-b border-slate-200">
              Deductions
            </div>
            <div className="divide-y divide-slate-100 px-3 text-xs">
              {deductions.length === 0 ? (
                <p className="py-2 text-slate-400">No deductions</p>
              ) : (
                deductions.map((d, i) => (
                  <div key={i} className="flex justify-between py-2">
                    <span>{d.label || "Deduction"}</span>
                    <span className="font-semibold">
                      {formatMoney(d.amount, currency)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <p className="text-slate-600">
              Gross: <strong>{formatMoney(grossEarnings, currency)}</strong> ·
              Deductions: <strong>{formatMoney(totalDeductions, currency)}</strong>
            </p>
            <p className="text-[11px] text-slate-500">
              {amountInWords(netPay, currency)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-[11px] uppercase text-slate-500">Net Pay</p>
            <p className="text-xl font-bold" style={{ color: headingColor }}>
              {formatMoney(netPay, currency)}
            </p>
          </div>
        </div>

        {(branding.authorized_signature_url || branding.company_stamp_url) && (
          <div className="flex items-end justify-end gap-4 pt-3 border-t border-slate-100">
            {branding.company_stamp_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={branding.company_stamp_url}
                alt="Company Stamp"
                className="h-11 w-auto object-contain opacity-90"
              />
            )}
            <div className="text-right">
              {branding.authorized_signature_url && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={branding.authorized_signature_url}
                  alt="Authorized Signature"
                  className="h-9 w-auto object-contain ml-auto mb-1"
                />
              )}
              <p className="border-t border-slate-300 pt-1 text-[10px] text-slate-500">
                Authorized Signatory
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
