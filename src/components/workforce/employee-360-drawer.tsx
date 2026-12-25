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
  Lock,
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
  isDateLockedBySlip,
  labels,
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

type LockedPeriod = {
  pay_year: number;
  pay_month: number;
  period_start?: string | null;
  period_end?: string | null;
  slip_number: string;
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
  locked_periods?: LockedPeriod[];
};

type TabKey =
  | "overview"
  | "attendance"
  | "reports"
  | "earnings"
  | "slips"
  | "profile";

const PRESETS: ReadonlyArray<readonly [DateRangePreset, string]> = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["this_week", "This Week"],
  ["this_month", "This Month"],
  ["last_month", "Last Month"],
  ["custom", "Custom"],
];

function plainStatusLabel(status: string): string {
  if (status === "active") return "Active / Checked In";
  if (status === "incomplete") return "Incomplete";
  if (status in labels) return labels[status as keyof typeof labels];
  if (status === "missing") return "Not marked";
  if (status === "before") return "Before joining";
  if (status === "future") return "Upcoming";
  return "Not marked";
}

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
  const [showEmptyDays, setShowEmptyDays] = useState(false);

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

  // Inline HR correction controls for expanded day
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
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const tabScrollRef = useRef<Record<TabKey, number>>({
    overview: 0,
    attendance: 0,
    reports: 0,
    earnings: 0,
    slips: 0,
    profile: 0,
  });

  const empId = employee?.id ?? null;

  // Lock background scroll & support Escape while drawer is open
  useEffect(() => {
    if (!empId) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [empId, onClose]);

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
    setShowEmptyDays(false);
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
        setExpandedDate(res.today);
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
  const joinDate = empInfo?.joining_date ?? employee.joining_date ?? null;
  const showSlots = Boolean(
    data &&
      (data.portal?.slot_based_enabled ||
        data.employee.salary_type === "hourly" ||
        data.employee.salary_type === "per_session" ||
        data.sessions.length > 0),
  );
  const datesInRange =
    activeRange.from && activeRange.to && activeRange.from <= activeRange.to
      ? enumerateDatesDesc(activeRange.from, activeRange.to).filter(
          (dt) => !joinDate || dt >= joinDate,
        )
      : [];
  const monthStr = (activeRange.to || data?.today || "2026-01-01").slice(0, 7);
  const monthLen = period(monthStr).length;

  function getLockedSlipForDate(dt: string): LockedPeriod | null {
    if (!canViewSalary) return null;
    const fromHistory = (data?.locked_periods ?? []).find((lp) =>
      isDateLockedBySlip(dt, [{ ...lp, status: "issued" }]),
    );
    if (fromHistory) return fromHistory;
    const fromSlips = slipsState.items.find(
      (s) =>
        (s.status === "issued" || s.status === "paid") &&
        isDateLockedBySlip(dt, [s]),
    );
    return fromSlips
      ? {
          pay_year: fromSlips.pay_year,
          pay_month: fromSlips.pay_month,
          period_start: fromSlips.period_start ?? null,
          period_end: fromSlips.period_end ?? null,
          slip_number: fromSlips.slip_number,
        }
      : null;
  }

  function switchTab(next: TabKey) {
    if (scrollBodyRef.current) {
      tabScrollRef.current[tab] = scrollBodyRef.current.scrollTop;
    }
    setTab(next);
    requestAnimationFrame(() => {
      if (scrollBodyRef.current) {
        scrollBodyRef.current.scrollTop = tabScrollRef.current[next] ?? 0;
      }
    });
  }

  function toggleDay(dt: string) {
    if (expandedDate === dt) {
      setExpandedDate(null);
      return;
    }
    const existing = data?.days.find((d) => d.work_date === dt);
    setCorrectMark(existing?.mark ?? "present");
    setCorrectHours(existing?.hours != null ? String(existing.hours) : "");
    setCorrectSessions(
      existing?.sessions != null ? String(existing.sessions) : "",
    );
    setCorrectReason("");
    setAddSlotReason("");
    setExpandedDate(dt);
  }

  const periodStats = (() => {
    if (!data) {
      return {
        present: 0,
        absent: 0,
        half: 0,
        leave: 0,
        off: 0,
        notMarked: 0,
        slots: 0,
        actualHours: 0,
        payableHours: 0,
        estimatedEarnings: 0,
        reportsCount: 0,
      };
    }
    let present = 0;
    let absent = 0;
    let half = 0;
    let leave = 0;
    let off = 0;
    let notMarked = 0;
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
      if (daily.status === "present") present += 1;
      else if (daily.status === "half") half += 1;
      else if (daily.status === "absent") absent += 1;
      else if (daily.status === "leave" || daily.status === "unpaid")
        leave += 1;
      else if (daily.status === "off") off += 1;
      else if (daily.status === "missing") notMarked += 1;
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
      half,
      leave,
      off,
      notMarked,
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

  async function handleMarkAttendance(e: React.FormEvent, dt: string) {
    e.preventDefault();
    if (!empId || !dt || !correctReason.trim()) {
      setError("Correction reason is required.");
      return;
    }
    const existing = data?.days.find((d) => d.work_date === dt);
    setMutating(true);
    setError("");
    setNotice("");
    try {
      await postWorkforce("save", {
        date: dt,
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
      setNotice(`Attendance updated for ${dt}.`);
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
  const employeeInitials = (empInfo?.full_name ?? employee.full_name)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
  const salaryTypeLabel = (empInfo?.salary_type ?? "")
    .replaceAll("_", " ")
    .replace(/^\w/, (letter) => letter.toUpperCase());

  // Split days in Attendance tab into active/recorded days vs empty/unmarked days
  const attendanceDayEntries = datesInRange.map((dt) => {
    const dayRow = data?.days.find((d) => d.work_date === dt);
    const dSess = (data?.sessions ?? []).filter(
      (s) => s.work_date === dt && s.status !== "cancelled",
    );
    const dRep = data?.work_reports.find((r) => r.work_date === dt);
    const hasActivity = Boolean(dayRow || dSess.length > 0 || dRep);
    return { dt, dayRow, dSess, dRep, hasActivity };
  });
  const activeAttendanceDays = attendanceDayEntries.filter(
    (x) => x.hasActivity,
  );
  const emptyAttendanceDays = attendanceDayEntries.filter(
    (x) => !x.hasActivity,
  );
  const visibleAttendanceDays =
    showEmptyDays || activeAttendanceDays.length === 0
      ? attendanceDayEntries
      : activeAttendanceDays;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 transition-opacity duration-200 motion-reduce:transition-none"
      role="dialog"
      aria-modal="true"
      aria-label="Employee 360 Dashboard"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[100dvh] w-full flex-col overflow-x-hidden border-border bg-[#f5f7fa] shadow-2xl transition-transform duration-200 motion-reduce:transition-none pb-[env(safe-area-inset-bottom)] md:max-w-5xl md:border-l">
        {/* Employee identity and drawer actions */}
        <header className="border-b border-slate-200 bg-white px-4 py-3 md:px-6 md:py-4 shrink-0">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-3">
                <div aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#fff0e7] text-sm font-bold text-[#c2410c] md:h-12 md:w-12">
                  {employeeInitials || "EM"}
                </div>
                <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="text-base md:text-lg font-bold text-slate-900 truncate">
                  {empInfo?.full_name ?? employee.full_name}
                </h2>
                <span className="rounded-full bg-[#fff0e7] px-2.5 py-0.5 text-xs font-semibold text-[#9a3412]">
                  {empInfo?.employee_code ?? employee.employee_code ?? "EMP"}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${
                    (empInfo?.status ?? employee.status ?? "active") === "active"
                      ? "bg-emerald-50 text-emerald-800"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {empInfo?.status ?? employee.status ?? "active"}
                </span>
                {data?.active_session && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                    <Clock className="h-3 w-3" />
                    Active Slot {data.active_session.session_number}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-500 truncate">
                {empInfo?.designation ?? employee.designation ?? "Employee"}
                {(empInfo?.department ?? employee.department)
                  ? ` · ${empInfo?.department ?? employee.department}`
                  : ""}
                {joinDate ? ` · Joined ${joinDate}` : ""}
              </p>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {canViewSalary &&
                data?.can_manage_employees &&
                onEditEmployee && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onEditEmployee(employee.id)}
                    className="min-h-[44px] md:min-h-[36px] px-2.5 text-xs"
                  >
                    <Pencil className="h-3.5 w-3.5 md:mr-1" />
                    <span className="hidden sm:inline">Edit</span>
                  </Button>
                )}
              {canViewSalary &&
                data?.can_generate_slip &&
                onGenerateSlip && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => onGenerateSlip(employee.id)}
                    className="min-h-[44px] md:min-h-[36px] px-2.5 text-xs bg-[#c2410c] text-white hover:bg-[#9a3412]"
                  >
                    <FileText className="h-3.5 w-3.5 md:mr-1" />
                    <span className="hidden sm:inline">Generate Slip</span>
                  </Button>
                )}
              <button
                type="button"
                aria-label="Close Employee 360"
                onClick={onClose}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-orange-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* 6 Section Tabs */}
          <nav
            className="mt-3 flex gap-1 overflow-x-auto border-t border-slate-100 pt-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            aria-label="Employee 360 sections"
          >
            {visibleTabs.map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => switchTab(k)}
                className={`min-h-[40px] shrink-0 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                  tab === k
                    ? "bg-[#c2410c] text-white shadow-sm"
                    : "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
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
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {PRESETS.map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setPreset(k)}
                  className={`min-h-[38px] rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                    preset === k
                      ? "border-[#c2410c] bg-[#c2410c] font-semibold text-white"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {label}
                </button>
              ))}
              {preset === "custom" && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input
                    type="date"
                    aria-label="Filter from date"
                    value={customFrom}
                    min={joinDate ?? undefined}
                    max={data?.today}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    className="min-h-[44px] md:min-h-[32px] w-38 text-base md:text-xs"
                  />
                  <span className="text-xs text-muted-foreground">to</span>
                  <Input
                    type="date"
                    aria-label="Filter to date"
                    value={customTo}
                    min={joinDate ?? undefined}
                    max={data?.today}
                    onChange={(e) => setCustomTo(e.target.value)}
                    className="min-h-[44px] md:min-h-[32px] w-38 text-base md:text-xs"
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

        {/* Single Scroll Body */}
        <div
          ref={scrollBodyRef}
          className="flex-1 overflow-y-auto overscroll-contain p-4 md:p-6 space-y-4 md:space-y-5"
        >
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
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300"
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
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                      <p className="text-[11px] font-medium text-slate-500">
                        Attendance status
                      </p>
                      <p className="mt-1 text-lg font-bold text-slate-900">
                        {periodStats.present} present
                      </p>
                      <p className="text-[11px] leading-5 text-slate-500">
                        {periodStats.absent} absent · {periodStats.half} half-day · {periodStats.leave} leave / unpaid · {periodStats.off} weekly off · {periodStats.notMarked} not marked
                      </p>
                    </div>
                    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                      <p className="text-[11px] text-muted-foreground">
                        {showSlots ? "Completed Slots" : "Work Reports"}
                      </p>
                      <p className="mt-1 text-lg font-bold text-slate-900">
                        {showSlots ? periodStats.slots : periodStats.reportsCount}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {showSlots
                          ? `Reports: ${periodStats.reportsCount}`
                          : "Selected period"}
                      </p>
                    </div>
                    {showSlots && (
                      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                        <p className="text-[11px] text-muted-foreground">
                          Actual / Payable
                        </p>
                        <p className="mt-1 text-lg font-bold text-slate-900">
                          {periodStats.actualHours}h /{" "}
                          {periodStats.payableHours}h
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          Selected period
                        </p>
                      </div>
                    )}
                    {canViewSalary && (
                      <div className="rounded-2xl border border-[#fed7aa] bg-[#fff7ed] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                        <p className="text-[11px] text-muted-foreground">
                          Estimated Earnings
                        </p>
                        <p className="mt-1 text-lg font-bold text-[#c2410c]">
                          {formatMoney(periodStats.estimatedEarnings, currency)}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          Provisional
                        </p>
                      </div>
                    )}
                  </div>

                  {data.active_session && (
                    <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-3.5 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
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
                          className="min-h-[44px] md:min-h-[34px] text-xs"
                        >
                          Close Active Session
                        </Button>
                      )}
                    </div>
                  )}

                  {canViewSalary && monthlySummary && (
                    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Current Month Payroll ({data.today.slice(0, 7)})
                      </h3>
                      <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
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
                              ? "Not issued"
                              : formatMoney(
                                  monthlySummary.approved_salary,
                                  currency,
                                )}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Paid Salary</p>
                          <p className="mt-0.5 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                            {formatMoney(monthlySummary.paid_salary, currency)}
                          </p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Outstanding</p>
                          <p className="mt-0.5 text-sm font-semibold text-amber-700 dark:text-amber-400">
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

              {/* TAB 2: ATTENDANCE + EXPANDED DAY HR CONTROLS */}
              {tab === "attendance" && data && (
                <div className="space-y-3">
                  {datesInRange.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No attendance dates available in this range.
                    </p>
                  ) : (
                    <>
                      {emptyAttendanceDays.length > 0 &&
                        activeAttendanceDays.length > 0 && (
                          <div className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs">
                            <span className="text-muted-foreground">
                              {emptyAttendanceDays.length} unmarked day(s) with
                              no activity
                            </span>
                            <button
                              type="button"
                              onClick={() => setShowEmptyDays((v) => !v)}
                              className="font-medium text-primary hover:underline min-h-[36px] px-2"
                            >
                              {showEmptyDays ? "Collapse empty" : "Show all"}
                            </button>
                          </div>
                        )}

                      {visibleAttendanceDays.map(
                        ({ dt, dayRow, dSess, dRep }) => {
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
                          const dayLocked = getLockedSlipForDate(dt);
                          return (
                            <div
                              key={dt}
                              className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 text-xs">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-foreground">
                                    {dt}
                                  </span>
                                  <span className="rounded-full bg-muted px-2 py-0.5 font-medium">
                                    {plainStatusLabel(daily.status)}
                                  </span>
                                  {showSlots && (
                                    <span className="text-muted-foreground">
                                      {daily.completed_slots} slots ·{" "}
                                      {daily.actual_hours}h actual ·{" "}
                                      {daily.payable_hours}h payable
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2.5">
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
                                    aria-expanded={isOpen}
                                    onClick={() => toggleDay(dt)}
                                    className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    {isOpen ? (
                                      <>
                                        Hide <ChevronUp className="h-3.5 w-3.5" />
                                      </>
                                    ) : (
                                      <>
                                        Manage{" "}
                                        <ChevronDown className="h-3.5 w-3.5" />
                                      </>
                                    )}
                                  </button>
                                </div>
                              </div>

                              {isOpen && (
                                <div className="space-y-3 border-t border-slate-100 bg-slate-50/70 p-4 text-xs">
                                  {/* Slots */}
                                  {showSlots && (
                                    <div className="space-y-2">
                                      <p className="font-semibold text-foreground">
                                        Attendance Slots
                                      </p>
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
                                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-3"
                                            >
                                              <div className="min-w-0">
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
                                                  · {Math.round(aSec / 60)}m
                                                  actual ·{" "}
                                                  {Math.round(pSec / 60)}m
                                                  payable ·{" "}
                                                  {Math.round(gSec / 60)}m
                                                  unpaid grace ·{" "}
                                                  {s.checkout_method ||
                                                    "manual"}{" "}
                                                  · {s.status}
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
                                                  !dayLocked &&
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
                                                        if (!reason?.trim())
                                                          return;
                                                        void handleAdminSession(
                                                          "close",
                                                          {
                                                            date: s.work_date,
                                                            sessionId: s.id,
                                                            clockOut:
                                                              new Date().toISOString(),
                                                            reason:
                                                              reason.trim(),
                                                          },
                                                        );
                                                      }}
                                                      className="min-h-[36px] text-xs"
                                                    >
                                                      Close
                                                    </Button>
                                                  )}
                                                {data.portal?.active &&
                                                  !dayLocked && (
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
                                                        if (!reason?.trim())
                                                          return;
                                                        void handleAdminSession(
                                                          "cancel",
                                                          {
                                                            date: s.work_date,
                                                            sessionId: s.id,
                                                            reason:
                                                              reason.trim(),
                                                          },
                                                        );
                                                      }}
                                                      className="min-h-[36px] text-xs text-destructive"
                                                    >
                                                      Cancel
                                                    </Button>
                                                  )}
                                              </div>
                                            </div>
                                          );
                                        })
                                      )}
                                    </div>
                                  )}

                                  {/* Daily Work Report (separate from slot topics) */}
                                  {dRep && (
                                    <div className="rounded-lg border border-border bg-background p-3">
                                      <p className="font-semibold text-foreground mb-1">
                                        Daily Work Report
                                      </p>
                                      <p className="whitespace-pre-wrap text-muted-foreground">
                                        {dRep.content}
                                      </p>
                                    </div>
                                  )}

                                  {/* Inline HR Correction Controls for THIS expanded day */}
                                  {data.portal?.active ? (
                                    dayLocked ? (
                                      <div className="flex items-start gap-2 rounded-lg border border-amber-400/60 bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200">
                                        <Lock className="h-4 w-4 shrink-0 mt-0.5" />
                                        <div>
                                          <p className="font-semibold">
                                            Attendance locked for{" "}
                                            {dt.slice(0, 7)}
                                          </p>
                                          <p>
                                            Salary slip{" "}
                                            <b>{dayLocked.slip_number}</b> has
                                            already been issued for this month.
                                            Contact Payroll / HR admin before
                                            making corrections.
                                          </p>
                                        </div>
                                      </div>
                                    ) : (
                                      <div className="grid gap-3 md:grid-cols-2 pt-1">
                                        <form
                                          onSubmit={(e) =>
                                            void handleMarkAttendance(e, dt)
                                          }
                                          className="rounded-lg border border-border bg-background p-3 space-y-2"
                                        >
                                          <p className="font-semibold">
                                            HR Attendance &amp; Override ({dt})
                                          </p>
                                          <div className="grid grid-cols-3 gap-2">
                                            <label className="space-y-1">
                                              <span>Status</span>
                                              <select
                                                value={correctMark}
                                                onChange={(e) =>
                                                  setCorrectMark(
                                                    e.target.value as Day["mark"],
                                                  )
                                                }
                                                className="min-h-[44px] md:min-h-[34px] w-full rounded-md border border-input bg-background px-2 text-base md:text-xs"
                                              >
                                                <option value="present">
                                                  Present
                                                </option>
                                                <option value="absent">
                                                  Absent
                                                </option>
                                                <option value="half">
                                                  Half Day
                                                </option>
                                                <option value="leave">
                                                  Paid Leave
                                                </option>
                                                <option value="unpaid">
                                                  Unpaid Leave
                                                </option>
                                                <option value="off">
                                                  Weekly Off
                                                </option>
                                              </select>
                                            </label>
                                            <label className="space-y-1">
                                              <span>Hours</span>
                                              <Input
                                                type="number"
                                                min={0}
                                                max={24}
                                                step="0.01"
                                                placeholder="Auto"
                                                value={correctHours}
                                                onChange={(e) =>
                                                  setCorrectHours(
                                                    e.target.value,
                                                  )
                                                }
                                                className="min-h-[44px] md:min-h-[34px] text-base md:text-xs"
                                              />
                                            </label>
                                            <label className="space-y-1">
                                              <span>Slots</span>
                                              <Input
                                                type="number"
                                                min={0}
                                                max={100}
                                                placeholder="Auto"
                                                value={correctSessions}
                                                onChange={(e) =>
                                                  setCorrectSessions(
                                                    e.target.value,
                                                  )
                                                }
                                                className="min-h-[44px] md:min-h-[34px] text-base md:text-xs"
                                              />
                                            </label>
                                          </div>
                                          <label className="space-y-1 block">
                                            <span>Correction reason *</span>
                                            <Input
                                              type="text"
                                              placeholder="Required reason for audit log"
                                              value={correctReason}
                                              maxLength={240}
                                              onChange={(e) =>
                                                setCorrectReason(e.target.value)
                                              }
                                              className="min-h-[44px] md:min-h-[34px] text-base md:text-xs"
                                              required
                                            />
                                          </label>
                                          <Button
                                            type="submit"
                                            size="sm"
                                            disabled={mutating}
                                            className="min-h-[44px] md:min-h-[34px] text-xs bg-[#c2410c] text-white hover:bg-[#9a3412]"
                                          >
                                            Save Correction
                                          </Button>
                                        </form>

                                        <form
                                          onSubmit={(e) => {
                                            e.preventDefault();
                                            if (!addSlotReason.trim()) {
                                              setError(
                                                "Reason is required to add a session.",
                                              );
                                              return;
                                            }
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
                                              workTopic:
                                                addSlotTopic.trim() ||
                                                undefined,
                                            });
                                          }}
                                          className="rounded-lg border border-border bg-background p-3 space-y-2"
                                        >
                                          <p className="font-semibold">
                                            Add Missed Slot ({dt})
                                          </p>
                                          <div className="grid grid-cols-2 gap-2">
                                            <label className="space-y-1">
                                              <span>In (IST)</span>
                                              <Input
                                                type="time"
                                                value={addSlotIn}
                                                onChange={(e) =>
                                                  setAddSlotIn(e.target.value)
                                                }
                                                className="min-h-[44px] md:min-h-[34px] text-base md:text-xs"
                                                required
                                              />
                                            </label>
                                            <label className="space-y-1">
                                              <span>Out (IST)</span>
                                              <Input
                                                type="time"
                                                value={addSlotOut}
                                                onChange={(e) =>
                                                  setAddSlotOut(e.target.value)
                                                }
                                                className="min-h-[44px] md:min-h-[34px] text-base md:text-xs"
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
                                              onChange={(e) =>
                                                setAddSlotTopic(e.target.value)
                                              }
                                              className="min-h-[44px] md:min-h-[34px] text-base md:text-xs"
                                            />
                                          </label>
                                          <label className="space-y-1 block">
                                            <span>Reason *</span>
                                            <Input
                                              type="text"
                                              placeholder="Required reason for audit log"
                                              value={addSlotReason}
                                              maxLength={240}
                                              onChange={(e) =>
                                                setAddSlotReason(e.target.value)
                                              }
                                              className="min-h-[44px] md:min-h-[34px] text-base md:text-xs"
                                              required
                                            />
                                          </label>
                                          <Button
                                            type="submit"
                                            size="sm"
                                            variant="outline"
                                            disabled={mutating}
                                            className="min-h-[44px] md:min-h-[34px] text-xs"
                                          >
                                            <Plus className="mr-1 h-3.5 w-3.5" />
                                            Add Missed Slot
                                          </Button>
                                        </form>
                                      </div>
                                    )
                                  ) : (
                                    <p className="text-muted-foreground">
                                      Launch the Employee Portal to enable HR
                                      attendance and slot corrections.
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        },
                      )}
                    </>
                  )}
                </div>
              )}

              {/* TAB 3: WORK REPORTS */}
              {tab === "reports" && data && (
                <div className="space-y-3">
                  {datesInRange.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No dates in selected range.
                    </p>
                  ) : (
                    datesInRange.map((dt) => {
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
                          className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-xs shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-foreground">
                                {dt}
                              </span>
                              <span className="rounded-full bg-muted px-2 py-0.5">
                                {dayRow
                                  ? plainStatusLabel(dayRow.mark)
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
                            <div className="space-y-1 rounded-xl bg-slate-50 p-3">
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
                            <div className="rounded-xl border border-slate-200 p-3">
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
                    })
                  )}
                </div>
              )}

              {/* TAB 4: EARNINGS */}
              {tab === "earnings" && data && canViewSalary && (
                <div className="space-y-4">
                  {monthlySummary && (
                    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-xs shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-slate-900">
                          {salaryTypeLabel} earnings (Rate:{" "}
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
                            Period estimate · {salaryTypeLabel}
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
                            Monthly Estimated (Provisional)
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
                          className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4 text-xs shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">{dt}</span>
                            {showSlots && (
                              <span className="text-muted-foreground">
                                {daily.completed_slots} slots ·{" "}
                                {daily.actual_hours}h actual ·{" "}
                                {daily.payable_hours}h payable
                              </span>
                            )}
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

              {/* TAB 5: SALARY & PAYMENTS (Cards on phone, Table on desktop) */}
              {tab === "slips" && canViewSalary && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">
                      Salary Slips &amp; Payment History
                    </h3>
                    {data?.can_generate_slip && onGenerateSlip && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => onGenerateSlip(employee.id)}
                        className="min-h-[44px] md:min-h-[34px] text-xs bg-[#c2410c] text-white hover:bg-[#9a3412]"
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
                    <>
                      {/* Mobile Cards (< md) */}
                      <div className="space-y-2.5 md:hidden">
                        {slipsState.items.map((slip) => (
                          <div
                            key={slip.id}
                            className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4 text-xs shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-sm">
                                {slip.pay_month}/{slip.pay_year} ·{" "}
                                {slip.slip_number}
                              </span>
                              <span className="rounded-full bg-muted px-2 py-0.5 capitalize">
                                {slip.status}
                              </span>
                            </div>
                            <div className="grid grid-cols-3 gap-2 text-muted-foreground">
                              <span>
                                Gross:{" "}
                                <b className="text-foreground">
                                  {formatMoney(slip.gross_earnings, currency)}
                                </b>
                              </span>
                              <span>
                                Ded:{" "}
                                <b className="text-foreground">
                                  {formatMoney(slip.total_deductions, currency)}
                                </b>
                              </span>
                              <span>
                                Net:{" "}
                                <b className="text-foreground">
                                  {formatMoney(slip.net_pay, currency)}
                                </b>
                              </span>
                            </div>
                            <p className="text-muted-foreground">
                              {slip.payment_method.replace("_", " ")}
                              {slip.payment_date
                                ? ` · ${slip.payment_date}`
                                : ""}
                              {slip.payment_reference
                                ? ` · ${slip.payment_reference}`
                                : ""}
                            </p>
                            <div className="flex flex-wrap gap-2 pt-1">
                              {onViewSlip && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => onViewSlip(slip)}
                                  className="min-h-[44px] text-xs"
                                >
                                  View
                                </Button>
                              )}
                              <a
                                href={`/api/payroll/salary-slips/${slip.id}/pdf`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex min-h-[44px] items-center rounded-md border border-border px-3 text-xs hover:bg-muted"
                              >
                                <Download className="mr-1 h-3.5 w-3.5" />
                                PDF
                              </a>
                              {data?.can_generate_slip &&
                                slip.status === "issued" && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={mutating}
                                    onClick={() => void handleMarkSlipPaid(slip)}
                                    className="min-h-[44px] text-xs"
                                  >
                                    Mark Paid
                                  </Button>
                                )}
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Desktop Table (>= md) */}
                      <div className="hidden overflow-hidden rounded-2xl border border-slate-200 bg-white md:block">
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
                              <th className="py-2.5 px-3 text-right">
                                Actions
                              </th>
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
                                      className="h-8 px-2 text-xs"
                                    >
                                      View
                                    </Button>
                                  )}
                                  <a
                                    href={`/api/payroll/salary-slips/${slip.id}/pdf`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex h-8 items-center rounded-md border border-border px-2 text-xs hover:bg-muted"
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
                                        className="h-8 px-2 text-xs"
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
                    </>
                  )}
                  {slipsState.hasMore && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={slipsState.loading}
                      onClick={() => void handleLoadMoreSlips()}
                      className="min-h-[44px] md:min-h-[34px] text-xs"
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
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={profileState.loading}
                        onClick={() => void handleToggleProfileReveal()}
                        className="min-h-[44px] md:min-h-[34px] text-xs"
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
                          className="min-h-[44px] md:min-h-[34px] text-xs bg-[#c2410c] text-white hover:bg-[#9a3412]"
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
                    <div className="grid gap-3 sm:grid-cols-2 text-xs">
                      <div className="space-y-1.5 rounded-2xl border border-slate-200 bg-white p-4 text-slate-600">
                        <h4 className="mb-2 text-sm font-semibold text-slate-900">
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
                      <div className="space-y-1.5 rounded-2xl border border-slate-200 bg-white p-4 text-slate-600">
                        <h4 className="mb-2 text-sm font-semibold text-slate-900">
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
                      <div className="space-y-1.5 rounded-2xl border border-slate-200 bg-white p-4 text-slate-600 sm:col-span-2">
                        <h4 className="mb-2 text-sm font-semibold text-slate-900">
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
