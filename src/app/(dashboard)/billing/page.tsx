"use client";
import dynamic from "next/dynamic";
import { RegisterBoard } from "@/components/workforce/workforce";
import type { Employee360Seed } from "@/components/workforce/employee-360-drawer";

const Employee360Drawer = dynamic(
  () =>
    import("@/components/workforce/employee-360-drawer").then(
      (m) => m.Employee360Drawer,
    ),
  { ssr: false },
);

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Ban,
  Copy,
  CreditCard,
  Download,
  Eye,
  FileText,
  Layers,
  LayoutDashboard,
  Link2,
  Pencil,
  Plus,
  ReceiptText,
  Search,
  Send,
  Settings2,
  UserPlus,
  Users,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { formatMoney } from "@/lib/billing/calculations";
import type {
  BillingInvoice,
  BillingItem,
  BillingPermission,
  BillingSettings,
  BrandingSnapshot,
  InvoiceStatus,
  PayrollEmployee,
  PayrollSalarySlip,
} from "@/lib/billing/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BillingSummaryCards } from "@/components/billing/summary-cards";
import { InvoiceEditorModal } from "@/components/billing/invoice-editor-modal";
import { RecordPaymentModal } from "@/components/billing/record-payment-modal";
import { WhatsAppShareInvoiceModal } from "@/components/billing/whatsapp-share-modal";
import { EmployeeModal } from "@/components/billing/employee-modal";
import { SalarySlipEditorModal } from "@/components/billing/salary-slip-editor-modal";
import { BulkPayrollModal } from "@/components/billing/bulk-payroll-modal";
import { BrandingTab } from "@/components/billing/branding-tab";

type ActiveTab =
  | "attendance"
  | "portal"
  | "overview"
  | "invoices"
  | "employees"
  | "salary_slips"
  | "payments"
  | "settings";

const STATUS_BADGE: Record<
  InvoiceStatus,
  { label: string; dot: string; bg: string }
