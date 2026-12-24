"use client";

import { formatMoney } from "@/lib/billing/calculations";

interface SummaryCardsProps {
  currency: string;
  canBilling: boolean;
  canPayroll: boolean;
  collected: number;
  paidInvoices: number;
  outstanding: number;
  unpaidInvoices: number;
  overdueInvoices: number;
  netPayroll: number | null;
  issuedSalarySlips: number | null;
  loading?: boolean;
}

export function BillingSummaryCards({
  currency,
  canBilling,
  canPayroll,
  collected,
  paidInvoices,
  outstanding,
  unpaidInvoices,
  overdueInvoices,
  netPayroll,
  issuedSalarySlips,
  loading = false,
}: SummaryCardsProps) {
  if (loading) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-28 animate-pulse rounded-xl border border-border bg-card"
          />
        ))}
      </div>
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {canBilling && (
        <div className="flex items-center justify-between rounded-xl border border-border bg-card px-5 py-4 shadow-xs">
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">
              Collected
            </p>
            <p className="text-2xl font-bold tracking-tight text-foreground">
              {formatMoney(collected, currency)}
            </p>
            <p className="text-xs text-muted-foreground">
              {paidInvoices} paid {paidInvoices === 1 ? "invoice" : "invoices"}
            </p>
          </div>
          <svg
            viewBox="0 0 64 64"
            className="h-14 w-14 shrink-0"
            aria-hidden="true"
          >
            <rect
              x="12"
              y="10"
              width="32"
              height="42"
              rx="5"
              fill="#ECFDF5"
              stroke="#10B981"
              strokeWidth="2"
              transform="rotate(-6 28 31)"
            />
            <line x1="20" y1="22" x2="34" y2="20" stroke="#6EE7B7" strokeWidth="2.5" strokeLinecap="round" />
            <line x1="21" y1="29" x2="36" y2="27" stroke="#6EE7B7" strokeWidth="2.5" strokeLinecap="round" />
            <circle cx="43" cy="42" r="11" fill="#059669" />
            <path
              d="M38 42l3.2 3.2L48 38.5"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      )}

      {canBilling && (
        <div className="flex items-center justify-between rounded-xl border border-border bg-card px-5 py-4 shadow-xs">
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">
              Outstanding
            </p>
            <p className="text-2xl font-bold tracking-tight text-foreground">
              {formatMoney(outstanding, currency)}
            </p>
            <p className="text-xs text-muted-foreground">
              {unpaidInvoices} unpaid · {overdueInvoices} overdue
            </p>
          </div>
          <svg
            viewBox="0 0 64 64"
            className="h-14 w-14 shrink-0"
            aria-hidden="true"
          >
            <rect
              x="12"
              y="10"
              width="32"
              height="42"
              rx="5"
              fill="#FFFBEB"
              stroke="#F59E0B"
              strokeWidth="2"
              transform="rotate(-6 28 31)"
            />
            <line x1="20" y1="22" x2="34" y2="20" stroke="#FCD34D" strokeWidth="2.5" strokeLinecap="round" />
            <line x1="21" y1="29" x2="36" y2="27" stroke="#FCD34D" strokeWidth="2.5" strokeLinecap="round" />
            <circle cx="43" cy="42" r="11" fill="#FEF3C7" stroke="#D97706" strokeWidth="2" />
            <path
              d="M43 36.5V42l3.5 2"
              fill="none"
              stroke="#D97706"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      )}

      {canPayroll && netPayroll !== null && issuedSalarySlips !== null && (
        <div className="flex items-center justify-between rounded-xl border border-border bg-card px-5 py-4 shadow-xs">
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">
              Net payroll
            </p>
            <p className="text-2xl font-bold tracking-tight text-foreground">
              {formatMoney(netPayroll, currency)}
            </p>
            <p className="text-xs text-muted-foreground">
              {issuedSalarySlips} issued salary{" "}
              {issuedSalarySlips === 1 ? "slip" : "slips"}
            </p>
          </div>
          <svg
            viewBox="0 0 64 64"
            className="h-14 w-14 shrink-0"
            aria-hidden="true"
          >
            <rect
              x="12"
              y="18"
              width="38"
              height="28"
              rx="6"
              fill="#F5F3FF"
              stroke="#7C3AED"
              strokeWidth="2"
              transform="rotate(-5 31 32)"
            />
            <rect
              x="34"
              y="27"
              width="17"
              height="10"
              rx="3"
              fill="#DDD6FE"
              stroke="#7C3AED"
              strokeWidth="1.8"
            />
            <circle cx="40" cy="32" r="2" fill="#7C3AED" />
          </svg>
        </div>
      )}
    </div>
  );
}
