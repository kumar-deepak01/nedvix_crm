"use client";

import { workforce } from "@/components/workforce/workforce";
import type {
  computeRangePayrollPreview,
  monthSummary,
} from "@/lib/workforce/month";
import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  calculateFlexibleSalary,
  calculateSalarySlipTotals,
  formatMoney,
} from "@/lib/billing/calculations";
import type {
  BillingSettings,
  BrandingSnapshot,
  PayrollEmployee,
  PayrollSalarySlip,
  SalaryComponentItem,
  SalaryType,
} from "@/lib/billing/types";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SalarySlipA4Preview } from "./document-preview";

export function SalarySlipEditorModal({
  open,
  onOpenChange,
  branding,
  settings,
  employees,
  currency,
  initialSlip,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branding: BrandingSnapshot;
  settings: BillingSettings;
  employees: PayrollEmployee[];
  currency: string;
  initialSlip?: Partial<PayrollSalarySlip> | null;
  onSaved: () => void;
}) {
  const now = new Date();
  const [mobileTab, setMobileTab] = useState<"editor" | "preview">("editor");
  const [simpleMode, setSimpleMode] = useState(true);
  const [employeeId, setEmployeeId] = useState(
    initialSlip?.employee_id ?? employees[0]?.id ?? "",
  );
  const [payMonth, setPayMonth] = useState(
    initialSlip?.pay_month ?? now.getMonth() + 1,
  );
  const [payYear, setPayYear] = useState(
    initialSlip?.pay_year ?? now.getFullYear(),
  );
  const [issueDate, setIssueDate] = useState(
    initialSlip?.issue_date ?? now.toISOString().slice(0, 10),
  );
  const todayIso = now.toISOString().slice(0, 10);
  const [periodMode, setPeriodMode] = useState<
    "full_month" | "up_to_date" | "custom_range"
  >(() => {
    if (initialSlip?.period_start && initialSlip?.period_end) return "custom_range";
    const cycle = settings.payroll_cycle_type ?? "monthly";
    if (cycle === "flexible") return "up_to_date";
    if (
      cycle === "weekly" ||
      cycle === "biweekly_15" ||
      cycle === "every_10_days"
    ) {
      return "custom_range";
    }
    return "full_month";
  });
  const [customStart, setCustomStart] = useState(() => {
    if (initialSlip?.period_start) return initialSlip.period_start;
    const cycle = settings.payroll_cycle_type ?? "monthly";
    const span =
      cycle === "weekly"
        ? 6
        : cycle === "biweekly_15"
          ? 14
          : cycle === "every_10_days"
            ? 9
            : 0;
    if (span > 0) {
      const d = new Date(now);
      d.setDate(d.getDate() - span);
      return d.toISOString().slice(0, 10);
    }
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  });
  const [customEnd, setCustomEnd] = useState(
    () => initialSlip?.period_end ?? todayIso,
  );
  const [rangePreview, setRangePreview] = useState<ReturnType<
    typeof computeRangePayrollPreview
  > | null>(null);
  const [workingDays, setWorkingDays] = useState(
    String(initialSlip?.working_days ?? 30),
  );
  const [paidDays, setPaidDays] = useState(String(initialSlip?.paid_days ?? 30));
  const [lwpDays, setLwpDays] = useState(String(initialSlip?.lwp_days ?? 0));

  const initialEmp = employees.find(
    (e) => e.id === (initialSlip?.employee_id ?? employees[0]?.id),
  );
  const [salaryType, setSalaryType] = useState<SalaryType>(
    initialSlip?.salary_type ?? initialEmp?.salary_type ?? "fixed_monthly",
  );
  const [rateUsed, setRateUsed] = useState(
    String(
      initialSlip?.rate_used ??
        initialEmp?.salary_rate ??
        initialEmp?.basic_salary ??
        0,
    ),
  );
  const [hoursWorked, setHoursWorked] = useState(
    String(initialSlip?.hours_worked ?? 0),
  );
  const [sessionsCount, setSessionsCount] = useState(
    String(initialSlip?.sessions_count ?? 0),
  );
  const [halfDays, setHalfDays] = useState(String(initialSlip?.half_days ?? 0));
  const [paidLeaveDays, setPaidLeaveDays] = useState(
    String(initialSlip?.paid_leave_days ?? 0),
  );
  const [overtimeAmount, setOvertimeAmount] = useState(
    String(initialSlip?.overtime_amount ?? 0),
  );
  const [commissionAmount, setCommissionAmount] = useState(
    String(initialSlip?.commission_amount ?? 0),
  );
  const [bonusAmount, setBonusAmount] = useState("0");
  const [advanceDeduction, setAdvanceDeduction] = useState(
    String(initialSlip?.advance_deduction ?? 0),
  );

  const selectedEmployee = useMemo(
    () => employees.find((e) => e.id === employeeId) ?? null,
    [employees, employeeId],
  );

  const [earnings, setEarnings] = useState<SalaryComponentItem[]>(() => {
    if (initialSlip?.items?.length) {
      return initialSlip.items
        .filter((i) => i.component_type === "earning")
        .map((i) => ({
          label: i.label,
          amount: Number(i.amount),
          is_recurring: i.is_recurring,
        }));
    }
    const emp = employees.find((e) => e.id === (initialSlip?.employee_id ?? employees[0]?.id));
    return [
      { label: "Basic Salary", amount: Number(emp?.basic_salary ?? 0), is_recurring: true },
      ...((emp?.default_earnings ?? []) as SalaryComponentItem[]),
    ];
  });

  const [deductions, setDeductions] = useState<SalaryComponentItem[]>(() => {
    if (initialSlip?.items?.length) {
      return initialSlip.items
        .filter((i) => i.component_type === "deduction")
        .map((i) => ({
          label: i.label,
          amount: Number(i.amount),
          is_recurring: i.is_recurring,
        }));
    }
    const emp = employees.find((e) => e.id === (initialSlip?.employee_id ?? employees[0]?.id));
    return (emp?.default_deductions ?? []) as SalaryComponentItem[];
  });

  const [saving, setSaving] = useState(false);

  const totals = useMemo(
    () => calculateSalarySlipTotals({ earnings, deductions }),
    [earnings, deductions],
  );

  const flexPreview = useMemo(
    () =>
      calculateFlexibleSalary({
        salary_type: salaryType,
        rate: Number(rateUsed) || 0,
        pay_month: payMonth,
        pay_year: payYear,
        proration_policy: settings.monthly_proration_policy ?? "calendar_days",
        working_days: Number(workingDays) || 30,
        paid_days: Number(paidDays) || 0,
        half_days: Number(halfDays) || 0,
        paid_leave_days: Number(paidLeaveDays) || 0,
        unpaid_leave_days: Number(lwpDays) || 0,
        hours_worked: Number(hoursWorked) || 0,
        sessions_count: Number(sessionsCount) || 0,
        overtime_amount: Number(overtimeAmount) || 0,
        commission_amount: Number(commissionAmount) || 0,
        bonus_amount: Number(bonusAmount) || 0,
        advance_deduction: Number(advanceDeduction) || 0,
      }),
    [
      salaryType,
      rateUsed,
      payMonth,
      payYear,
      settings.monthly_proration_policy,
      workingDays,
      paidDays,
      halfDays,
      paidLeaveDays,
      lwpDays,
      hoursWorked,
      sessionsCount,
      overtimeAmount,
      commissionAmount,
      bonusAmount,
      advanceDeduction,
    ],
  );

  const activePeriod = useMemo(() => {
    const mm = String(payMonth).padStart(2, "0");
    const monthStart = `${payYear}-${mm}-01`;
    const lastDay = new Date(payYear, payMonth, 0).getDate();
    const monthEnd = `${payYear}-${mm}-${String(lastDay).padStart(2, "0")}`;
    if (periodMode === "full_month") {
      return { from: monthStart, to: monthEnd };
    }
    if (periodMode === "up_to_date") {
      const clampedTo =
        todayIso >= monthStart && todayIso <= monthEnd ? todayIso : monthEnd;
      return { from: monthStart, to: clampedTo };
    }
    return { from: customStart || monthStart, to: customEnd || monthEnd };
  }, [payMonth, payYear, periodMode, todayIso, customStart, customEnd]);

  const [reading, setReading] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  async function importDays() {
    if (!selectedEmployee || reading) return;
    setReading(true);
    try {
      const m = payYear + "-" + String(payMonth).padStart(2, "0");
      const r = await workforce<
        ReturnType<typeof monthSummary> & {
          preview?: ReturnType<typeof computeRangePayrollPreview>;
        }
      >("calculate", {
        employee: employeeId,
        month: m,
        from: activePeriod.from,
        to: activePeriod.to,
      });
      if (r.preview) {
        setRangePreview(r.preview);
        if (r.preview.blocked) {
          throw Error(r.preview.blocked);
        }
        if (
          !window.confirm(
            `Use ${r.preview.paid_days} paid days (${r.preview.period_start} to ${r.preview.period_end}) and ${formatMoney(r.preview.base_earnings, currency)} base pay? Review changes before issuing.`,
          )
        ) {
          return;
        }
        setWorkingDays(String(r.preview.working_days));
        setPaidDays(String(r.preview.paid_days));
        setLwpDays("0");
        setHalfDays("0");
        setPaidLeaveDays("0");
        setHoursWorked(String(r.preview.payable_hours));
        setSessionsCount(String(r.preview.sessions_count));
        setRateUsed(String(r.preview.rate));
        setSalaryType(r.preview.salary_type);
        setEarnings([
          {
            label: "Attendance base",
            amount: r.preview.base_earnings,
            is_recurring: true,
          },
          ...(selectedEmployee.default_earnings ?? []),
        ]);
        setDeductions(selectedEmployee.default_deductions ?? []);
        setSource(
          JSON.stringify({
            employee: employeeId,
            from: r.preview.period_start,
            to: r.preview.period_end,
            base: r.preview.base_earnings,
            paid_days: r.preview.paid_days,
            working_days: r.preview.working_days,
            hours: r.preview.payable_hours,
            sessions: r.preview.sessions_count,
          }),
        );
        toast.success("Attendance period imported. Review earnings & deductions before issuing.");
        return;
      }
      if (r.blocked || r.base === null) throw Error(r.blocked || "Review attendance.");
      if (
        !window.confirm(
          "Use " +
            r.paid +
            " paid days and " +
            formatMoney(r.base, currency) +
            " base pay? Review changes before issuing.",
        )
      )
        return;
      setWorkingDays(String(r.working));
      setPaidDays(String(r.paid));
      setLwpDays("0");
      setHalfDays("0");
      setPaidLeaveDays("0");
      setHoursWorked(String(r.hours));
      setSessionsCount(String(r.sessions));
      setRateUsed(String(r.rate));
      setSalaryType(r.type);
      setEarnings([
        { label: "Attendance base", amount: r.base, is_recurring: true },
        ...(selectedEmployee.default_earnings ?? []),
      ]);
      setDeductions(selectedEmployee.default_deductions ?? []);
      setSource(JSON.stringify({ employee: employeeId, summary: r }));
      toast.success("Base imported. Review any bonuses and deductions.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Check attendance");
    } finally {
      setReading(false);
    }
  }

  function applyCalculatedSalary() {
    setEarnings([
      ...flexPreview.earnings,
      ...((selectedEmployee?.default_earnings ?? []) as SalaryComponentItem[]),
    ]);
    setDeductions([
      ...flexPreview.deductions,
      ...((selectedEmployee?.default_deductions ?? []) as SalaryComponentItem[]),
    ]);
    toast.success("Flexible salary calculation applied.");
  }

  async function handleSubmit(mode: "draft" | "issue") {
    if(reading)return;
    if (!employeeId) {
      toast.error("Select an employee.");
      return;
    }
    setSaving(true);
    try {
      const items = [
        ...earnings
          .filter((e) => e.label.trim())
          .map((e) => ({
            component_type: "earning" as const,
            label: e.label.trim(),
            amount: Math.max(0, Number(e.amount) || 0),
            is_recurring: e.is_recurring ?? true,
          })),
        ...deductions
          .filter((d) => d.label.trim())
          .map((d) => ({
            component_type: "deduction" as const,
            label: d.label.trim(),
            amount: Math.max(0, Number(d.amount) || 0),
            is_recurring: d.is_recurring ?? true,
          })),
      ];

      const res = await fetch("/api/payroll/salary-slips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotency_key: `slip:${employeeId}:${payMonth}:${payYear}:${Date.now()}`,
          employee_id: employeeId,
          attendance_review: source??undefined,
          pay_month: payMonth,
          pay_year: payYear,
          issue_date: issueDate,
          period_start: activePeriod.from,
          period_end: activePeriod.to,
          working_days: Number(workingDays) || 30,
          paid_days: Number(paidDays) || 0,
          lwp_days: Number(lwpDays) || 0,
          salary_type: salaryType,
          rate_used: Number(rateUsed) || 0,
          hours_worked: Number(hoursWorked) || 0,
          sessions_count: Number(sessionsCount) || 0,
          half_days: Number(halfDays) || 0,
          paid_leave_days: Number(paidLeaveDays) || 0,
          commission_amount: Number(commissionAmount) || 0,
          overtime_amount: Number(overtimeAmount) || 0,
          advance_deduction: Number(advanceDeduction) || 0,
          mode,
          payment_method: selectedEmployee?.payment_method ?? "bank_transfer",
          items,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to create salary slip");
      if (
        json.whatsapp_delivery?.status === "submitted" ||
        json.whatsapp_delivery?.status === "sent"
      ) {
        toast.success(
          "Salary slip generated and submitted to WhatsApp (awaiting delivery confirmation).",
        );
      } else if (json.whatsapp_delivery?.error) {
        toast.warning(
          `Salary slip generated, but WhatsApp delivery skipped/failed: ${json.whatsapp_delivery.error}`,
        );
      } else {
        toast.success(
          mode === "draft" ? "Salary slip saved as draft." : "Salary slip generated.",
        );
      }
      onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save salary slip");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[96vw] lg:max-w-6xl h-[90vh] flex flex-col p-0 overflow-hidden">
        <DialogHeader className="px-5 py-3.5 border-b border-border flex flex-row items-center justify-between">
          <DialogTitle className="text-base font-semibold">
            New Salary Slip
          </DialogTitle>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSimpleMode((v) => !v)}
              className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-muted"
            >
              {simpleMode ? "Show Advanced Fields" : "Simple Mode"}
            </button>
            <div className="flex lg:hidden rounded-lg border border-border p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMobileTab("editor")}
                className={`px-3 py-1 rounded-md font-medium ${
                  mobileTab === "editor"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground"
                }`}
              >
                Editor
              </button>
              <button
                type="button"
                onClick={() => setMobileTab("preview")}
                className={`px-3 py-1 rounded-md font-medium ${
                  mobileTab === "preview"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground"
                }`}
              >
                Preview
              </button>
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          <div
            className={`lg:w-[45%] border-r border-border overflow-y-auto p-5 space-y-4 ${
              mobileTab === "preview" ? "hidden lg:block" : "block"
            }`}
          >
            <div className="space-y-1">
              <Label className="text-xs">Employee *</Label>
              <select
                value={employeeId}
                onChange={(e) => {
                  const id = e.target.value;
                  setEmployeeId(id);
                  const emp = employees.find((x) => x.id === id);
                  if (emp) {
                    setSalaryType(emp.salary_type ?? "fixed_monthly");
                    setRateUsed(String(emp.salary_rate ?? emp.basic_salary ?? 0));
                    setEarnings([
                      {
                        label: "Basic Salary",
                        amount: Number(emp.basic_salary),
                        is_recurring: true,
                      },
                      ...(emp.default_earnings ?? []),
                    ]);
                    setDeductions(emp.default_deductions ?? []);
                  }
                }}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="">Select employee...</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.full_name} ({emp.employee_code})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Month</Label>
                <select
                  value={payMonth}
                  onChange={(e) => setPayMonth(Number(e.target.value))}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                    <option key={m} value={m}>
                      {new Date(2026, m - 1, 1).toLocaleString("en-US", {
                        month: "long",
                      })}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Year</Label>
                <Input
                  type="number"
                  value={payYear}
                  onChange={(e) => setPayYear(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Issue Date</Label>
                <Input
                  type="date"
                  value={issueDate}
                  onChange={(e) => setIssueDate(e.target.value)}
                />
              </div>
            </div>

            <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs font-semibold">Calculation Period</Label>
                <span className="text-[11px] text-muted-foreground">
                  {activePeriod.from} → {activePeriod.to}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ["full_month", "Full Month"],
                    ["up_to_date", "Up to Current Date"],
                    ["custom_range", "Custom Range"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setPeriodMode(key);
                      setSource(null);
                      setRangePreview(null);
                    }}
                    className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition ${
                      periodMode === key
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {periodMode === "custom_range" && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div className="space-y-1">
                    <Label className="text-[11px]">From Date</Label>
                    <Input
                      type="date"
                      value={customStart}
                      onChange={(e) => {
                        setCustomStart(e.target.value);
                        setSource(null);
                        setRangePreview(null);
                      }}
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">To Date</Label>
                    <Input
                      type="date"
                      value={customEnd}
                      onChange={(e) => {
                        setCustomEnd(e.target.value);
                        setSource(null);
                        setRangePreview(null);
                      }}
                      className="h-8 text-xs"
                    />
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-2 items-center pt-1">
                <Button
                  type="button"
                  variant="outline"
                  disabled={reading || !employeeId || saving}
                  onClick={() => void importDays()}
                >
                  {reading ? "Loading..." : "Use attendance"}
                </Button>
                {source && (
                  <small className="text-[11px] text-muted-foreground">
                    Attendance imported for {activePeriod.from} → {activePeriod.to}. Re-import if you change dates or employee.
                  </small>
                )}
              </div>
              {rangePreview && (
                <div className="rounded-md border border-border bg-background p-2.5 text-[11px] space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-foreground">
                    <span>
                      Preview: {rangePreview.period_start} → {rangePreview.period_end}
                    </span>
                    <span className="text-primary">
                      Eligible: {formatMoney(rangePreview.base_earnings, currency)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-muted-foreground">
                    <span>Eligible days: {rangePreview.eligible_dates.length}</span>
                    <span>Paid days: {rangePreview.paid_days}</span>
                    <span>Actual: {rangePreview.actual_hours}h</span>
                    <span>Payable: {rangePreview.payable_hours}h</span>
                  </div>
                  {rangePreview.finalized_slips.length > 0 && (
                    <div className="border-t border-border/60 pt-1.5 space-y-1 text-muted-foreground">
                      <div className="flex flex-wrap justify-between gap-2">
                        <span>
                          Previously finalized: {rangePreview.finalized_slips.length} slip(s) · Excluded:{" "}
                          {formatMoney(rangePreview.excluded_earnings, currency)}
                        </span>
                        <span>
                          Paid so far: {formatMoney(rangePreview.previously_paid_total, currency)}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {rangePreview.finalized_slips.map((fs) => (
                          <span
                            key={fs.id}
                            className="rounded bg-muted px-1.5 py-0.5 text-[10px]"
                          >
                            {fs.slip_number} ({fs.period_start ?? "legacy"}→{fs.period_end ?? "month"} · {formatMoney(fs.net_pay, currency)} · {fs.status})
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {rangePreview.unpaid_gaps.length > 0 && (
                    <div className="rounded bg-amber-500/10 px-2 py-1 text-amber-800 dark:text-amber-200">
                      Unpaid coverage gaps detected:{" "}
                      {rangePreview.unpaid_gaps.map((g) => `${g.from} → ${g.to}`).join(", ")}
                    </div>
                  )}
                  {rangePreview.blocked && (
                    <div className="rounded bg-destructive/10 px-2 py-1 text-destructive">
                      {rangePreview.blocked}
                    </div>
                  )}
                </div>
              )}
            </div>
            {/* Flexible Salary Calculator */}
            <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">
                  Flexible Salary Calculator
                </Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={applyCalculatedSalary}
                  className="h-7 text-[11px]"
                >
                  Apply ({formatMoney(flexPreview.net_pay, currency)})
                </Button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div className="space-y-1">
                  <Label className="text-[11px]">Salary Type</Label>
                  <select
                    value={salaryType}
                    onChange={(e) => setSalaryType(e.target.value as SalaryType)}
                    className="h-8 w-full rounded-md border border-input bg-background px-1.5 text-xs"
                  >
                    <option value="fixed_monthly">Fixed Monthly</option>
                    <option value="daily">Daily Wages</option>
                    <option value="hourly">Hourly</option>
                    <option value="per_session">Per Session</option>
                    <option value="internship_stipend">Stipend</option>
                    <option value="commission">Commission</option>
                    <option value="fixed_plus_commission">Fixed + Comm.</option>
                    <option value="custom">Custom</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px]">Rate / Base</Label>
                  <Input
                    type="number"
                    min={0}
                    value={rateUsed}
                    onChange={(e) => setRateUsed(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
                {(salaryType === "hourly" || salaryType === "per_session") && (
                  <div className="space-y-1">
                    <Label className="text-[11px]">
                      {salaryType === "hourly" ? "Hours Worked" : "Sessions Count"}
                    </Label>
                    <Input
                      type="number"
                      min={0}
                      value={salaryType === "hourly" ? hoursWorked : sessionsCount}
                      onChange={(e) =>
                        salaryType === "hourly"
                          ? setHoursWorked(e.target.value)
                          : setSessionsCount(e.target.value)
                      }
                      className="h-8 text-xs"
                    />
                  </div>
                )}
                {(salaryType === "commission" ||
                  salaryType === "fixed_plus_commission") && (
                  <div className="space-y-1">
                    <Label className="text-[11px]">Commission</Label>
                    <Input
                      type="number"
                      min={0}
                      value={commissionAmount}
                      onChange={(e) => setCommissionAmount(e.target.value)}
                      className="h-8 text-xs"
                    />
                  </div>
                )}
                <div className="space-y-1">
                  <Label className="text-[11px]">Paid Days</Label>
                  <Input
                    type="number"
                    min={0}
                    value={paidDays}
                    onChange={(e) => setPaidDays(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px]">Overtime</Label>
                  <Input
                    type="number"
                    min={0}
                    value={overtimeAmount}
                    onChange={(e) => setOvertimeAmount(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px]">Bonus / Incentive</Label>
                  <Input
                    type="number"
                    min={0}
                    value={bonusAmount}
                    onChange={(e) => setBonusAmount(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-[11px]">Advance Ded.</Label>
                  <Input
                    type="number"
                    min={0}
                    value={advanceDeduction}
                    onChange={(e) => setAdvanceDeduction(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
              </div>
              {!simpleMode && (
                <div className="grid grid-cols-4 gap-2 pt-1">
                  <div className="space-y-1">
                    <Label className="text-[10px]">Working Days</Label>
                    <Input
                      type="number"
                      value={workingDays}
                      onChange={(e) => setWorkingDays(e.target.value)}
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[10px]">Half Days</Label>
                    <Input
                      type="number"
                      value={halfDays}
                      onChange={(e) => setHalfDays(e.target.value)}
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[10px]">Paid Leave</Label>
                    <Input
                      type="number"
                      value={paidLeaveDays}
                      onChange={(e) => setPaidLeaveDays(e.target.value)}
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[10px]">LWP Days</Label>
                    <Input
                      type="number"
                      value={lwpDays}
                      onChange={(e) => setLwpDays(e.target.value)}
                      className="h-7 text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Earnings */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Earnings</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setEarnings((p) => [
                      ...p,
                      { label: "Allowance", amount: 0, is_recurring: true },
                    ])
                  }
                  className="h-7 text-xs"
                >
                  <Plus className="mr-1 h-3 w-3" /> Add Earning
                </Button>
              </div>
              {earnings.map((item, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    value={item.label}
                    onChange={(e) => {
                      const next = [...earnings];
                      next[idx] = { ...next[idx], label: e.target.value };
                      setEarnings(next);
                    }}
                    className="h-8 text-xs"
                  />
                  <Input
                    type="number"
                    min={0}
                    value={item.amount}
                    onChange={(e) => {
                      const next = [...earnings];
                      next[idx] = {
                        ...next[idx],
                        amount: Number(e.target.value) || 0,
                      };
                      setEarnings(next);
                    }}
                    className="h-8 w-28 text-xs"
                  />
                  {earnings.length > 1 && (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      onClick={() =>
                        setEarnings((p) => p.filter((_, i) => i !== idx))
                      }
                      className="h-8 w-8"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>

            {/* Deductions */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Deductions (Optional)</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setDeductions((p) => [
                      ...p,
                      { label: "Deduction", amount: 0, is_recurring: true },
                    ])
                  }
                  className="h-7 text-xs"
                >
                  <Plus className="mr-1 h-3 w-3" /> Add Deduction
                </Button>
              </div>
              {deductions.map((item, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    value={item.label}
                    onChange={(e) => {
                      const next = [...deductions];
                      next[idx] = { ...next[idx], label: e.target.value };
                      setDeductions(next);
                    }}
                    className="h-8 text-xs"
                  />
                  <Input
                    type="number"
                    min={0}
                    value={item.amount}
                    onChange={(e) => {
                      const next = [...deductions];
                      next[idx] = {
                        ...next[idx],
                        amount: Number(e.target.value) || 0,
                      };
                      setDeductions(next);
                    }}
                    className="h-8 w-28 text-xs"
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() =>
                      setDeductions((p) => p.filter((_, i) => i !== idx))
                    }
                    className="h-8 w-8"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <div
            className={`lg:w-[55%] bg-muted/40 overflow-y-auto p-4 sm:p-6 ${
              mobileTab === "editor" ? "hidden lg:block" : "block"
            }`}
          >
            <SalarySlipA4Preview
              branding={branding}
              slipNumber={`${settings.salary_slip_prefix}${settings.salary_slip_next_seq}`}
              payMonth={payMonth}
              payYear={payYear}
              issueDate={issueDate}
              currency={currency}
              employeeName={selectedEmployee?.full_name ?? ""}
              employeeCode={selectedEmployee?.employee_code ?? ""}
              designation={selectedEmployee?.designation ?? ""}
              department={selectedEmployee?.department ?? ""}
              workingDays={Number(workingDays) || 30}
              paidDays={Number(paidDays) || 30}
              lwpDays={Number(lwpDays) || 0}
              earnings={earnings}
              deductions={deductions}
              grossEarnings={totals.gross_earnings}
              totalDeductions={totals.total_deductions}
              netPay={totals.net_pay}
            />
          </div>
        </div>

        <div className="border-t border-border bg-card px-5 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold">
            Net Pay:{" "}
            <span className="text-primary">
              {formatMoney(totals.net_pay, currency)}
            </span>
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => void handleSubmit("draft")}
            >
              Save Draft
            </Button>
            <Button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmit("issue")}
            >
              {saving ? "Generating..." : "Generate Salary Slip"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