> = {
  paid: {
    label: "Paid",
    dot: "bg-emerald-500",
    bg: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  pending: {
    label: "Pending",
    dot: "bg-amber-500",
    bg: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  partially_paid: {
    label: "Partially Paid",
    dot: "bg-blue-500",
    bg: "bg-blue-500/10 text-blue-700 dark:text-blue-300",
  },
  overdue: {
    label: "Overdue",
    dot: "bg-red-500",
    bg: "bg-red-500/10 text-red-700 dark:text-red-300",
  },
  draft: {
    label: "Draft",
    dot: "bg-slate-400",
    bg: "bg-muted text-muted-foreground",
  },
  cancelled: {
    label: "Cancelled",
    dot: "bg-slate-400",
    bg: "bg-muted/70 text-muted-foreground",
  },
};

const AVATAR_TONES = [
  "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  "bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300",
  "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300",
  "bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300",
  "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
];

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatShortDate(iso: string): string {
  if (!iso) return "—";
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export default function BillingAndPayrollPage() {
  const { accountId } = useAuth();
  const [loading, setLoading] = useState(true);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [tab, setTab] = useState<ActiveTab>("invoices");

  const [accountName, setAccountName] = useState("Organization");
  const [nextEmployeeCode, setNextEmployeeCode] = useState<string | null>(null);
  const [currency, setCurrency] = useState("INR");
  const [deliveryModalSlip, setDeliveryModalSlip] =
    useState<PayrollSalarySlip | null>(null);
  const [permissions, setPermissions] = useState<BillingPermission[]>([]);
  const [branding, setBranding] = useState<BrandingSnapshot | null>(null);
  const [settings, setSettings] = useState<BillingSettings | null>(null);

  const [summary, setSummary] = useState({
    collected: 0,
    paid_invoices: 0,
    outstanding: 0,
    unpaid_invoices: 0,
    overdue_invoices: 0,
    net_payroll: null as number | null,
    issued_salary_slips: null as number | null,
  });

  // Invoices state
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const [invSearch, setInvSearch] = useState("");
  const [debouncedInvSearch, setDebouncedInvSearch] = useState("");
  const [invStatus, setInvStatus] = useState("all");
  const [invMonth, setInvMonth] = useState("");
  const [invFrom, setInvFrom] = useState("");
  const [invTo, setInvTo] = useState("");
  const [savedItems, setSavedItems] = useState<BillingItem[]>([]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedInvSearch(invSearch);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [invSearch]);

  // Payroll state
  const [employees, setEmployees] = useState<PayrollEmployee[]>([]);
  const [slips, setSlips] = useState<PayrollSalarySlip[]>([]);
  const [slipSearch, setSlipSearch] = useState("");
  const [slipStatus, setSlipStatus] = useState("all");

  // Payments ledger state
  const [paymentsList, setPaymentsList] = useState<
    Array<{
      id: string;
      invoice_id: string;
      amount: number;
      payment_date: string;
      payment_method: string;
      reference: string | null;
      razorpay_payment_id?: string | null;
      refund_amount?: number;
      refund_status?: string | null;
      invoice?: { invoice_number?: string; customer_name?: string; currency?: string } | null;
    }>
  >([]);
  const [paymentLinksList, setPaymentLinksList] = useState<
    Array<{
      id: string;
      invoice_id: string;
      short_url: string;
      amount: number;
      currency: string;
      status: string;
      whatsapp_sent_at: string | null;
      invoice?: { invoice_number?: string; customer_name?: string } | null;
    }>
  >([]);

  // Modals
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<BillingInvoice | null>(null);
  const [paymentInvoice, setPaymentInvoice] = useState<BillingInvoice | null>(null);
  const [shareInvoice, setShareInvoice] = useState<BillingInvoice | null>(null);
  const [employeeModalOpen, setEmployeeModalOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<PayrollEmployee | null>(null);
  const [slipModalOpen, setSlipModalOpen] = useState(false);
  const [editingSlip, setEditingSlip] = useState<Partial<PayrollSalarySlip> | null>(null);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [employee360Target, setEmployee360Target] =
    useState<Employee360Seed | null>(null);

  const canBilling = permissions.includes("billing.view");
  const canCreateInvoice = permissions.includes("billing.create");
  const canEditInvoice = permissions.includes("billing.edit");
  const canRecordPayment = permissions.includes("billing.record_payment");
  const canExportBilling = permissions.includes("billing.export");
  const canManageBranding = permissions.includes("billing.manage_settings");
  const canPayroll = permissions.includes("payroll.view");
  const canManageEmployees = permissions.includes("payroll.manage");
  const canGenerateSlip = permissions.includes("payroll.generate");

  const loadedResourcesRef = useRef<{
    items: boolean;
    payments: boolean;
    employees: boolean;
    slips: boolean;
  }>({ items: false, payments: false, employees: false, slips: false });
  const invoicesAbortRef = useRef<AbortController | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const tabAbortRef = useRef<AbortController | null>(null);
  const accountGenRef = useRef(0);
  const overviewPermsRef = useRef<string[]>([]);

  const fetchInvoices = useCallback(async () => {
    if (!overviewPermsRef.current.includes("billing.view")) return;
    const gen = accountGenRef.current;
    invoicesAbortRef.current?.abort();
    const ac = new AbortController();
    invoicesAbortRef.current = ac;

    const invUrl = new URL("/api/billing/invoices", window.location.origin);
    if (debouncedInvSearch) invUrl.searchParams.set("search", debouncedInvSearch);
    if (invStatus !== "all") invUrl.searchParams.set("status", invStatus);
    if (invMonth) invUrl.searchParams.set("month", invMonth);
    if (invFrom) invUrl.searchParams.set("from", invFrom);
    if (invTo) invUrl.searchParams.set("to", invTo);

    try {
      const res = await fetch(invUrl.toString(), {
        cache: "no-store",
        signal: ac.signal,
      });
      if (!res.ok || ac.signal.aborted || gen !== accountGenRef.current) return;
      const d = await res.json();
      if (!ac.signal.aborted && gen === accountGenRef.current) {
        setInvoices(d.invoices ?? []);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      if (gen === accountGenRef.current) {
        toast.error("Failed to load invoices.");
      }
    }
  }, [debouncedInvSearch, invStatus, invMonth, invFrom, invTo]);

  const fetchTabResources = useCallback(
    async (
      targetTab: ActiveTab,
      perms: string[],
      forceRefresh = false,
    ) => {
      const gen = accountGenRef.current;
      tabAbortRef.current?.abort();
      const ac = new AbortController();
      tabAbortRef.current = ac;
      const promises: Promise<void>[] = [];

      if (perms.includes("billing.view")) {
        if (
          (targetTab === "invoices" || invoiceModalOpen) &&
          (forceRefresh || !loadedResourcesRef.current.items)
        ) {
          loadedResourcesRef.current.items = true;
          promises.push(
            fetch("/api/billing/items", { cache: "no-store", signal: ac.signal })
              .then((r) => {
                if (!r.ok || ac.signal.aborted || gen !== accountGenRef.current) {
                  if (gen === accountGenRef.current) loadedResourcesRef.current.items = false;
                  return null;
                }
                return r.json();
              })
              .then((d) => {
                if (d && !ac.signal.aborted && gen === accountGenRef.current) {
                  setSavedItems(d.items ?? []);
                }
              })
              .catch(() => {
                if (gen === accountGenRef.current) loadedResourcesRef.current.items = false;
              }),
          );
        }
        if (
          targetTab === "payments" &&
          (forceRefresh || !loadedResourcesRef.current.payments)
        ) {
          loadedResourcesRef.current.payments = true;
          promises.push(
            fetch("/api/billing/payments", { cache: "no-store", signal: ac.signal })
              .then((r) => {
                if (!r.ok || ac.signal.aborted || gen !== accountGenRef.current) {
                  if (gen === accountGenRef.current) loadedResourcesRef.current.payments = false;
                  return null;
                }
                return r.json();
              })
              .then((d) => {
                if (d && !ac.signal.aborted && gen === accountGenRef.current) {
                  setPaymentsList(d.payments ?? []);
                  setPaymentLinksList(d.payment_links ?? []);
                }
              })
              .catch(() => {
                if (gen === accountGenRef.current) loadedResourcesRef.current.payments = false;
              }),
          );
        }
      }

      if (perms.includes("payroll.view")) {
        if (
          (targetTab === "employees" ||
            targetTab === "salary_slips" ||
            targetTab === "attendance" ||
            slipModalOpen ||
            bulkModalOpen) &&
          (forceRefresh || !loadedResourcesRef.current.employees)
        ) {
          loadedResourcesRef.current.employees = true;
          promises.push(
            fetch("/api/payroll/employees", { cache: "no-store", signal: ac.signal })
              .then((r) => {
                if (!r.ok || ac.signal.aborted || gen !== accountGenRef.current) {
                  if (gen === accountGenRef.current) loadedResourcesRef.current.employees = false;
                  return null;
                }
                return r.json();
              })
              .then((d) => {
                if (d && !ac.signal.aborted && gen === accountGenRef.current) {
                  setEmployees(d.employees ?? []);
                }
              })
              .catch(() => {
                if (gen === accountGenRef.current) loadedResourcesRef.current.employees = false;
              }),
          );
        }
        if (
          (targetTab === "salary_slips" || targetTab === "payments") &&
          (forceRefresh || !loadedResourcesRef.current.slips)
        ) {
          loadedResourcesRef.current.slips = true;
          promises.push(
            fetch("/api/payroll/salary-slips", { cache: "no-store", signal: ac.signal })
              .then((r) => {
                if (!r.ok || ac.signal.aborted || gen !== accountGenRef.current) {
                  if (gen === accountGenRef.current) loadedResourcesRef.current.slips = false;
                  return null;
                }
                return r.json();
              })
              .then((d) => {
                if (d && !ac.signal.aborted && gen === accountGenRef.current) {
                  setSlips(d.salary_slips ?? []);
                }
              })
              .catch(() => {
                if (gen === accountGenRef.current) loadedResourcesRef.current.slips = false;
              }),
          );
        }
      }

      if (promises.length > 0) {
        await Promise.all(promises);
      }
    },
    [invoiceModalOpen, slipModalOpen, bulkModalOpen],
  );

  const loadAll = useCallback(async () => {
    const gen = accountGenRef.current;
    loadAbortRef.current?.abort();
    const ac = new AbortController();
    loadAbortRef.current = ac;

    setLoading(true);
    setAccessError(null);
    setEmployee360Target(null);
    loadedResourcesRef.current = {
      items: false,
      payments: false,
      employees: false,
      slips: false,
    };
    try {
      const ovUrl = new URL("/api/billing/overview", window.location.origin);
      if (invFrom) ovUrl.searchParams.set("from", invFrom);
      if (invTo) ovUrl.searchParams.set("to", invTo);

      const ovRes = await fetch(ovUrl.toString(), {
        cache: "no-store",
        signal: ac.signal,
      });
      if (ac.signal.aborted || gen !== accountGenRef.current) return;
      const ovJson = await ovRes.json();
      if (ac.signal.aborted || gen !== accountGenRef.current) return;
      if (!ovRes.ok) {
        setAccessError(ovJson.error || "Access denied");
        return;
      }

      setAccountName(ovJson.account_name);
      setNextEmployeeCode(ovJson.next_employee_code ?? null);
      setCurrency(ovJson.default_currency || "INR");
      const perms: string[] = ovJson.permissions || [];
      overviewPermsRef.current = perms;
      setPermissions(perms as BillingPermission[]);
      setBranding(ovJson.branding);
      setSettings(ovJson.settings);
      setSummary(ovJson.summary);

      await Promise.all([
        fetchInvoices(),
        fetchTabResources(tab, perms, true),
      ]);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      if (gen === accountGenRef.current) {
        toast.error("Failed to load Billing & Payroll.");
      }
    } finally {
      if (gen === accountGenRef.current && !ac.signal.aborted) {
        setLoading(false);
      }
    }
  }, [invFrom, invTo, fetchInvoices, fetchTabResources, tab]);

  useEffect(() => {
    accountGenRef.current += 1;
    loadAbortRef.current?.abort();
    tabAbortRef.current?.abort();
    invoicesAbortRef.current?.abort();
    loadedResourcesRef.current = {
      items: false,
      payments: false,
      employees: false,
      slips: false,
    };
    overviewPermsRef.current = [];
    setPermissions([]);
    setBranding(null);
    setSettings(null);
    setInvoices([]);
    setSavedItems([]);
    setPaymentsList([]);
    setPaymentLinksList([]);
    setEmployees([]);
    setSlips([]);
    void loadAll();
    return () => {
      loadAbortRef.current?.abort();
      tabAbortRef.current?.abort();
      invoicesAbortRef.current?.abort();
    };
  }, [invFrom, invTo, accountId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (overviewPermsRef.current.length === 0) return;
    void fetchInvoices();
  }, [fetchInvoices]);

  useEffect(() => {
    if (overviewPermsRef.current.length === 0) return;
    void fetchTabResources(tab, overviewPermsRef.current, false);
  }, [tab, invoiceModalOpen, slipModalOpen, bulkModalOpen, fetchTabResources]);

  useEffect(() => {
    return () => {
      invoicesAbortRef.current?.abort();
    };
  }, []);

  const filteredSlips = useMemo(() => {
    return slips.filter((s) => {
      if (slipStatus !== "all" && s.status !== slipStatus) return false;
      if (slipSearch.trim()) {
        const q = slipSearch.toLowerCase();
        const name = String(s.employee_snapshot?.full_name ?? "").toLowerCase();
        const code = String(s.employee_snapshot?.employee_code ?? "").toLowerCase();
        return (
          name.includes(q) ||
          code.includes(q) ||
          s.slip_number.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [slips, slipSearch, slipStatus]);

  function handleExportInvoicesCsv() {
    const header = [
      "Invoice Number",
      "Customer",
      "Issue Date",
      "Due Date",
      "Currency",
      "Grand Total",
      "Amount Paid",
      "Balance Due",
      "Status",
    ];
    const lines = invoices.map((inv) =>
      [
        inv.invoice_number,
        `"${inv.customer_name.replace(/"/g, '""')}"`,
        inv.issue_date,
        inv.due_date,
        inv.currency,
        inv.grand_total,
        inv.amount_paid,
        inv.balance_due,
        inv.status,
      ].join(","),
    );
    const blob = new Blob([[header.join(","), ...lines].join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `invoices-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleExportSlipsCsv() {
    const header = [
      "Slip Number",
      "Employee Name",
      "Employee Code",
      "Pay Month",
      "Pay Year",
      "Gross Earnings",
      "Total Deductions",
      "Net Pay",
      "Status",
    ];
    const lines = filteredSlips.map((s) =>
      [
        s.slip_number,
        `"${String(s.employee_snapshot?.full_name ?? "Employee").replace(/"/g, '""')}"`,
        String(s.employee_snapshot?.employee_code ?? ""),
        s.pay_month,
        s.pay_year,
        s.gross_earnings,
        s.total_deductions,
        s.net_pay,
        s.status,
      ].join(","),
    );
    const blob = new Blob([[header.join(","), ...lines].join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `salary-slips-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCancelInvoice(inv: BillingInvoice) {
    if (!window.confirm(`Cancel / void invoice ${inv.invoice_number}?`)) return;
    const res = await fetch(`/api/billing/invoices/${inv.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "cancel" }),
    });
    if (res.ok) {
      toast.success("Invoice cancelled.");
      void loadAll();
    } else {
      toast.error("Failed to cancel invoice.");
    }
  }

  async function handleMarkSlipPaid(slip: PayrollSalarySlip) {
    const res = await fetch(`/api/payroll/salary-slips/${slip.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark_paid" }),
    });
    if (res.ok) {
      toast.success("Salary slip marked as paid.");
      void loadAll();
    } else {
      const json = await res.json().catch(() => ({}));
      toast.error(json.error || "Failed to update salary slip.");
    }
  }

  async function handleSendSlipWhatsApp(
    slip: PayrollSalarySlip,
    isRetry: boolean,
    forceResend = false,
  ) {
    if (
      forceResend &&
      !window.confirm(
        `The previous WhatsApp message for ${slip.slip_number} is still unconfirmed (${slip.whatsapp_delivery_status ?? "submitted"}). Resending may deliver a duplicate message to the employee. Continue?`,
      )
    ) {
      return;
    }
    const res = await fetch(`/api/payroll/salary-slips/${slip.id}/send-whatsapp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ retry: isRetry, force_resend: forceResend }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.result?.ok) {
      const st = json.result.status;
      if (st === "delivered" || st === "read") {
        toast.info("Salary slip was already delivered to this employee.");
      } else if (json.result.deduplicated) {
        toast.info(`Salary slip is already ${st}.`);
      } else {
        toast.success(
          "Salary slip submitted to WhatsApp (awaiting delivery confirmation).",
        );
      }
      setDeliveryModalSlip(null);
      void loadAll();
    } else {
      toast.error(json.error || json.result?.error || "WhatsApp delivery failed.");
      void loadAll();
    }
  }

  async function handleRazorpayXPayout(slip: PayrollSalarySlip) {
    const empName = String(slip.employee_snapshot?.full_name ?? "Employee");
    const maskedAcc = String(slip.employee_snapshot?.bank_account_masked ?? "Configured account");
    if (
      !window.confirm(
        `Confirm RazorpayX Salary Payout of ${formatMoney(slip.net_pay, currency)} to ${empName} (${maskedAcc})?\n\nThis will initiate a bank payout via RazorpayX.`,
      )
    ) {
      return;
    }
    const res = await fetch(`/api/payroll/salary-slips/${slip.id}/payout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        confirmed: true,
        payout_mode: "IMPS",
        idempotency_key: `payout:${slip.id}`,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      toast.success(`Payout ${json.payout?.status ?? "processing"} (${json.payout?.external_payout_id ?? "queued"}).`);
      void loadAll();
    } else {
      toast.error(json.error || "RazorpayX payout failed. You can still record payment manually.");
    }
  }

  async function handleGeneratePaymentLink(inv: BillingInvoice) {
    const sendWa = Boolean(inv.contact_id) && window.confirm(
      `Generate Razorpay payment link for ${inv.invoice_number} (${formatMoney(inv.balance_due, inv.currency)}) and send via WhatsApp?\n\nClick OK to generate & send on WhatsApp, or Cancel to abort.`,
    );
    if (!sendWa && inv.contact_id) return;
    const res = await fetch(`/api/billing/invoices/${inv.id}/payment-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: inv.balance_due,
        send_whatsapp: Boolean(inv.contact_id),
        confirmed: Boolean(inv.contact_id),
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.payment_link?.short_url) {
      toast.success(`Payment link created: ${json.payment_link.short_url}`);
      void loadAll();
    } else {
      toast.error(json.error || "Failed to generate Razorpay payment link.");
    }
  }

  async function handleRecordRefund(paymentId: string, invoiceId: string, maxAmount: number) {
    const raw = window.prompt(`Enter refund amount (max ${maxAmount}):`, String(maxAmount));
    if (!raw) return;
    const refundAmount = Number(raw);
    if (!Number.isFinite(refundAmount) || refundAmount <= 0) {
      toast.error("Invalid refund amount.");
      return;
    }
    const res = await fetch(`/api/billing/invoices/${invoiceId}/refunds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_id: paymentId, refund_amount: refundAmount }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      toast.success("Refund recorded.");
      void loadAll();
    } else {
      toast.error(json.error || "Failed to record refund.");
    }
  }

  if (accessError) {
    return (
      <div className="p-6 max-w-2xl mx-auto">
        <div className="rounded-xl border border-border bg-card p-6 text-center space-y-2">
          <h1 className="text-lg font-semibold text-foreground">
            Billing &amp; Payroll
          </h1>
          <p className="text-sm text-muted-foreground">{accessError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-[1400px] mx-auto">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Billing &amp; Payroll
          </h1>
          <p className="text-sm text-muted-foreground">
            Manage invoices and employee pay for {accountName}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canGenerateSlip && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setEditingSlip(null);
                setSlipModalOpen(true);
              }}
              className="bg-card"
            >
              <Wallet className="mr-1.5 h-4 w-4" />
              New salary slip
            </Button>
          )}
          {canCreateInvoice && (
            <Button
              type="button"
              onClick={() => {
                setEditingInvoice(null);
                setInvoiceModalOpen(true);
              }}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              New invoice
            </Button>
          )}
        </div>
      </div>

      {/* Horizontal Tabs */}
      <div className="flex items-center gap-6 border-b border-border overflow-x-auto">
        <button
          type="button"
          onClick={() => setTab("overview")}
          className={`inline-flex items-center gap-2 pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
            tab === "overview"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <LayoutDashboard className="h-4 w-4" />
          Overview
        </button>
        {canBilling && (
          <button
            type="button"
            onClick={() => setTab("invoices")}
            className={`inline-flex items-center gap-2 pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === "invoices"
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <ReceiptText className="h-4 w-4 text-primary" />
            Invoices
          </button>
        )}
        {canPayroll && (
          <button
            type="button"
            onClick={() => setTab("employees")}
            className={`inline-flex items-center gap-2 pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === "employees"
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <Users className="h-4 w-4" />
            Employees
          </button>
        )}
        {permissions.includes("attendance.manage") && (["attendance","portal"] as const).map(key=>(
          <button type="button" key={key} onClick={()=>setTab(key)}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${tab===key?"border-primary text-foreground":"border-transparent text-muted-foreground"}`}>
            {key==="attendance"?"Attendance":"Employee Portal"}
          </button>))}
        {canPayroll && (
          <button
            type="button"
            onClick={() => setTab("salary_slips")}
            className={`inline-flex items-center gap-2 pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === "salary_slips"
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <FileText className="h-4 w-4" />
            Salary slips
          </button>
        )}
        {canBilling && (
          <button
            type="button"
            onClick={() => setTab("payments")}
            className={`inline-flex items-center gap-2 pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === "payments"
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <CreditCard className="h-4 w-4" />
            Payments
          </button>
        )}
        {canBilling && (
          <button
            type="button"
            onClick={() => setTab("settings")}
            className={`inline-flex items-center gap-2 pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === "settings"
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <Settings2 className="h-4 w-4" />
            Settings
          </button>
        )}
      </div>

      {(tab==="attendance" || tab==="portal") && permissions.includes("attendance.manage") && (
        <RegisterBoard
          key={tab + settings?.account_id}
          mode={tab}
          onSelectEmployee={setEmployee360Target}
        />
      )}
      {/* Summary Cards */}
      {tab!=="attendance" && tab!=="portal" && <BillingSummaryCards
        currency={currency}
        canBilling={canBilling}
        canPayroll={canPayroll}
        collected={summary.collected}
        paidInvoices={summary.paid_invoices}
        outstanding={summary.outstanding}
        unpaidInvoices={summary.unpaid_invoices}
        overdueInvoices={summary.overdue_invoices}
        netPayroll={summary.net_payroll}
        issuedSalarySlips={summary.issued_salary_slips}
        loading={loading}
      />}

      {/* TAB 0: OVERVIEW */}
      {tab === "overview" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {canBilling && (
            <div className="rounded-xl border border-border bg-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-foreground">
                  Recent Invoices
                </h3>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setTab("invoices")}
                  className="text-xs"
                >
                  View all
                </Button>
              </div>
              {invoices.slice(0, 5).length === 0 ? (
                <p className="text-xs text-muted-foreground py-4">
                  No invoices created yet.
                </p>
              ) : (
                <div className="divide-y divide-border text-xs">
                  {invoices.slice(0, 5).map((inv) => (
                    <div
                      key={inv.id}
                      className="flex items-center justify-between py-2.5"
                    >
                      <div>
                        <p className="font-medium text-foreground">
                          {inv.customer_name}
                        </p>
                        <p className="text-muted-foreground">
                          {inv.invoice_number} · {formatShortDate(inv.issue_date)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold">
                          {formatMoney(inv.grand_total, inv.currency)}
                        </p>
                        <span className="capitalize text-[11px] text-muted-foreground">
                          {inv.status.replace("_", " ")}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {canPayroll && (
            <div className="rounded-xl border border-border bg-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-foreground">
                  Recent Salary Slips
                </h3>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setTab("salary_slips")}
                  className="text-xs"
                >
                  View all
                </Button>
              </div>
              {slips.slice(0, 5).length === 0 ? (
                <p className="text-xs text-muted-foreground py-4">
                  No salary slips generated yet.
                </p>
              ) : (
                <div className="divide-y divide-border text-xs">
                  {slips.slice(0, 5).map((slip) => (
                    <div
                      key={slip.id}
                      className="flex items-center justify-between py-2.5"
                    >
                      <div>
                        <p className="font-medium text-foreground">
                          {String(slip.employee_snapshot?.full_name ?? "Employee")}
                        </p>
                        <p className="text-muted-foreground">
                          {slip.slip_number} · {slip.pay_month}/{slip.pay_year}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold">
                          {formatMoney(slip.net_pay, currency)}
                        </p>
                        <span className="capitalize text-[11px] text-muted-foreground">
                          {slip.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 1: INVOICES */}
      {tab === "invoices" && canBilling && (
        <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-border">
            <h2 className="text-base font-semibold text-foreground">
              Invoices
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  placeholder="Search name or ID"
                  value={invSearch}
                  onChange={(e) => setInvSearch(e.target.value)}
                  className="h-8 w-44 pl-8 text-xs"
                />
              </div>
              <select
                value={invStatus}
                onChange={(e) => setInvStatus(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="all">All statuses</option>
                <option value="paid">Paid</option>
                <option value="pending">Pending</option>
                <option value="partially_paid">Partially Paid</option>
                <option value="overdue">Overdue</option>
                <option value="draft">Draft</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <Input
                type="month"
                value={invMonth}
                onChange={(e) => setInvMonth(e.target.value)}
                className="h-8 w-36 text-xs"
                aria-label="Filter by month"
              />
              <Input
                type="date"
                value={invFrom}
                onChange={(e) => setInvFrom(e.target.value)}
                className="h-8 w-32 text-xs"
                aria-label="From date"
              />
              <Input
                type="date"
                value={invTo}
                onChange={(e) => setInvTo(e.target.value)}
                className="h-8 w-32 text-xs"
                aria-label="To date"
              />
              {canExportBilling && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleExportInvoicesCsv}
                  className="h-8 text-xs"
                >
                  <Download className="mr-1 h-3.5 w-3.5" />
                  Export CSV
                </Button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted/20 text-xs font-medium text-muted-foreground">
                <tr>
                  <th className="py-3 px-5">Customer</th>
                  <th className="py-3 px-3">Invoice no.</th>
                  <th className="py-3 px-3">Issue date</th>
                  <th className="py-3 px-3">Due date</th>
                  <th className="py-3 px-3 text-right">Amount</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {invoices.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="py-10 text-center text-sm text-muted-foreground"
                    >
                      No invoices yet. Click &ldquo;+ New invoice&rdquo; to
                      create your first invoice.
                    </td>
                  </tr>
                ) : (
                  invoices.map((inv, idx) => {
                    const badge = STATUS_BADGE[inv.status];
                    const tone = AVATAR_TONES[idx % AVATAR_TONES.length];
                    return (
                      <tr
                        key={inv.id}
                        className="hover:bg-muted/20 transition-colors"
                      >
                        <td className="py-3.5 px-5">
                          <div className="flex items-center gap-3">
                            <span
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${tone}`}
                            >
                              {initials(inv.customer_name)}
                            </span>
                            <div className="min-w-0">
                              <p className="font-medium text-foreground truncate">
                                {inv.customer_name}
                              </p>
                              <p className="text-xs text-muted-foreground truncate">
                                {inv.customer_phone || inv.customer_email || "—"}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-3 font-medium text-foreground">
                          {inv.invoice_number}
                        </td>
                        <td className="py-3.5 px-3 text-muted-foreground">
                          {formatShortDate(inv.issue_date)}
                        </td>
                        <td className="py-3.5 px-3 text-muted-foreground">
                          {formatShortDate(inv.due_date)}
                        </td>
                        <td className="py-3.5 px-3 text-right font-semibold text-foreground">
                          {formatMoney(inv.grand_total, inv.currency)}
                        </td>
                        <td className="py-3.5 px-3">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.bg}`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
                            {badge.label}
                          </span>
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              title="View / Edit"
                              onClick={() => {
                                setEditingInvoice(inv);
                                setInvoiceModalOpen(true);
                              }}
                              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              {inv.status === "draft" ? (
                                <Pencil className="h-4 w-4" />
                              ) : (
                                <Eye className="h-4 w-4" />
                              )}
                            </button>
                            <a
                              href={`/api/billing/invoices/${inv.id}/pdf`}
                              title="Download PDF"
                              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <Download className="h-4 w-4" />
                            </a>
                            {canRecordPayment &&
                              inv.status !== "draft" &&
                              inv.status !== "cancelled" &&
                              inv.balance_due > 0 && (
                                <>
                                  <button
                                    type="button"
                                    title="Record Payment"
                                    onClick={() => setPaymentInvoice(inv)}
                                    className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-emerald-600"
                                  >
                                    <Wallet className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    title="Generate Razorpay Payment Link"
                                    onClick={() => void handleGeneratePaymentLink(inv)}
                                    className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-primary"
                                  >
                                    <Link2 className="h-4 w-4" />
                                  </button>
                                </>
                              )}
                            <button
                              type="button"
                              title="Duplicate"
                              onClick={() => {
                                setEditingInvoice({
                                  ...inv,
                                  id: "",
                                  invoice_number: "",
                                  status: "draft",
                                  amount_paid: 0,
                                  balance_due: inv.grand_total,
                                });
                                setInvoiceModalOpen(true);
                              }}
                              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <Copy className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              title="Share via WhatsApp"
                              onClick={() => setShareInvoice(inv)}
                              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-primary"
                            >
                              <Send className="h-4 w-4" />
                            </button>
                            {canEditInvoice && inv.status !== "cancelled" && (
                              <button
                                type="button"
                                title="Cancel / Void"
                                onClick={() => void handleCancelInvoice(inv)}
                                className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-destructive"
                              >
                                <Ban className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: SALARY SLIPS */}
      {tab === "salary_slips" && canPayroll && (
        <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-border">
            <h2 className="text-base font-semibold text-foreground">
              Salary Slips
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                placeholder="Search employee or slip #"
                value={slipSearch}
                onChange={(e) => setSlipSearch(e.target.value)}
                className="h-8 w-44 text-xs"
              />
              <select
                value={slipStatus}
                onChange={(e) => setSlipStatus(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="all">All statuses</option>
                <option value="draft">Draft</option>
                <option value="issued">Issued</option>
                <option value="paid">Paid</option>
                <option value="cancelled">Cancelled</option>
              </select>
              {canGenerateSlip && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setBulkModalOpen(true)}
                  className="h-8 text-xs"
                >
                  <Layers className="mr-1.5 h-3.5 w-3.5" />
                  Bulk Generate
                </Button>
              )}
              {(permissions.includes("payroll.export") || canExportBilling) && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleExportSlipsCsv}
                  className="h-8 text-xs"
                >
                  <Download className="mr-1 h-3.5 w-3.5" />
                  Export CSV
                </Button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted/20 text-xs font-medium text-muted-foreground">
                <tr>
                  <th className="py-3 px-5">Employee</th>
                  <th className="py-3 px-3">Slip no.</th>
                  <th className="py-3 px-3">Pay month</th>
                  <th className="py-3 px-3 text-right">Gross</th>
                  <th className="py-3 px-3 text-right">Deductions</th>
                  <th className="py-3 px-3 text-right">Net salary</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredSlips.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="py-10 text-center text-sm text-muted-foreground"
                    >
                      No salary slips generated yet.
                    </td>
                  </tr>
                ) : (
                  filteredSlips.map((slip) => {
                    const name = String(
                      slip.employee_snapshot?.full_name ?? "Employee",
                    );
                    const code = String(
                      slip.employee_snapshot?.employee_code ?? "",
                    );
                    const monthLabel = new Date(
                      slip.pay_year,
                      slip.pay_month - 1,
                      1,
                    ).toLocaleString("en-US", {
                      month: "short",
                      year: "numeric",
                    });
                    return (
                      <tr key={slip.id} className="hover:bg-muted/20">
                        <td className="py-3.5 px-5">
                          <button
                            type="button"
                            onClick={() =>
                              setEmployee360Target({
                                id: slip.employee_id,
                                full_name: name,
                                employee_code: code,
                              })
                            }
                            className="font-medium text-foreground hover:text-primary hover:underline text-left"
                          >
                            {name}
                          </button>
                          <p className="text-xs text-muted-foreground">{code}</p>
                        </td>
                        <td className="py-3.5 px-3 font-medium">
                          {slip.slip_number}
                        </td>
                        <td className="py-3.5 px-3 text-muted-foreground">
                          {monthLabel}
                        </td>
                        <td className="py-3.5 px-3 text-right">
                          {formatMoney(slip.gross_earnings, currency)}
                        </td>
                        <td className="py-3.5 px-3 text-right text-muted-foreground">
                          {formatMoney(slip.total_deductions, currency)}
                        </td>
                        <td className="py-3.5 px-3 text-right font-semibold">
                          {formatMoney(slip.net_pay, currency)}
                        </td>
                        <td className="py-3.5 px-3 capitalize text-xs space-y-1">
                          <span className="rounded-full bg-muted px-2.5 py-0.5 font-medium">
                            {slip.status}
                          </span>
                          {(() => {
                            const waStatus =
                              slip.whatsapp_delivery_status ?? "not_sent";
                            const tone =
                              waStatus === "delivered" || waStatus === "read"
                                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                : waStatus === "failed"
                                  ? "bg-red-500/10 text-red-700 dark:text-red-300"
                                  : waStatus === "not_sent"
                                    ? "bg-muted/70 text-muted-foreground"
                                    : "bg-amber-500/10 text-amber-700 dark:text-amber-300";
                            const label =
                              waStatus === "not_sent"
                                ? "Not Sent"
                                : waStatus.charAt(0).toUpperCase() +
                                  waStatus.slice(1);
                            return (
                              <button
                                type="button"
                                onClick={() => setDeliveryModalSlip(slip)}
                                title="Click to inspect WhatsApp delivery details"
                                className={`ml-1 rounded-full px-2 py-0.5 text-[10px] font-medium hover:opacity-80 ${tone}`}
                              >
                                WA: {label}
                              </button>
                            );
                          })()}
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          <div className="inline-flex items-center gap-1">
                            <a
                              href={`/api/payroll/salary-slips/${slip.id}/pdf`}
                              title="Download PDF"
                              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <Download className="h-4 w-4" />
                            </a>
                            {permissions.includes("payroll.share") &&
                              slip.status !== "draft" &&
                              slip.status !== "cancelled" && (
                                <button
                                  type="button"
                                  title={
                                    slip.whatsapp_delivery_status === "failed"
                                      ? "Retry WhatsApp Delivery"
                                      : "Send Salary Slip on WhatsApp"
                                  }
                                  onClick={() =>
                                    void handleSendSlipWhatsApp(
                                      slip,
                                      slip.whatsapp_delivery_status === "failed",
                                    )
                                  }
                                  className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-primary"
                                >
                                  <Send className="h-4 w-4" />
                                </button>
                              )}
                            {canGenerateSlip && slip.status === "issued" && (
                              <button
                                type="button"
                                title="Pay Salary via RazorpayX"
                                onClick={() => void handleRazorpayXPayout(slip)}
                                className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-primary"
                              >
                                <CreditCard className="h-4 w-4" />
                              </button>
                            )}
                            {canGenerateSlip && (
                              <button
                                type="button"
                                title="Duplicate for next month"
                                onClick={() => {
                                  const nextM =
                                    slip.pay_month === 12 ? 1 : slip.pay_month + 1;
                                  const nextY =
                                    slip.pay_month === 12
                                      ? slip.pay_year + 1
                                      : slip.pay_year;
                                  setEditingSlip({
                                    ...slip,
                                    id: undefined,
                                    pay_month: nextM,
                                    pay_year: nextY,
                                    status: "draft",
                                  });
                                  setSlipModalOpen(true);
                                }}
                                className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                              >
                                <Copy className="h-4 w-4" />
                              </button>
                            )}
                            {canGenerateSlip && slip.status === "issued" && (
                              <button
                                type="button"
                                title="Mark as Paid"
                                onClick={() => void handleMarkSlipPaid(slip)}
                                className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-emerald-600"
                              >
                                <Wallet className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: EMPLOYEES */}
      {tab === "employees" && canPayroll && (
        <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-border">
            <div>
              <h2 className="text-base font-semibold text-foreground">
                Employees
              </h2>
              <p className="text-xs text-muted-foreground">
                Employees do not require a CRM login or paid CRM seat.
              </p>
            </div>
            {canManageEmployees && (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setEditingEmployee(null);
                  setEmployeeModalOpen(true);
                }}
              >
                <UserPlus className="mr-1.5 h-4 w-4" />
                Add Employee
              </Button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted/20 text-xs font-medium text-muted-foreground">
                <tr>
                  <th className="py-3 px-5">Employee</th>
                  <th className="py-3 px-3">Employee ID</th>
                  <th className="py-3 px-3">Department</th>
                  <th className="py-3 px-3">Designation</th>
                  <th className="py-3 px-3 text-right">Monthly Salary</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {employees.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="py-10 text-center text-sm text-muted-foreground"
                    >
                      No employees added yet.
                    </td>
                  </tr>
                ) : (
                  employees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-muted/20">
                      <td className="py-3.5 px-5">
                        <button
                          type="button"
                          onClick={() => setEmployee360Target(emp)}
                          className="font-medium text-foreground hover:text-primary hover:underline text-left"
                        >
                          {emp.full_name}
                        </button>
                        <p className="text-xs text-muted-foreground">
                          {emp.bank_account_masked
                            ? `Bank ${emp.bank_account_masked}`
                            : emp.email || emp.phone || "—"}
                        </p>
                      </td>
                      <td className="py-3.5 px-3 font-medium">
                        {emp.employee_code}
                      </td>
                      <td className="py-3.5 px-3 text-muted-foreground">
                        {emp.department || "—"}
                      </td>
                      <td className="py-3.5 px-3 text-muted-foreground">
                        {emp.designation || "—"}
                      </td>
                      <td className="py-3.5 px-3 text-right font-semibold">
                        {formatMoney(emp.basic_salary, currency)}
                      </td>
                      <td className="py-3.5 px-3 capitalize text-xs">
                        <span
                          className={`rounded-full px-2.5 py-0.5 font-medium ${
                            emp.status === "active"
                              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {emp.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-5 text-right">
                        <div className="inline-flex items-center gap-1">
                          {canManageEmployees && (
                            <button
                              type="button"
                              title="Edit Employee"
                              onClick={() => {
                                setEditingEmployee(emp);
                                setEmployeeModalOpen(true);
                              }}
                              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                          )}
                          {canGenerateSlip && emp.status === "active" && (
                            <button
                              type="button"
                              title="Generate Salary Slip"
                              onClick={() => {
                                setEditingSlip({
                                  employee_id: emp.id,
                                  items: [
                                    {
                                      component_type: "earning",
                                      label: "Basic Salary",
                                      amount: Number(emp.basic_salary),
                                      is_recurring: true,
                                    },
                                  ],
                                });
                                setSlipModalOpen(true);
                              }}
                              className="p-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-primary"
                            >
                              <Wallet className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: PAYMENTS */}
      {tab === "payments" && canBilling && (
        <div className="space-y-6">
          <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <h2 className="text-base font-semibold text-foreground">
                Payments &amp; Refunds
              </h2>
              <span className="text-xs text-muted-foreground">
                {paymentsList.length} recorded payment(s)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted/20 text-xs font-medium text-muted-foreground">
                  <tr>
                    <th className="py-3 px-5">Invoice</th>
                    <th className="py-3 px-3">Date</th>
                    <th className="py-3 px-3">Method</th>
                    <th className="py-3 px-3">Reference</th>
                    <th className="py-3 px-3 text-right">Amount</th>
                    <th className="py-3 px-3">Refund</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {paymentsList.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-10 text-center text-sm text-muted-foreground"
                      >
                        No payments recorded yet.
                      </td>
                    </tr>
                  ) : (
                    paymentsList.map((p) => {
                      const cur = p.invoice?.currency || currency;
                      const refundable = Math.max(
                        0,
                        Number(p.amount) - Number(p.refund_amount ?? 0),
                      );
                      return (
                        <tr key={p.id} className="hover:bg-muted/20">
                          <td className="py-3 px-5">
                            <p className="font-medium text-foreground">
                              {p.invoice?.customer_name || "Customer"}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {p.invoice?.invoice_number || "—"}
                            </p>
                          </td>
                          <td className="py-3 px-3 text-muted-foreground">
                            {formatShortDate(p.payment_date)}
                          </td>
                          <td className="py-3 px-3 capitalize">
                            {p.payment_method.replace("_", " ")}
                          </td>
                          <td className="py-3 px-3 text-xs text-muted-foreground">
                            {p.razorpay_payment_id || p.reference || "—"}
                          </td>
                          <td className="py-3 px-3 text-right font-semibold">
                            {formatMoney(p.amount, cur)}
                          </td>
                          <td className="py-3 px-3 text-xs">
                            {p.refund_status ? (
                              <span className="rounded-full bg-amber-500/10 text-amber-700 px-2 py-0.5 font-medium capitalize">
                                {p.refund_status}:{" "}
                                {formatMoney(p.refund_amount ?? 0, cur)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="py-3 px-5 text-right">
                            {canRecordPayment && refundable > 0 && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  void handleRecordRefund(
                                    p.id,
                                    p.invoice_id,
                                    refundable,
                                  )
                                }
                                className="h-7 text-xs"
                              >
                                Record Refund
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {canPayroll && (
            <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden">
              <div className="px-5 py-4 border-b border-border flex items-center justify-between">
                <h2 className="text-base font-semibold text-foreground">
                  Salary Payments
                </h2>
                <span className="text-xs text-muted-foreground">
                  {
                    slips.filter(
                      (s) => s.status === "paid" || s.status === "issued",
                    ).length
                  }{" "}
                  issued/paid slip(s)
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-border bg-muted/20 text-xs font-medium text-muted-foreground">
                    <tr>
                      <th className="py-3 px-5">Employee</th>
                      <th className="py-3 px-3">Slip #</th>
                      <th className="py-3 px-3">Pay Month</th>
                      <th className="py-3 px-3">Method</th>
                      <th className="py-3 px-3">Payment Date</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-5 text-right">Net Pay</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {slips.filter(
                      (s) => s.status === "paid" || s.status === "issued",
                    ).length === 0 ? (
                      <tr>
                        <td
                          colSpan={7}
                          className="py-8 text-center text-sm text-muted-foreground"
                        >
                          No salary payments recorded yet.
                        </td>
                      </tr>
                    ) : (
                      slips
                        .filter(
                          (s) => s.status === "paid" || s.status === "issued",
                        )
                        .map((slip) => {
                          const empName = String(
                            slip.employee_snapshot?.full_name ?? "Employee",
                          );
                          const empCode = String(
                            slip.employee_snapshot?.employee_code ?? "",
                          );
                          return (
                            <tr key={slip.id} className="hover:bg-muted/20">
                              <td className="py-3 px-5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEmployee360Target({
                                      id: slip.employee_id,
                                      full_name: empName,
                                      employee_code: empCode,
                                    })
                                  }
                                  className="font-medium text-foreground hover:text-primary hover:underline text-left"
                                >
                                  {empName}
                                </button>
                                <p className="text-xs text-muted-foreground">
                                  {empCode}
                                </p>
                              </td>
                              <td className="py-3 px-3 font-medium">
                                {slip.slip_number}
                              </td>
                              <td className="py-3 px-3 text-muted-foreground">
                                {slip.pay_month}/{slip.pay_year}
                              </td>
                              <td className="py-3 px-3 capitalize">
                                {slip.payment_method.replace("_", " ")}
                              </td>
                              <td className="py-3 px-3 text-muted-foreground">
                                {slip.payment_date
                                  ? formatShortDate(slip.payment_date)
                                  : "—"}
                              </td>
                              <td className="py-3 px-3 capitalize text-xs">
                                {slip.status}
                              </td>
                              <td className="py-3 px-5 text-right font-semibold">
                                {formatMoney(slip.net_pay, currency)}
                              </td>
                            </tr>
                          );
                        })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {paymentLinksList.length > 0 && (
            <div className="rounded-xl border border-border bg-card shadow-xs overflow-hidden">
              <div className="px-5 py-3.5 border-b border-border">
                <h3 className="text-sm font-semibold text-foreground">
                  Razorpay Payment Links
                </h3>
              </div>
              <div className="divide-y divide-border text-xs">
                {paymentLinksList.map((lnk) => (
                  <div
                    key={lnk.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-5 py-3"
                  >
                    <div>
                      <p className="font-medium text-foreground">
                        {lnk.invoice?.invoice_number || "Invoice"} ·{" "}
                        {lnk.invoice?.customer_name || "Customer"}
                      </p>
                      <a
                        href={lnk.short_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-primary underline"
                      >
                        {lnk.short_url}
                      </a>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-semibold">
                        {formatMoney(lnk.amount, lnk.currency)}
                      </span>
                      <span className="rounded-full bg-muted px-2.5 py-0.5 capitalize">
                        {lnk.status.replace("_", " ")}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: SETTINGS (Branding, Payroll Automation & Razorpay) */}
      {tab === "settings" && canBilling && settings && branding && (
        <BrandingTab
          accountName={accountName}
          initialSettings={settings}
          initialBranding={branding}
          canEdit={canManageBranding}
          onSaved={() => void loadAll()}
        />
      )}

      {/* MODALS */}
      {invoiceModalOpen && branding && settings && (
        <InvoiceEditorModal
          open={invoiceModalOpen}
          onOpenChange={setInvoiceModalOpen}
          branding={branding}
          settings={settings}
          initialInvoice={editingInvoice}
          savedItems={savedItems}
          onSaved={() => void loadAll()}
          onOpenPayment={(inv) => setPaymentInvoice(inv)}
          onOpenShare={(inv) => setShareInvoice(inv)}
          onDuplicate={(inv) => {
            setEditingInvoice({
              ...inv,
              id: "",
              invoice_number: "",
              status: "draft",
            });
            setInvoiceModalOpen(true);
          }}
        />
      )}

      {paymentInvoice && (
        <RecordPaymentModal
          invoice={paymentInvoice}
          open={Boolean(paymentInvoice)}
          onOpenChange={(v) => {
            if (!v) setPaymentInvoice(null);
          }}
          onRecorded={() => void loadAll()}
        />
      )}

      {shareInvoice && (
        <WhatsAppShareInvoiceModal
          key={shareInvoice?.id ?? "closed"}
          invoice={shareInvoice}
          open={Boolean(shareInvoice)}
          onOpenChange={(v) => {
            if (!v) setShareInvoice(null);
          }}
        />
      )}

      {employeeModalOpen && (
        <EmployeeModal
          employee={editingEmployee}
          accountName={accountName}
          nextEmployeeCode={nextEmployeeCode}
          open={employeeModalOpen}
          onOpenChange={setEmployeeModalOpen}
          onSaved={() => void loadAll()}
        />
      )}

      {deliveryModalSlip && (
        <Dialog
          open={Boolean(deliveryModalSlip)}
          onOpenChange={(v) => {
            if (!v) setDeliveryModalSlip(null);
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                WhatsApp Delivery · {deliveryModalSlip.slip_number}
              </DialogTitle>
            </DialogHeader>
            {(() => {
              const d = deliveryModalSlip.latest_delivery;
              const st = deliveryModalSlip.whatsapp_delivery_status ?? "not_sent";
              const fmtTs = (v?: string | null) =>
                v ? new Date(v).toLocaleString("en-IN") : "—";
              return (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-1.5">
                    <p>
                      <span className="text-muted-foreground">Status: </span>
                      <strong className="capitalize">
                        {st.replace("_", " ")}
                      </strong>
                    </p>
                    <p>
                      <span className="text-muted-foreground">Template: </span>
                      <span>{d?.template_name || "Direct PDF (24h window)"}</span>
                    </p>
                    <p>
                      <span className="text-muted-foreground">Attempts: </span>
                      <span>{d?.attempt_count ?? 0}</span>
                    </p>
                    <p>
                      <span className="text-muted-foreground">Submitted: </span>
                      <span>{fmtTs(d?.submitted_at ?? d?.created_at)}</span>
                    </p>
                    <p>
                      <span className="text-muted-foreground">Sent: </span>
                      <span>{fmtTs(d?.sent_at)}</span>
                    </p>
                    <p>
                      <span className="text-muted-foreground">Delivered: </span>
                      <span>{fmtTs(d?.delivered_at)}</span>
                    </p>
                    <p>
                      <span className="text-muted-foreground">Read: </span>
                      <span>{fmtTs(d?.read_at)}</span>
                    </p>
                  </div>

                  {d?.error_message && (
                    <div className="rounded-lg border border-red-200 bg-red-500/10 p-3 text-red-700 dark:text-red-300 space-y-1">
                      <p className="font-semibold">
                        Failure Reason
                        {d.error_code ? ` (Meta Code ${d.error_code})` : ""}
                      </p>
                      <p>{d.error_message}</p>
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setDeliveryModalSlip(null)}
                    >
                      Close
                    </Button>
                    {permissions.includes("payroll.share") &&
                      deliveryModalSlip.status !== "draft" &&
                      deliveryModalSlip.status !== "cancelled" &&
                      st !== "delivered" &&
                      st !== "read" && (
                        <>
                          {st === "failed" || st === "not_sent" ? (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() =>
                                void handleSendSlipWhatsApp(
                                  deliveryModalSlip,
                                  st === "failed",
                                )
                              }
                            >
                              {st === "failed" ? "Retry Delivery" : "Send Now"}
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                void handleSendSlipWhatsApp(
                                  deliveryModalSlip,
                                  true,
                                  true,
                                )
                              }
                            >
                              Resend (Unconfirmed)
                            </Button>
                          )}
                        </>
                      )}
                  </div>
                </div>
              );
            })()}
          </DialogContent>
        </Dialog>
      )}

      {slipModalOpen && branding && settings && (
        <SalarySlipEditorModal
          open={slipModalOpen}
          onOpenChange={setSlipModalOpen}
          branding={branding}
          settings={settings}
          employees={employees}
          currency={currency}
          initialSlip={editingSlip}
          onSaved={() => void loadAll()}
        />
      )}

      {bulkModalOpen && (
        <BulkPayrollModal
          open={bulkModalOpen}
          onOpenChange={setBulkModalOpen}
          employees={employees}
          currency={currency}
          onGenerated={() => void loadAll()}
        />
      )}

      {employee360Target && (
        <Employee360Drawer
          employee={employee360Target}
          currency={currency}
          onClose={() => setEmployee360Target(null)}
          onEditEmployee={(employeeId) => {
            const found = employees.find((e) => e.id === employeeId);
            if (found) {
              setEditingEmployee(found);
              setEmployeeModalOpen(true);
            } else {
              toast.info("Open Employees tab to edit this employee.");
            }
          }}
          onGenerateSlip={(employeeId) => {
            setEditingSlip({ employee_id: employeeId });
            setSlipModalOpen(true);
          }}
          onViewSlip={(slip) => {
            setEditingSlip(slip);
            setSlipModalOpen(true);
          }}
        />
      )}
    </div>
  );
}
