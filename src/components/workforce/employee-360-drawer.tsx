"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Download,
  Eye,
  EyeOff,
  FileText,
  Pencil,
  Plus,
  CheckCircle2,
  XCircle,
  Clock,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMoney } from "@/lib/billing/calculations";
import type {
  MonthlyProrationPolicy,
  PayrollSalarySlip,
} from "@/lib/billing/types";
import {
  calculateSlotHourlyEarnings,
  computeDailyEarningsSummary,
  computeMonthlyEarningsBreakdown,
  enumerateDatesDesc,
  period,
  resolveDateRangePreset,
  sessionActualSeconds,
  sessionPayableSeconds,
  type DateRangePreset,
  type Day,
  type EmployeeProfileData,
  type Pay,
  type WorkingSession,
  type WorkReport,
} from "@/lib/workforce/month";

export type Employee360Seed = {
  id: string;
  full_name: string;
  employee_code?: string;
  designation?: string | null;
  department?: string | null;
  status?: string | null;
  joining_date?: string | null;
};

type AdminHistoryResponse = {
  employee: Pay & {
    department?: string | null;
    status?: string | null;
    updated_at?: string | null;
  };
  can_view_salary: boolean;
  can_manage_employees?: boolean;
  can_generate_slip?: boolean;
  timezone: string;
  today: string;
  weekly_off: number;
  proration_policy: MonthlyProrationPolicy;
  portal: {
    active: boolean;
    attendance_mode: "single" | "multiple";
    work_reports_enabled: boolean;
    slot_based_enabled: boolean;
    slot_duration_minutes: number;
    grace_period_minutes: number;
    auto_checkout_enabled: boolean;
    require_work_topic: boolean;
  } | null;
  days: Day[];
  sessions: WorkingSession[];
  work_reports: WorkReport[];
  active_session: WorkingSession | null;
  monthly_slips?: Array<{
    id: string;
    slip_number: string;
    pay_month: number;
    pay_year: number;
    issue_date: string;
    gross_earnings: number;
    total_deductions: number;
    net_pay: number;
    status: string;
    payment_date: string | null;
  }>;
};

type TabKey =
  | "overview"
  | "attendance"
  | "reports"
  | "earnings"
  | "slips"
  | "profile";

const MARK_LABELS: Record<string, string> = {
  present: "Present",
  absent: "Absent",
  half: "Half Day",
  leave: "Paid Leave",
  unpaid: "Unpaid Leave",
  off: "Weekly Off",
  pending: "Pending",
};

const PRESETS: ReadonlyArray<readonly [DateRangePreset, string]> = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["this_week", "This Week"],
  ["this_month", "This Month"],
  ["last_month", "Last Month"],
  ["custom", "Custom"],
];

async function postWorkforce<T>(
  op: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch("/api/workforce", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op, ...body }),
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function fmtClock(iso: string | null | undefined, tz: string) {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("en-IN", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtDateTime(iso: string | null | undefined, tz: string) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: tz,
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function Employee360Drawer({
  employee,
  currency = "INR",
  onClose,
  onEditEmployee,
  onGenerateSlip,
  onViewSlip,
  onAttendanceChanged,
}: {
  employee: Employee360Seed | null;
  currency?: string;
  onClose: () => void;
  onEditEmployee?: (employeeId: string) => void;
  onGenerateSlip?: (employeeId: string) => void;
  onViewSlip?: (slip: PayrollSalarySlip) => void;
  onAttendanceChanged?: () => void;
}) {
  const [tab, setTab] = useState<TabKey>("overview");
  const [preset, setPreset] = useState<DateRangePreset>("today");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [expandedDate, setExpandedDate] = useState<string | null>(null);

  const [data, setData] = useState<AdminHistoryResponse | null>(null);
  const [rangeCache, setRangeCache] = useState<
    Record<string, AdminHistoryResponse>
  >({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Lazy-loaded Salary & Payments
  const [slipsState, setSlipsState] = useState<{
    items: PayrollSalarySlip[];
    hasMore: boolean;
    loaded: boolean;
    loading: boolean;
  }>({ items: [], hasMore: false, loaded: false, loading: false });

  // Lazy-loaded Profile (in-memory only)
  const [profileState, setProfileState] = useState<{
    data: EmployeeProfileData | null;
    revealed: EmployeeProfileData | null;
    loading: boolean;
    loaded: boolean;
  }>({ data: null, revealed: null, loading: false, loaded: false });

  // HR correction controls
  const [correctDate, setCorrectDate] = useState("");
  const [correctMark, setCorrectMark] = useState<Day["mark"]>("present");
  const [correctHours, setCorrectHours] = useState("");
  const [correctSessions, setCorrectSessions] = useState("");
  const [correctReason, setCorrectReason] = useState("");
  const [addSlotTopic, setAddSlotTopic] = useState("");
  const [addSlotIn, setAddSlotIn] = useState("09:00");
  const [addSlotOut, setAddSlotOut] = useState("10:30");
  const [addSlotReason, setAddSlotReason] = useState("");
  const [mutating, setMutating] = useState(false);

  const histAbortRef = useRef<AbortController | null>(null);
  const slipsAbortRef = useRef<AbortController | null>(null);
  const profileAbortRef = useRef<AbortController | null>(null);

  const empId = employee?.id ?? null;

  // Reset all employee-specific state immediately on close or employee switch
  useEffect(() => {
    histAbortRef.current?.abort();
    slipsAbortRef.current?.abort();
    profileAbortRef.current?.abort();
    setTab("overview");
    setPreset("today");
    setCustomFrom("");
    setCustomTo("");
    setExpandedDate(null);
    setData(null);
    setRangeCache({});
    setError("");
    setNotice("");
    setSlipsState({ items: [], hasMore: false, loaded: false, loading: false });
    setProfileState({
      data: null,
      revealed: null,
      loading: false,
      loaded: false,
    });
    setCorrectReason("");
    setAddSlotTopic("");
    setAddSlotReason("");

    if (!empId) return;

    const ac = new AbortController();
    histAbortRef.current = ac;
    setLoading(true);
    const approxToday = new Intl.DateTimeFormat("sv-SE").format(new Date());
    postWorkforce<AdminHistoryResponse>(
      "history",
      { employee: empId, from: approxToday, to: approxToday },
      ac.signal,
    )
      .then((res) => {
        if (ac.signal.aborted) return;
        const resolved = resolveDateRangePreset("today", res.today);
        const key = `${empId}:${resolved.from}:${resolved.to}`;
        setData(res);
        setRangeCache({ [key]: res });
        setCustomFrom(res.today.slice(0, 7) + "-01");
        setCustomTo(res.today);
        setCorrectDate(res.today);
      })
      .catch((e) => {
        if (!ac.signal.aborted) {
          setError(e instanceof Error ? e.message : "Unable to load employee");
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });

    return () => {
      ac.abort();
      slipsAbortRef.current?.abort();
      profileAbortRef.current?.abort();
    };
  }, [empId]);

  const activeRange = useMemo(() => {
    if (!data) return { from: "", to: "" };
    if (preset === "custom") return { from: customFrom, to: customTo };
    return resolveDateRangePreset(preset, data.today);
  }, [data, preset, customFrom, customTo]);

  const activeKey =
    empId && activeRange.from && activeRange.to
      ? `${empId}:${activeRange.from}:${activeRange.to}`
      : "";

  // Fetch bounded range when preset/custom range changes and is not cached
  useEffect(() => {
    if (
      !empId ||
      !data ||
      !activeRange.from ||
      !activeRange.to ||
      activeRange.from > activeRange.to
    ) {
      return;
    }
    if (rangeCache[activeKey]) {
      setData(rangeCache[activeKey]);
      return;
    }
    histAbortRef.current?.abort();
    const ac = new AbortController();
    histAbortRef.current = ac;
    setLoading(true);
    setError("");
    postWorkforce<AdminHistoryResponse>(
      "history",
      { employee: empId, from: activeRange.from, to: activeRange.to },
      ac.signal,
    )
      .then((res) => {
        if (ac.signal.aborted) return;
        setRangeCache((prev) => ({ ...prev, [activeKey]: res }));
        setData(res);
      })
      .catch((e) => {
        if (!ac.signal.aborted) {
          setError(e instanceof Error ? e.message : "Unable to load range");
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [empId, data, activeRange.from, activeRange.to, activeKey, rangeCache]);

  // Lazy-load Salary & Payments
  useEffect(() => {
    if (
      !empId ||
      !data?.can_view_salary ||
      tab !== "slips" ||
      slipsState.loaded ||
      slipsState.loading
    ) {
      return;
    }
    slipsAbortRef.current?.abort();
    const ac = new AbortController();
    slipsAbortRef.current = ac;
    setSlipsState((prev) => ({ ...prev, loading: true }));
    postWorkforce<{ slips: PayrollSalarySlip[]; has_more: boolean }>(
      "admin_slips",
      { employee: empId, limit: 12, offset: 0 },
      ac.signal,
    )
      .then((res) => {
        if (ac.signal.aborted) return;
        setSlipsState({
          items: res.slips,
          hasMore: res.has_more,
          loaded: true,
          loading: false,
        });
      })
      .catch((e) => {
        if (!ac.signal.aborted) {
          setSlipsState((prev) => ({ ...prev, loading: false }));
          setError(e instanceof Error ? e.message : "Unable to load slips");
        }
      });
    return () => ac.abort();
  }, [empId, data?.can_view_salary, tab, slipsState.loaded, slipsState.loading]);

  // Lazy-load Profile (masked by default)
  useEffect(() => {
    if (
      !empId ||
      !data?.can_view_salary ||
      tab !== "profile" ||
      profileState.loaded ||
      profileState.loading
    ) {
      return;
    }
    profileAbortRef.current?.abort();
    const ac = new AbortController();
    profileAbortRef.current = ac;
    setProfileState((prev) => ({ ...prev, loading: true }));
    postWorkforce<{ profile: EmployeeProfileData }>(
      "admin_profile",
      { employee: empId, reveal: false },
      ac.signal,
    )
      .then((res) => {
        if (ac.signal.aborted) return;
        setProfileState({
          data: res.profile,
          revealed: null,
          loading: false,
          loaded: true,
        });
      })
      .catch((e) => {
        if (!ac.signal.aborted) {
          setProfileState((prev) => ({ ...prev, loading: false }));
          setError(e instanceof Error ? e.message : "Unable to load profile");
        }
      });
    return () => ac.abort();
  }, [
    empId,
    data?.can_view_salary,
    tab,
    profileState.loaded,
    profileState.loading,
  ]);

  if (!employee) return null;

  const canViewSalary = data?.can_view_salary ?? false;
  const visibleTabs: ReadonlyArray<readonly [TabKey, string]> = canViewSalary
    ? [
        ["overview", "Overview"],
        ["attendance", "Attendance"],
        ["reports", "Work Reports"],
        ["earnings", "Earnings"],
        ["slips", "Salary & Payments"],
        ["profile", "Profile"],
      ]
    : [
        ["overview", "Overview"],
        ["attendance", "Attendance"],
        ["reports", "Work Reports"],
      ];

  const empInfo = data?.employee;
  const tz = data?.timezone ?? "Asia/Kolkata";
  const datesInRange =
    activeRange.from && activeRange.to && activeRange.from <= activeRange.to
      ? enumerateDatesDesc(activeRange.from, activeRange.to)
      : [];
  const monthStr = (activeRange.to || data?.today || "2026-01-01").slice(0, 7);
  const monthLen = period(monthStr).length;

  const periodStats = (() => {
    if (!data) {
      return {
        present: 0,
        absent: 0,
        leave: 0,
        off: 0,
        slots: 0,
        actualHours: 0,
        payableHours: 0,
        estimatedEarnings: 0,
        reportsCount: 0,
      };
    }
    let present = 0;
    let absent = 0;
    let leave = 0;
    let off = 0;
    let slots = 0;
    let actualSec = 0;
    let payableSec = 0;
    let est = 0;
    for (const dt of datesInRange) {
      const dayRow = data.days.find((d) => d.work_date === dt);
      const dSess = data.sessions.filter(
        (s) => s.work_date === dt && s.status !== "cancelled",
      );
      const daily = computeDailyEarningsSummary({
        date: dt,
        day: dayRow,
        daySessions: dSess,
        emp: data.employee,
        weekOff: data.weekly_off ?? 0,
        policy: data.proration_policy ?? "calendar_days",
        monthWorkingDays: Math.max(1, monthLen - 4),
        monthLength: monthLen,
      });
      if (daily.status === "present" || daily.status === "half") present += 1;
      else if (daily.status === "absent") absent += 1;
      else if (daily.status === "leave" || daily.status === "unpaid")
        leave += 1;
      else if (daily.status === "off") off += 1;
      slots += daily.completed_slots;
      for (const s of dSess) {
        if (s.status === "completed") {
          actualSec += sessionActualSeconds(s);
          payableSec += sessionPayableSeconds(s);
        }
      }
      if (canViewSalary) est += daily.estimated_earnings;
    }
    return {
      present,
      absent,
      leave,
      off,
      slots,
      actualHours: Number((actualSec / 3600).toFixed(2)),
      payableHours: Number((payableSec / 3600).toFixed(2)),
      estimatedEarnings: Number(est.toFixed(2)),
      reportsCount: data.work_reports.length,
    };
  })();

  const monthlySummary =
    data && canViewSalary
      ? computeMonthlyEarningsBreakdown({
          month: (data.today || "2026-01-01").slice(0, 7),
          weekOff: data.weekly_off ?? 0,
          emp: data.employee,
          days: data.days,
          policy: data.proration_policy ?? "calendar_days",
          sessions: data.sessions,
          slips: (data.monthly_slips ?? []).map((s) => ({
            id: s.id,
            pay_month: s.pay_month,
            pay_year: s.pay_year,
            net_pay: Number(s.net_pay),
            status: s.status,
            slip_number: s.slip_number,
          })),
        })
      : null;

  async function refreshCurrentRange() {
    if (!empId || !activeRange.from || !activeRange.to) return;
    setLoading(true);
    try {
      const res = await postWorkforce<AdminHistoryResponse>("history", {
        employee: empId,
        from: activeRange.from,
        to: activeRange.to,
      });
      setRangeCache({ [`${empId}:${activeRange.from}:${activeRange.to}`]: res });
      setData(res);
      onAttendanceChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleMarkAttendance(e: React.FormEvent) {
    e.preventDefault();
    if (!empId || !correctDate || !correctReason.trim()) {
      setError("Correction reason is required.");
      return;
    }
    const existing = data?.days.find((d) => d.work_date === correctDate);
    setMutating(true);
    setError("");
    setNotice("");
    try {
      await postWorkforce("save", {
        date: correctDate,
        changes: [
          {
            employee_id: empId,
            mark: correctMark,
            hours: correctHours === "" ? null : Number(correctHours),
            sessions: correctSessions === "" ? null : Number(correctSessions),
            revision: existing?.revision ?? 0,
            reason: correctReason.trim(),
          },
        ],
      });
      setNotice("Attendance updated.");
      setCorrectReason("");
      await refreshCurrentRange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save attendance");
    } finally {
      setMutating(false);
    }
  }

  async function handleAdminSession(
    action: "add" | "close" | "cancel",
    opts: {
      date: string;
      sessionId?: string;
      clockIn?: string;
      clockOut?: string;
      reason: string;
      workTopic?: string;
    },
  ) {
    if (!empId) return;
    setMutating(true);
    setError("");
    setNotice("");
    try {
      await postWorkforce("session_admin", {
        employee: empId,
        action,
        date: opts.date,
        session_id: opts.sessionId,
        clock_in: opts.clockIn,
        clock_out: opts.clockOut,
        reason: opts.reason,
        work_topic: opts.workTopic,
      });
      setNotice(
        action === "add"
          ? "Missed session added."
          : action === "close"
            ? "Active session closed."
            : "Session cancelled.",
      );
      if (action === "add") {
        setAddSlotTopic("");
        setAddSlotReason("");
      }
      await refreshCurrentRange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Session update failed");
    } finally {
      setMutating(false);
    }
  }

  async function handleLoadMoreSlips() {
    if (!empId || slipsState.loading || !slipsState.hasMore) return;
    setSlipsState((prev) => ({ ...prev, loading: true }));
    try {
      const res = await postWorkforce<{
        slips: PayrollSalarySlip[];
        has_more: boolean;
      }>("admin_slips", {
        employee: empId,
        limit: 12,
        offset: slipsState.items.length,
      });
      setSlipsState((prev) => ({
        items: [...prev.items, ...res.slips],
        hasMore: res.has_more,
        loaded: true,
        loading: false,
      }));
    } catch (err) {
      setSlipsState((prev) => ({ ...prev, loading: false }));
      setError(err instanceof Error ? err.message : "Failed to load more slips");
    }
  }

  async function handleMarkSlipPaid(slip: PayrollSalarySlip) {
    const reference = prompt(
      `Enter payment reference for ${slip.slip_number} (optional):`,
      slip.payment_reference ?? "",
    );
    if (reference === null) return;
    setMutating(true);
    setError("");
    try {
      const res = await fetch(`/api/payroll/salary-slips/${slip.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "mark_paid",
          payment_date: new Date().toISOString().slice(0, 10),
          payment_reference: reference.trim() || undefined,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        slip?: PayrollSalarySlip;
      };
      if (!res.ok) throw new Error(json.error || "Failed to mark slip paid");
      setSlipsState((prev) => ({
        ...prev,
        items: prev.items.map((s) =>
          s.id === slip.id ? { ...s, ...(json.slip ?? { status: "paid" }) } : s,
        ),
      }));
      setNotice(`Marked ${slip.slip_number} as paid.`);
      await refreshCurrentRange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update slip");
    } finally {
      setMutating(false);
    }
  }

  async function handleToggleProfileReveal() {
    if (!empId) return;
    if (profileState.revealed) {
      setProfileState((prev) => ({ ...prev, revealed: null }));
      return;
    }
    setProfileState((prev) => ({ ...prev, loading: true }));
    try {
      const res = await postWorkforce<{ profile: EmployeeProfileData }>(
        "admin_profile",
        { employee: empId, reveal: true },
      );
      setProfileState((prev) => ({
        ...prev,
        revealed: res.profile,
        loading: false,
      }));
    } catch (err) {
      setProfileState((prev) => ({ ...prev, loading: false }));
      setError(err instanceof Error ? err.message : "Reveal failed");
    }
  }

  const activeProfile = profileState.revealed ?? profileState.data;
  const isHourly = empInfo?.salary_type === "hourly";
  const hourlyRate = Number(empInfo?.salary_rate || 0);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Employee 360 Dashboard"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-4xl flex-col bg-background shadow-2xl border-l border-border">
        {/* Compact Employee Header */}
        <header className="border-b border-border bg-card px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-foreground truncate">
                  {empInfo?.full_name ?? employee.full_name}
                </h2>
                <span className="rounded-full bg-orange-500/10 px-2.5 py-0.5 text-xs font-semibold text-orange-700 dark:text-orange-300">
                  {empInfo?.employee_code ?? employee.employee_code ?? "EMP"}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${
                    (empInfo?.status ?? employee.status ?? "active") === "active"
                      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {empInfo?.status ?? employee.status ?? "active"}
                </span>
                {data?.active_session && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    <Clock className="h-3 w-3" />
                    Active Slot {data.active_session.session_number}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {empInfo?.designation ?? employee.designation ?? "Employee"}
                {(empInfo?.department ?? employee.department)
                  ? ` · ${empInfo?.department ?? employee.department}`
                  : ""}
                {(empInfo?.joining_date ?? employee.joining_date)
                  ? ` · Joined ${empInfo?.joining_date ?? employee.joining_date}`
                  : ""}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {canViewSalary &&
                data?.can_manage_employees &&
                onEditEmployee && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onEditEmployee(employee.id)}
                    className="h-8 text-xs"
                  >
                    <Pencil className="mr-1 h-3.5 w-3.5" />
                    Edit
                  </Button>
                )}
              {canViewSalary &&
                data?.can_generate_slip &&
                onGenerateSlip && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => onGenerateSlip(employee.id)}
                    className="h-8 text-xs"
                  >
                    <FileText className="mr-1 h-3.5 w-3.5" />
                    Generate Slip
                  </Button>
                )}
              <button
                type="button"
                aria-label="Close Employee 360"
                onClick={onClose}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* 6 Section Tabs */}
          <nav
            className="mt-3 flex flex-wrap gap-1 border-b border-border/60 pb-2"
            aria-label="Employee 360 sections"
          >
            {visibleTabs.map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === k
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* Shared Global Date Filters */}
          {(tab === "overview" ||
            tab === "attendance" ||
            tab === "reports" ||
            tab === "earnings") && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {PRESETS.map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setPreset(k)}
                  className={`rounded-md border px-2.5 py-1 text-xs ${
                    preset === k
                      ? "border-primary bg-primary/10 font-semibold text-primary"
                      : "border-border text-muted-foreground hover:bg-muted"
                  }`}
                >
                  {label}
                </button>
              ))}
              {preset === "custom" && (
                <div className="flex items-center gap-1.5 ml-1">
                  <Input
                    type="date"
                    aria-label="Filter from date"
                    value={customFrom}
                    max={data?.today}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    className="h-7 w-34 text-xs"
                  />
                  <span className="text-xs text-muted-foreground">to</span>
                  <Input
                    type="date"
                    aria-label="Filter to date"
                    value={customTo}
                    max={data?.today}
                    onChange={(e) => setCustomTo(e.target.value)}
                    className="h-7 w-34 text-xs"
                  />
                </div>
              )}
              {activeRange.from && (
                <span className="ml-auto text-[11px] text-muted-foreground">
                  {activeRange.from === activeRange.to
                    ? activeRange.from
                    : `${activeRange.from} – ${activeRange.to}`}{" "}
                  ({tz})
                </span>
              )}
            </div>
          )}
        </header>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          )}
          {notice && (
            <div
              role="status"
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
            >
              {notice}
            </div>
          )}

          {loading && !data ? (
            <div className="space-y-3">
              <div className="h-20 animate-pulse rounded-xl bg-muted/50" />
              <div className="h-32 animate-pulse rounded-xl bg-muted/50" />
            </div>
          ) : (
            <>
              {/* TAB 1: OVERVIEW */}
              {tab === "overview" && data && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-xl border border-border bg-card p-3.5">
                      <p className="text-[11px] text-muted-foreground">
                        Present / Absent
                      </p>
                      <p className="mt-1 text-lg font-bold">
                        {periodStats.present} / {periodStats.absent}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Leave: {periodStats.leave} · Off: {periodStats.off}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-3.5">
                      <p className="text-[11px] text-muted-foreground">
                        Completed Slots
                      </p>
                      <p className="mt-1 text-lg font-bold">
                        {periodStats.slots}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Reports: {periodStats.reportsCount}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-3.5">
                      <p className="text-[11px] text-muted-foreground">
                        Actual / Payable
                      </p>
                      <p className="mt-1 text-lg font-bold">
                        {periodStats.actualHours}h / {periodStats.payableHours}h
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Selected period
                      </p>
                    </div>
                    {canViewSalary && (
                      <div className="rounded-xl border border-border bg-card p-3.5">
                        <p className="text-[11px] text-muted-foreground">
                          Estimated Earnings
                        </p>
                        <p className="mt-1 text-lg font-bold text-orange-600 dark:text-orange-400">
                          {formatMoney(periodStats.estimatedEarnings, currency)}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          Provisional
                        </p>
                      </div>
                    )}
                  </div>

                  {data.active_session && (
                    <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-4 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                          Currently Checked In — Slot{" "}
                          {data.active_session.session_number}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Started {fmtClock(data.active_session.clock_in, tz)}
                          {data.active_session.work_topic
                            ? ` · Topic: ${data.active_session.work_topic}`
                            : ""}
                        </p>
                      </div>
                      {data.portal?.active && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={mutating}
                          onClick={() => {
                            const reason = prompt(
                              "Reason for closing active session:",
                              "Closed by HR",
                            );
                            if (!reason?.trim()) return;
                            void handleAdminSession("close", {
                              date: data.active_session!.work_date,
                              sessionId: data.active_session!.id,
                              clockOut: new Date().toISOString(),
                              reason: reason.trim(),
                            });
                          }}
                          className="h-8 text-xs"
                        >
                          Close Active Session
                        </Button>
                      )}
                    </div>
                  )}

                  {canViewSalary && monthlySummary && (
                    <div className="rounded-xl border border-border bg-card p-4">
                      <h3 className="text-sm font-semibold">
                        Current Month Payroll Status (
                        {data.today.slice(0, 7)})
                      </h3>
                      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
                        <div>
                          <p className="text-muted-foreground">
                            Monthly Estimated
                          </p>
                          <p className="mt-0.5 text-sm font-semibold">
                            {formatMoney(
                              monthlySummary.estimated_monthly_earnings,
                              currency,
                            )}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">
                            Approved Salary
                          </p>
                          <p className="mt-0.5 text-sm font-semibold">
                            {monthlySummary.approved_salary === null
                              ? "Not generated"
                              : formatMoney(
                                  monthlySummary.approved_salary,
                                  currency,
                                )}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Paid Salary</p>
                          <p className="mt-0.5 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                            {formatMoney(monthlySummary.paid_salary, currency)}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Outstanding</p>
                          <p className="mt-0.5 text-sm font-semibold text-amber-600 dark:text-amber-400">
                            {formatMoney(
                              monthlySummary.outstanding_salary,
                              currency,
                            )}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: ATTENDANCE + HR CONTROLS */}
              {tab === "attendance" && data && (
                <div className="space-y-4">
                  {/* Date-wise Attendance */}
                  <div className="space-y-2">
                    {datesInRange.map((dt) => {
                      const dayRow = data.days.find((d) => d.work_date === dt);
                      const dSess = data.sessions.filter(
                        (s) => s.work_date === dt && s.status !== "cancelled",
                      );
                      const dRep = data.work_reports.find(
                        (r) => r.work_date === dt,
                      );
                      const daily = computeDailyEarningsSummary({
                        date: dt,
                        day: dayRow,
                        daySessions: dSess,
                        emp: data.employee,
                        weekOff: data.weekly_off ?? 0,
                        policy: data.proration_policy ?? "calendar_days",
                        monthWorkingDays: Math.max(1, monthLen - 4),
                        monthLength: monthLen,
                      });
                      const isOpen = expandedDate === dt;
                      return (
                        <div
                          key={dt}
                          className="rounded-xl border border-border bg-card overflow-hidden"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                            <div className="flex items-center gap-2.5">
                              <span className="font-semibold text-foreground">
                                {dt}
                              </span>
                              <span className="rounded-full bg-muted px-2 py-0.5 font-medium">
                                {MARK_LABELS[daily.status] ?? daily.status}
                              </span>
                              <span className="text-muted-foreground">
                                {daily.completed_slots} slots ·{" "}
                                {daily.actual_hours}h actual ·{" "}
                                {daily.payable_hours}h payable
                              </span>
                            </div>
                            <div className="flex items-center gap-3">
                              {canViewSalary && (
                                <span className="font-semibold">
                                  {formatMoney(
                                    daily.estimated_earnings,
                                    currency,
                                  )}
                                </span>
                              )}
                              <span className="text-muted-foreground">
                                {dRep ? "Report ✓" : "No report"}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedDate(isOpen ? null : dt)
                                }
                                className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 hover:bg-muted"
                              >
                                {isOpen ? (
                                  <>
                                    Hide <ChevronUp className="h-3 w-3" />
                                  </>
                                ) : (
                                  <>
                                    Slots <ChevronDown className="h-3 w-3" />
                                  </>
                                )}
                              </button>
                            </div>
                          </div>

                          {isOpen && (
                            <div className="border-t border-border bg-muted/20 px-4 py-3 space-y-2 text-xs">
                              {dSess.length === 0 ? (
                                <p className="text-muted-foreground">
                                  No recorded attendance slots on {dt}.
                                </p>
                              ) : (
                                dSess.map((s) => {
                                  const aSec = sessionActualSeconds(s);
                                  const pSec = sessionPayableSeconds(s);
                                  const gSec = Math.max(0, aSec - pSec);
                                  return (
                                    <div
                                      key={s.id}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2"
                                    >
                                      <div>
                                        <p className="font-medium text-foreground">
                                          Slot {s.session_number}
                                          {s.work_topic
                                            ? ` — ${s.work_topic}`
                                            : ""}
                                        </p>
                                        <p className="text-muted-foreground">
                                          {fmtClock(s.clock_in, tz)} –{" "}
                                          {s.clock_out
                                            ? fmtClock(s.clock_out, tz)
                                            : "Active"}{" "}
                                          · {Math.round(aSec / 60)}m actual ·{" "}
                                          {Math.round(pSec / 60)}m payable ·{" "}
                                          {Math.round(gSec / 60)}m grace ·{" "}
                                          {s.checkout_method || "manual"} ·{" "}
                                          {s.status}
                                        </p>
                                      </div>
                                      <div className="flex items-center gap-2">
                                        {canViewSalary && isHourly && (
                                          <span className="font-semibold">
                                            {formatMoney(
                                              calculateSlotHourlyEarnings(
                                                pSec,
                                                hourlyRate,
                                              ),
                                              currency,
                                            )}
                                          </span>
                                        )}
                                        {data.portal?.active &&
                                          s.status === "active" && (
                                            <Button
                                              type="button"
                                              size="sm"
                                              variant="outline"
                                              disabled={mutating}
                                              onClick={() => {
                                                const reason = prompt(
                                                  "Reason for closing slot:",
                                                  "Closed by HR",
                                                );
                                                if (!reason?.trim()) return;
                                                void handleAdminSession(
                                                  "close",
                                                  {
                                                    date: s.work_date,
                                                    sessionId: s.id,
                                                    clockOut:
                                                      new Date().toISOString(),
                                                    reason: reason.trim(),
                                                  },
                                                );
                                              }}
                                              className="h-7 text-xs"
                                            >
                                              Close
                                            </Button>
                                          )}
                                        {data.portal?.active && (
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            disabled={mutating}
                                            onClick={() => {
                                              const reason = prompt(
                                                "Reason for cancelling slot:",
                                                "Cancelled by HR",
                                              );
                                              if (!reason?.trim()) return;
                                              void handleAdminSession(
                                                "cancel",
                                                {
                                                  date: s.work_date,
                                                  sessionId: s.id,
                                                  reason: reason.trim(),
                                                },
                                              );
                                            }}
                                            className="h-7 text-xs text-destructive"
                                          >
                                            Cancel
                                          </Button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })
                              )}
                              {dRep && (
                                <p className="pt-1 text-muted-foreground">
                                  <b>Work report:</b> {dRep.content}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* HR Attendance Correction Controls */}
                  {data.portal?.active ? (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <form
                        onSubmit={handleMarkAttendance}
                        className="rounded-xl border border-border bg-card p-4 space-y-2.5 text-xs"
                      >
                        <h3 className="text-sm font-semibold">
                          HR Attendance &amp; Hour Override
                        </h3>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-1">
                            <span>Date</span>
                            <Input
                              type="date"
                              value={correctDate}
                              max={data.today}
                              onChange={(e) => setCorrectDate(e.target.value)}
                              className="h-8 text-xs"
                              required
                            />
                          </label>
                          <label className="space-y-1">
                            <span>Status</span>
                            <select
                              value={correctMark}
                              onChange={(e) =>
                                setCorrectMark(e.target.value as Day["mark"])
                              }
                              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                            >
                              <option value="present">Present</option>
                              <option value="absent">Absent</option>
                              <option value="half">Half Day</option>
                              <option value="leave">Paid Leave</option>
                              <option value="unpaid">Unpaid Leave</option>
                              <option value="off">Weekly Off</option>
                            </select>
                          </label>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-1">
                            <span>Hours override</span>
                            <Input
                              type="number"
                              min={0}
                              max={24}
                              step="0.01"
                              placeholder="Optional"
                              value={correctHours}
                              onChange={(e) => setCorrectHours(e.target.value)}
                              className="h-8 text-xs"
                            />
                          </label>
                          <label className="space-y-1">
                            <span>Sessions override</span>
                            <Input
                              type="number"
                              min={0}
                              max={100}
                              placeholder="Optional"
                              value={correctSessions}
                              onChange={(e) =>
                                setCorrectSessions(e.target.value)
                              }
                              className="h-8 text-xs"
                            />
                          </label>
                        </div>
                        <label className="space-y-1 block">
                          <span>Correction reason *</span>
                          <Input
                            type="text"
                            placeholder="e.g. Verified biometric / faculty class"
                            value={correctReason}
                            maxLength={240}
                            onChange={(e) => setCorrectReason(e.target.value)}
                            className="h-8 text-xs"
                            required
                          />
                        </label>
                        <Button
                          type="submit"
                          size="sm"
                          disabled={mutating}
                          className="h-8 text-xs"
                        >
                          Save Attendance Correction
                        </Button>
                      </form>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!addSlotReason.trim()) {
                            setError("Reason is required to add a session.");
                            return;
                          }
                          const dt = correctDate || data.today;
                          const clockInIso = new Date(
                            `${dt}T${addSlotIn}:00+05:30`,
                          ).toISOString();
                          const clockOutIso = addSlotOut
                            ? new Date(
                                `${dt}T${addSlotOut}:00+05:30`,
                              ).toISOString()
                            : undefined;
                          void handleAdminSession("add", {
                            date: dt,
                            clockIn: clockInIso,
                            clockOut: clockOutIso,
                            reason: addSlotReason.trim(),
                            workTopic: addSlotTopic.trim() || undefined,
                          });
                        }}
                        className="rounded-xl border border-border bg-card p-4 space-y-2.5 text-xs"
                      >
                        <h3 className="text-sm font-semibold">
                          Add Missed Attendance Slot
                        </h3>
                        <div className="grid grid-cols-3 gap-2">
                          <label className="space-y-1">
                            <span>Date</span>
                            <Input
                              type="date"
                              value={correctDate}
                              max={data.today}
                              onChange={(e) => setCorrectDate(e.target.value)}
                              className="h-8 text-xs"
                              required
                            />
                          </label>
                          <label className="space-y-1">
                            <span>In (IST)</span>
                            <Input
                              type="time"
                              value={addSlotIn}
                              onChange={(e) => setAddSlotIn(e.target.value)}
                              className="h-8 text-xs"
                              required
                            />
                          </label>
                          <label className="space-y-1">
                            <span>Out (IST)</span>
                            <Input
                              type="time"
                              value={addSlotOut}
                              onChange={(e) => setAddSlotOut(e.target.value)}
                              className="h-8 text-xs"
                            />
                          </label>
                        </div>
                        <label className="space-y-1 block">
                          <span>Class / Work topic</span>
                          <Input
                            type="text"
                            placeholder="Optional topic"
                            value={addSlotTopic}
                            maxLength={240}
                            onChange={(e) => setAddSlotTopic(e.target.value)}
                            className="h-8 text-xs"
                          />
                        </label>
                        <label className="space-y-1 block">
                          <span>Reason *</span>
                          <Input
                            type="text"
                            placeholder="e.g. Forgot to punch in"
                            value={addSlotReason}
                            maxLength={240}
                            onChange={(e) => setAddSlotReason(e.target.value)}
                            className="h-8 text-xs"
                            required
                          />
                        </label>
                        <Button
                          type="submit"
                          size="sm"
                          variant="outline"
                          disabled={mutating}
                          className="h-8 text-xs"
                        >
                          <Plus className="mr-1 h-3.5 w-3.5" />
                          Add Missed Slot
                        </Button>
                      </form>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Launch the Employee Portal to enable HR attendance and
                      slot corrections.
                    </p>
                  )}
                </div>
              )}

              {/* TAB 3: WORK REPORTS */}
              {tab === "reports" && data && (
                <div className="space-y-3">
                  {datesInRange.map((dt) => {
                    const dayRow = data.days.find((d) => d.work_date === dt);
                    const dRep = data.work_reports.find(
                      (r) => r.work_date === dt,
                    );
                    const dTopics = data.sessions.filter(
                      (s) =>
                        s.work_date === dt &&
                        s.status !== "cancelled" &&
                        Boolean(s.work_topic),
                    );
                    return (
                      <div
                        key={dt}
                        className="rounded-xl border border-border bg-card p-4 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-foreground">
                              {dt}
                            </span>
                            <span className="rounded-full bg-muted px-2 py-0.5">
                              {dayRow
                                ? MARK_LABELS[dayRow.mark] ?? dayRow.mark
                                : "Not marked"}
                            </span>
                          </div>
                          {dRep ? (
                            <span className="text-muted-foreground">
                              Submitted {fmtDateTime(dRep.created_at, tz)} ·
                              Updated {fmtDateTime(dRep.updated_at, tz)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">
                              No daily report submitted
                            </span>
                          )}
                        </div>
                        {dTopics.length > 0 && (
                          <div className="rounded-lg bg-muted/30 p-2.5 space-y-1">
                            <p className="font-medium text-foreground">
                              Slot Teaching / Work Topics
                            </p>
                            {dTopics.map((s) => (
                              <p key={s.id} className="text-muted-foreground">
                                Slot {s.session_number} (
                                {fmtClock(s.clock_in, tz)}–
                                {s.clock_out
                                  ? fmtClock(s.clock_out, tz)
                                  : "Active"}
                                ): {s.work_topic}
                              </p>
                            ))}
                          </div>
                        )}
                        {dRep && (
                          <div className="rounded-lg border border-border/70 p-2.5">
                            <p className="font-medium text-foreground mb-1">
                              Daily Work Report
                            </p>
                            <p className="whitespace-pre-wrap text-muted-foreground">
                              {dRep.content}
                            </p>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* TAB 4: EARNINGS */}
              {tab === "earnings" && data && canViewSalary && (
                <div className="space-y-4">
                  {monthlySummary && (
                    <div className="rounded-xl border border-border bg-card p-4 text-xs space-y-2">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold">
                          Earnings Summary (Rate:{" "}
                          {formatMoney(
                            Number(
                              data.employee.salary_rate ||
                                data.employee.basic_salary ||
                                0,
                            ),
                            currency,
                          )}{" "}
                          · {data.employee.salary_type.replaceAll("_", " ")})
                        </h3>
                        <span className="text-muted-foreground">
                          {data.today.slice(0, 7)}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 pt-1">
                        <div>
                          <p className="text-muted-foreground">
                            Period Estimated
                          </p>
                          <p className="font-semibold text-sm">
                            {formatMoney(
                              periodStats.estimatedEarnings,
                              currency,
                            )}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">
                            Monthly Estimated
                          </p>
                          <p className="font-semibold text-sm">
                            {formatMoney(
                              monthlySummary.estimated_monthly_earnings,
                              currency,
                            )}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">
                            Approved / Paid
                          </p>
                          <p className="font-semibold text-sm">
                            {monthlySummary.approved_salary === null
                              ? "—"
                              : formatMoney(
                                  monthlySummary.approved_salary,
                                  currency,
                                )}{" "}
                            /{" "}
                            {formatMoney(monthlySummary.paid_salary, currency)}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Outstanding</p>
                          <p className="font-semibold text-sm">
                            {formatMoney(
                              monthlySummary.outstanding_salary,
                              currency,
                            )}
                          </p>
                        </div>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Estimated earnings are provisional and separate from
                        finalized/approved salary slips.
                      </p>
                    </div>
                  )}

                  <div className="space-y-2">
                    {datesInRange.map((dt) => {
                      const dayRow = data.days.find((d) => d.work_date === dt);
                      const dSess = data.sessions.filter(
                        (s) => s.work_date === dt && s.status !== "cancelled",
                      );
                      const daily = computeDailyEarningsSummary({
                        date: dt,
                        day: dayRow,
                        daySessions: dSess,
                        emp: data.employee,
                        weekOff: data.weekly_off ?? 0,
                        policy: data.proration_policy ?? "calendar_days",
                        monthWorkingDays: Math.max(1, monthLen - 4),
                        monthLength: monthLen,
                      });
                      const completedSlots = dSess.filter(
                        (s) => s.status === "completed",
                      );
                      return (
                        <div
                          key={dt}
                          className="rounded-xl border border-border bg-card p-3.5 text-xs space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">{dt}</span>
                            <span className="text-muted-foreground">
                              {daily.completed_slots} slots ·{" "}
                              {daily.actual_hours}h actual ·{" "}
                              {daily.payable_hours}h payable
                            </span>
                            <span className="font-semibold text-orange-600 dark:text-orange-400">
                              Est.{" "}
                              {formatMoney(daily.estimated_earnings, currency)}
                            </span>
                          </div>
                          {completedSlots.length > 0 && isHourly && (
                            <div className="border-t border-border/60 pt-2 space-y-1">
                              {completedSlots.map((s) => {
                                const pSec = sessionPayableSeconds(s);
                                return (
                                  <div
                                    key={s.id}
                                    className="flex items-center justify-between text-muted-foreground"
                                  >
                                    <span>
                                      Slot {s.session_number}
                                      {s.work_topic
                                        ? ` — ${s.work_topic}`
                                        : ""}{" "}
                                      ({Math.round(pSec / 60)}m payable)
                                    </span>
                                    <span>
                                      {formatMoney(
                                        calculateSlotHourlyEarnings(
                                          pSec,
                                          hourlyRate,
                                        ),
                                        currency,
                                      )}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* TAB 5: SALARY & PAYMENTS */}
              {tab === "slips" && canViewSalary && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold">
                      Salary Slips &amp; Payment History
                    </h3>
                    {data?.can_generate_slip && onGenerateSlip && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => onGenerateSlip(employee.id)}
                        className="h-8 text-xs"
                      >
                        <FileText className="mr-1 h-3.5 w-3.5" />
                        Generate Salary Slip
                      </Button>
                    )}
                  </div>
                  {slipsState.loading && !slipsState.loaded ? (
                    <div className="h-24 animate-pulse rounded-xl bg-muted/50" />
                  ) : slipsState.items.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No salary slips generated for this employee yet.
                    </p>
                  ) : (
                    <div className="rounded-xl border border-border bg-card overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-border bg-muted/20 text-muted-foreground">
                          <tr>
                            <th className="py-2.5 px-3">Period</th>
                            <th className="py-2.5 px-3">Slip #</th>
                            <th className="py-2.5 px-3 text-right">Gross</th>
                            <th className="py-2.5 px-3 text-right">Ded.</th>
                            <th className="py-2.5 px-3 text-right">Net</th>
                            <th className="py-2.5 px-3">Status</th>
                            <th className="py-2.5 px-3">Payment</th>
                            <th className="py-2.5 px-3 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {slipsState.items.map((slip) => (
                            <tr key={slip.id} className="hover:bg-muted/20">
                              <td className="py-2.5 px-3 font-medium">
                                {slip.pay_month}/{slip.pay_year}
                              </td>
                              <td className="py-2.5 px-3">
                                {slip.slip_number}
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                {formatMoney(slip.gross_earnings, currency)}
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                {formatMoney(slip.total_deductions, currency)}
                              </td>
                              <td className="py-2.5 px-3 text-right font-semibold">
                                {formatMoney(slip.net_pay, currency)}
                              </td>
                              <td className="py-2.5 px-3 capitalize">
                                {slip.status}
                              </td>
                              <td className="py-2.5 px-3 text-muted-foreground">
                                {slip.payment_method.replace("_", " ")}
                                {slip.payment_date
                                  ? ` · ${slip.payment_date}`
                                  : ""}
                                {slip.payment_reference
                                  ? ` · ${slip.payment_reference}`
                                  : ""}
                              </td>
                              <td className="py-2.5 px-3 text-right space-x-1 whitespace-nowrap">
                                {onViewSlip && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => onViewSlip(slip)}
                                    className="h-7 px-2 text-xs"
                                  >
                                    View
                                  </Button>
                                )}
                                <a
                                  href={`/api/payroll/salary-slips/${slip.id}/pdf`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"
                                >
                                  <Download className="mr-1 h-3 w-3" />
                                  PDF
                                </a>
                                {data?.can_generate_slip &&
                                  slip.status === "issued" && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={mutating}
                                      onClick={() =>
                                        void handleMarkSlipPaid(slip)
                                      }
                                      className="h-7 px-2 text-xs"
                                    >
                                      Mark Paid
                                    </Button>
                                  )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {slipsState.hasMore && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={slipsState.loading}
                      onClick={() => void handleLoadMoreSlips()}
                      className="h-8 text-xs"
                    >
                      {slipsState.loading ? "Loading…" : "Load more"}
                    </Button>
                  )}
                </div>
              )}

              {/* TAB 6: PROFILE */}
              {tab === "profile" && canViewSalary && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">
                      Canonical Employee Profile
                    </h3>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={profileState.loading}
                        onClick={() => void handleToggleProfileReveal()}
                        className="h-8 text-xs"
                      >
                        {profileState.revealed ? (
                          <>
                            <EyeOff className="mr-1 h-3.5 w-3.5" />
                            Hide sensitive details
                          </>
                        ) : (
                          <>
                            <Eye className="mr-1 h-3.5 w-3.5" />
                            Show sensitive details
                          </>
                        )}
                      </Button>
                      {data?.can_manage_employees && onEditEmployee && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => onEditEmployee(employee.id)}
                          className="h-8 text-xs"
                        >
                          <Pencil className="mr-1 h-3.5 w-3.5" />
                          Edit in Employee Form
                        </Button>
                      )}
                    </div>
                  </div>
                  {!activeProfile ? (
                    <div className="h-32 animate-pulse rounded-xl bg-muted/50" />
                  ) : (
                    <div className="grid gap-4 sm:grid-cols-2 text-xs">
                      <div className="rounded-xl border border-border bg-card p-4 space-y-1.5">
                        <h4 className="font-semibold text-sm mb-2">
                          Personal &amp; Communication
                        </h4>
                        <p>
                          Employee ID: <b>{activeProfile.employee_code}</b>
                        </p>
                        <p>
                          Full name: <b>{activeProfile.full_name}</b>
                        </p>
                        <p>
                          Email: <b>{activeProfile.email || "—"}</b>
                        </p>
                        <p>
                          Phone: <b>{activeProfile.phone || "—"}</b>
                        </p>
                        <p>
                          WhatsApp:{" "}
                          <b>
                            {activeProfile.whatsapp_number
                              ? `${activeProfile.whatsapp_country_code ?? "+91"} ${activeProfile.whatsapp_number}`
                              : "—"}
                          </b>
                        </p>
                        <p className="flex items-center gap-1.5">
                          WhatsApp consent:{" "}
                          {activeProfile.whatsapp_consent ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 text-muted-foreground" />
                          )}
                          <span>
                            {activeProfile.whatsapp_consent ? "Yes" : "No"}
                          </span>
                          · Verified:{" "}
                          <b>
                            {activeProfile.whatsapp_verified ? "Yes" : "No"}
                          </b>
                        </p>
                      </div>
                      <div className="rounded-xl border border-border bg-card p-4 space-y-1.5">
                        <h4 className="font-semibold text-sm mb-2">
                          Employment &amp; Compensation
                        </h4>
                        <p>
                          Designation:{" "}
                          <b>{activeProfile.designation || "—"}</b>
                        </p>
                        <p>
                          Department: <b>{activeProfile.department || "—"}</b>
                        </p>
                        <p>
                          Joining date:{" "}
                          <b>{activeProfile.joining_date || "—"}</b>
                        </p>
                        <p>
                          Employment type:{" "}
                          <b className="capitalize">
                            {activeProfile.employment_type.replaceAll("_", " ")}
                          </b>
                        </p>
                        <p>
                          Status:{" "}
                          <b className="capitalize">{activeProfile.status}</b>
                        </p>
                        <p>
                          Salary type:{" "}
                          <b className="capitalize">
                            {activeProfile.salary_type.replaceAll("_", " ")}
                          </b>
                        </p>
                        <p>
                          Base / Rate:{" "}
                          <b>
                            {formatMoney(
                              Number(
                                activeProfile.salary_rate ||
                                  activeProfile.basic_salary ||
                                  0,
                              ),
                              currency,
                            )}
                          </b>
                        </p>
                        <p>
                          Payment method:{" "}
                          <b className="capitalize">
                            {activeProfile.payment_method.replaceAll("_", " ")}
                          </b>
                        </p>
                      </div>
                      <div className="rounded-xl border border-border bg-card p-4 space-y-1.5 sm:col-span-2">
                        <h4 className="font-semibold text-sm mb-2">
                          Banking &amp; Statutory (Masked by default)
                        </h4>
                        <div className="grid gap-1.5 sm:grid-cols-2">
                          <p>
                            Bank:{" "}
                            <b>
                              {activeProfile.bank_details?.bank_name || "—"}
                            </b>
                          </p>
                          <p>
                            Account holder:{" "}
                            <b>
                              {activeProfile.bank_details?.account_holder ||
                                "—"}
                            </b>
                          </p>
                          <p>
                            Account number:{" "}
                            <b>
                              {activeProfile.bank_details?.account_number ||
                                "—"}
                            </b>
                          </p>
                          <p>
                            IFSC:{" "}
                            <b>
                              {activeProfile.bank_details?.ifsc_code || "—"}
                            </b>
                          </p>
                          <p>
                            UPI ID: <b>{activeProfile.upi_id || "—"}</b>
                          </p>
                          <p>
                            PAN: <b>{activeProfile.pan || "—"}</b> · UAN:{" "}
                            <b>{activeProfile.uan || "—"}</b>
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
