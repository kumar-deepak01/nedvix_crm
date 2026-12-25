import type { MonthlyProrationPolicy, SalaryType } from "../billing/types";
import { calculateFlexibleSalary, roundMoney } from "../billing/calculations";
export const labels = {
  present: "Present",
  absent: "Absent",
  half: "Half day",
  leave: "Paid leave",
  unpaid: "Unpaid leave",
  off: "Weekly off",
  pending: "Pending",
};
export type Day = {
  work_date: string;
  employee_id: string;
  mark: keyof typeof labels;
  revision: number;
  hours: number | null;
  actual_hours?: number | null;
  payable_hours?: number | null;
  sessions: number | null;
  clock_in?: string | null;
  clock_out?: string | null;
};
export type WorkingSession = {
  id: string;
  work_date: string;
  employee_id: string;
  session_number: number;
  work_topic?: string | null;
  clock_in: string;
  clock_out: string | null;
  scheduled_end_at?: string | null;
  auto_checkout_at?: string | null;
  duration_seconds: number | null;
  payable_seconds?: number | null;
  checkout_method?: "manual" | "auto" | "admin" | null;
  source: "self" | "admin";
  status: "active" | "completed" | "incomplete" | "cancelled";
  work_report?: string | null;
  work_report_updated_at?: string | null;
};
export function isDateLockedBySlip<
  T extends {
    pay_month: number;
    pay_year: number;
    status: string;
    period_start?: string | null;
    period_end?: string | null;
    slip_number?: string;
  },
>(dateStr: string, slips: T[]): T | null {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(5, 7));
  if (!Number.isFinite(y) || !Number.isFinite(m)) return null;
  return (
    slips.find((s) => {
      if (s.status !== "issued" && s.status !== "paid") return false;
      if (s.period_start && s.period_end) {
        return dateStr >= s.period_start && dateStr <= s.period_end;
      }
      return s.pay_year === y && s.pay_month === m;
    }) ?? null
  );
}
export function sessionActualSeconds(
  s: Pick<WorkingSession, "clock_in" | "clock_out" | "duration_seconds" | "status">,
): number {
  if (s.status !== "completed" || !s.clock_out) return 0;
  const sec =
    typeof s.duration_seconds === "number" && Number.isFinite(s.duration_seconds)
      ? s.duration_seconds
      : (Date.parse(s.clock_out) - Date.parse(s.clock_in)) / 1000;
  return Number.isFinite(sec) && sec > 0 ? sec : 0;
}
export function sessionPayableSeconds(
  s: Pick<WorkingSession, "clock_in" | "clock_out" | "duration_seconds" | "payable_seconds" | "status">,
): number {
  if (s.status !== "completed" || !s.clock_out) return 0;
  const actual = sessionActualSeconds(s);
  if (typeof s.payable_seconds === "number" && Number.isFinite(s.payable_seconds)) {
    return Math.min(actual, Math.max(0, s.payable_seconds));
  }
  return actual;
}

export function resolveEffectiveDayStatus(params: {
  date: string;
  day: Pick<Day, "mark"> | undefined;
  daySessions: Pick<WorkingSession, "status" | "clock_out">[];
  weekOff: number;
  joiningDate?: string | null;
}): string {
  const { date, day, daySessions, weekOff, joiningDate } = params;
  if (joiningDate && date < joiningDate) return "before";
  if (day?.mark && day.mark !== "pending") return day.mark;
  if (daySessions.some((s) => s.status === "completed" && Boolean(s.clock_out))) {
    return "present";
  }
  if (daySessions.some((s) => s.status === "active" && !s.clock_out)) {
    return "active";
  }
  if (daySessions.some((s) => s.status === "incomplete")) {
    return "incomplete";
  }
  if (day?.mark === "pending") return "pending";
  return new Date(date + "T00:00:00Z").getUTCDay() === weekOff ? "off" : "missing";
}
export function sumCompletedSessionHours(
  sessions: Pick<WorkingSession, "clock_in" | "clock_out" | "duration_seconds" | "status">[],
): number {
  let totalSeconds = 0;
  for (const s of sessions) {
    totalSeconds += sessionActualSeconds(s);
  }
  return Math.round((totalSeconds / 3600) * 100) / 100;
}
export function sumCompletedPayableSeconds(
  sessions: Pick<WorkingSession, "clock_in" | "clock_out" | "duration_seconds" | "payable_seconds" | "status">[],
): number {
  let totalSeconds = 0;
  for (const s of sessions) {
    totalSeconds += sessionPayableSeconds(s);
  }
  return totalSeconds;
}
export function sumCompletedPayableHours(
  sessions: Pick<WorkingSession, "clock_in" | "clock_out" | "duration_seconds" | "payable_seconds" | "status">[],
): number {
  return Math.round((sumCompletedPayableSeconds(sessions) / 3600) * 100) / 100;
}
export function calculateSlotHourlyEarnings(
  payableSeconds: number,
  hourlyRate: number,
): number {
  if (!Number.isFinite(payableSeconds) || payableSeconds <= 0) return 0;
  if (!Number.isFinite(hourlyRate) || hourlyRate <= 0) return 0;
  return roundMoney((payableSeconds / 3600) * hourlyRate);
}
export type Member = {
  id: string;
  employee_code: string;
  full_name: string;
  designation: string | null;
  joining_date: string | null;
};
export type Pay = Member & {
  salary_rate: number;
  basic_salary: number;
  salary_type: SalaryType;
};
export function period(month: string) {
  const [year, m] = month.split("-").map(Number);
  return { year, m, length: new Date(Date.UTC(year, m, 0)).getUTCDate() };
}
export function monthSummary(
  month: string,
  weekOff: number,
  emp: Pay,
  days: Day[],
  policy: MonthlyProrationPolicy,
  slotSessions?: WorkingSession[],
) {
  const { year, m, length } = period(month);
  const map = new Map(days.map((d) => [d.work_date, d]));
  const allSessionsByDate = new Map<string, WorkingSession[]>();
  const sessionsByDate = new Map<string, WorkingSession[]>();
  if (slotSessions) {
    for (const s of slotSessions) {
      if (s.status === "cancelled") continue;
      const allList = allSessionsByDate.get(s.work_date);
      if (allList) allList.push(s);
      else allSessionsByDate.set(s.work_date, [s]);
      if (s.status !== "completed" || !s.clock_out) continue;
      const list = sessionsByDate.get(s.work_date);
      if (list) list.push(s);
      else sessionsByDate.set(s.work_date, [s]);
    }
  }
  let missing = 0,
    half = 0,
    paidLeave = 0,
    present = 0,
    absent = 0,
    working = 0,
    payableSeconds = 0,
    sessions = 0,
    unitsMissing = false;
  const calendar = Array.from({ length }, (_, i) => {
    const date = month + "-" + String(i + 1).padStart(2, "0"),
      row = map.get(date);
    const mark = resolveEffectiveDayStatus({
      date,
      day: row,
      daySessions: allSessionsByDate.get(date) ?? [],
      weekOff,
      joiningDate: emp.joining_date,
    });
    if (mark === "before" || mark === "off") return mark;
    working++;
    if (
      mark === "pending" ||
      mark === "missing" ||
      mark === "active" ||
      mark === "incomplete"
    )
      missing++;
    else if (mark === "absent" || mark === "unpaid") absent++;
    else if (mark === "leave") paidLeave++;
    else {
      if (mark === "half") half++;
      else present++;
      const daySlots = sessionsByDate.get(date);
      if (
        (emp.salary_type === "hourly" &&
          row?.hours == null &&
          (!daySlots || daySlots.length === 0)) ||
        (emp.salary_type === "per_session" && row?.sessions == null)
      )
        unitsMissing = true;
      const hrOverrodeHours =
        row?.payable_hours != null &&
        row?.hours != null &&
        Number(row.hours) !== Number(row.payable_hours);
      if (daySlots && daySlots.length > 0 && !hrOverrodeHours) {
        payableSeconds += sumCompletedPayableSeconds(daySlots);
      } else {
        payableSeconds += Number(row?.hours || 0) * 3600;
      }
      sessions += Number(row?.sessions || 0);
    }
    return mark;
  });
  const hours = Number((payableSeconds / 3600).toFixed(6));
  const type = emp.salary_type || "fixed_monthly";
  const monthly = [
    "fixed_monthly",
    "internship_stipend",
    "fixed_plus_commission",
  ].includes(type);
  const rate =
    Number(emp.salary_rate) || (monthly ? Number(emp.basic_salary) : 0);
  const denominator =
    policy === "fixed_30" ? 30 : policy === "working_days" ? working : length;
  const lost = absent + half / 2;
  const paid = monthly
    ? Math.max(0, denominator - lost)
    : present + paidLeave + half / 2;
  const blocked = missing
    ? "Complete all attendance first"
    : !working
      ? "No working days"
      : unitsMissing
        ? "Approve hours or sessions first"
        : monthly && calendar.includes("before")
          ? "Review joining month manually"
          : !rate ||
              ["commission", "custom", "fixed_plus_commission"].includes(type)
            ? "Manual payroll review required"
            : null;
  const result = blocked
    ? null
    : calculateFlexibleSalary({
        pay_year: year,
        pay_month: m,
        salary_type: type,
        rate,
        proration_policy: policy,
        working_days: working,
        paid_days: paid,
        hours_worked: hours,
        sessions_count: sessions,
      });
  return {
    month,
    calendar,
    present,
    paidLeave,
    half,
    absent,
    missing,
    working,
    paid,
    lost,
    hours,
    sessions,
    type,
    rate,
    blocked,
    base: result?.gross_earnings ?? null,
  };
}

export type WorkReport = {
  id: string;
  work_date: string;
  employee_id: string;
  content: string;
  submitted_by_type: "employee" | "admin";
  created_at: string;
  updated_at: string;
};

export type MonthSlipSummary = {
  id: string;
  pay_month: number;
  pay_year: number;
  net_pay: number;
  status: string;
  slip_number: string;
};

export type DailyEarningsSummary = {
  date: string;
  status: string;
  completed_slots: number;
  actual_seconds: number;
  actual_hours: number;
  payable_seconds: number;
  payable_hours: number;
  estimated_earnings: number;
  approved_earnings: number | null;
};

export function computeDailyEarningsSummary(params: {
  date: string;
  day: Day | undefined;
  daySessions: WorkingSession[];
  emp: Pay;
  weekOff: number;
  policy: MonthlyProrationPolicy;
  monthWorkingDays: number;
  monthLength: number;
}): DailyEarningsSummary {
  const { date, day, daySessions, emp, weekOff, policy, monthWorkingDays, monthLength } = params;
  const status = resolveEffectiveDayStatus({
    date,
    day,
    daySessions,
    weekOff,
    joiningDate: emp.joining_date,
  });

  const completed = daySessions.filter((s) => s.status === "completed" && s.clock_out);
  let actualSeconds = 0;
  for (const s of completed) actualSeconds += sessionActualSeconds(s);

  const hrOverrodeHours =
    day?.payable_hours != null &&
    day?.hours != null &&
    Number(day.hours) !== Number(day.payable_hours);

  let payableSeconds = 0;
  if (
    status === "absent" ||
    status === "unpaid" ||
    status === "before" ||
    status === "off"
  ) {
    payableSeconds = 0;
  } else if (completed.length > 0 && !hrOverrodeHours) {
    payableSeconds = Math.min(actualSeconds, sumCompletedPayableSeconds(completed));
  } else if (day?.hours != null) {
    payableSeconds = Math.max(0, Number(day.hours) * 3600);
  }

  const type = emp.salary_type || "fixed_monthly";
  const monthly = ["fixed_monthly", "internship_stipend", "fixed_plus_commission"].includes(type);
  const rate = Number(emp.salary_rate) || (monthly ? Number(emp.basic_salary) : 0);

  let estimated = 0;
  if (rate > 0 && status !== "absent" && status !== "unpaid" && status !== "before" && status !== "missing") {
    if (type === "hourly") {
      estimated = calculateSlotHourlyEarnings(payableSeconds, rate);
    } else if (type === "daily") {
      if (status === "present" || status === "leave") estimated = roundMoney(rate);
      else if (status === "half") estimated = roundMoney(rate / 2);
    } else if (monthly) {
      const denom = policy === "fixed_30" ? 30 : policy === "working_days" ? Math.max(1, monthWorkingDays) : monthLength;
      if (status === "present" || status === "leave" || status === "off") {
        if (status !== "off" || policy !== "working_days") {
          estimated = roundMoney(rate / denom);
        }
      } else if (status === "half") {
        estimated = roundMoney(rate / denom / 2);
      }
    } else if (type === "per_session" && day?.sessions != null && (status === "present" || status === "half")) {
      estimated = roundMoney(Number(day.sessions) * rate);
    }
  }

  const isApprovedStatus =
    day?.mark !== "pending" &&
    (status === "present" ||
      status === "half" ||
      status === "leave" ||
      status === "absent" ||
      status === "unpaid");
  return {
    date,
    status,
    completed_slots: completed.length,
    actual_seconds: actualSeconds,
    actual_hours: Math.round((actualSeconds / 3600) * 100) / 100,
    payable_seconds: payableSeconds,
    payable_hours: Math.round((payableSeconds / 3600) * 100) / 100,
    estimated_earnings: estimated,
    approved_earnings: isApprovedStatus ? estimated : null,
  };
}

export function computeMonthlyEarningsBreakdown(params: {
  month: string;
  weekOff: number;
  emp: Pay;
  days: Day[];
  policy: MonthlyProrationPolicy;
  sessions: WorkingSession[];
  slips: MonthSlipSummary[];
}) {
  const { month, weekOff, emp, days, policy, sessions, slips } = params;
  const summary = monthSummary(month, weekOff, emp, days, policy, sessions);
  const { year, m, length } = period(month);
  const dayMap = new Map(days.map((d) => [d.work_date, d]));
  const sessMap = new Map<string, WorkingSession[]>();
  for (const s of sessions) {
    if (!s.work_date.startsWith(month) || s.status === "cancelled") continue;
    const list = sessMap.get(s.work_date);
    if (list) list.push(s);
    else sessMap.set(s.work_date, [s]);
  }

  let completedSlots = 0;
  let actualSeconds = 0;
  let payableSeconds = 0;
  let estimatedMonthlyEarnings = 0;

  for (let i = 1; i <= length; i++) {
    const date = `${month}-${String(i).padStart(2, "0")}`;
    const dSess = sessMap.get(date) ?? [];
    const daily = computeDailyEarningsSummary({
      date,
      day: dayMap.get(date),
      daySessions: dSess,
      emp,
      weekOff,
      policy,
      monthWorkingDays: summary.working,
      monthLength: length,
    });
    completedSlots += daily.completed_slots;
    actualSeconds += daily.actual_seconds;
    payableSeconds += daily.payable_seconds;
    estimatedMonthlyEarnings = roundMoney(estimatedMonthlyEarnings + daily.estimated_earnings);
  }

  if (emp.salary_type === "hourly" && summary.rate > 0) {
    estimatedMonthlyEarnings = calculateSlotHourlyEarnings(payableSeconds, summary.rate);
  }

  const monthSlips = slips.filter((s) => s.pay_year === year && s.pay_month === m);
  const paidSalary = roundMoney(
    monthSlips
      .filter((s) => s.status === "paid")
      .reduce((acc, s) => acc + Number(s.net_pay || 0), 0),
  );
  const issuedSalary = roundMoney(
    monthSlips
      .filter((s) => s.status === "issued")
      .reduce((acc, s) => acc + Number(s.net_pay || 0), 0),
  );
  const approvedSalary = summary.base !== null ? summary.base : monthSlips.length > 0 ? roundMoney(paidSalary + issuedSalary) : null;

  return {
    ...summary,
    completed_slots: completedSlots,
    actual_hours: Math.round((actualSeconds / 3600) * 100) / 100,
    payable_hours: Math.round((payableSeconds / 3600) * 100) / 100,
    payable_seconds: payableSeconds,
    estimated_monthly_earnings: estimatedMonthlyEarnings,
    approved_salary: approvedSalary,
    paid_salary: paidSalary,
    outstanding_salary: issuedSalary,
    leave_days: summary.paidLeave + summary.calendar.filter((x) => x === "unpaid").length,
    weekly_offs: summary.calendar.filter((x) => x === "off").length,
  };
}

export type DateRangePreset =
  | "today"
  | "yesterday"
  | "this_week"
  | "this_month"
  | "last_month"
  | "custom";

function shiftIsoDate(iso: string, deltaDays: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export function resolveDateRangePreset(
  preset: Exclude<DateRangePreset, "custom">,
  todayIso: string,
): { from: string; to: string } {
  if (preset === "today") return { from: todayIso, to: todayIso };
  if (preset === "yesterday") {
    const y = shiftIsoDate(todayIso, -1);
    return { from: y, to: y };
  }
  if (preset === "this_week") {
    const dayOfWeek = new Date(todayIso + "T00:00:00Z").getUTCDay();
    const diffToMon = (dayOfWeek + 6) % 7;
    return { from: shiftIsoDate(todayIso, -diffToMon), to: todayIso };
  }
  if (preset === "this_month") {
    return { from: todayIso.slice(0, 7) + "-01", to: todayIso };
  }
  // last_month
  const [y, m] = todayIso.slice(0, 7).split("-").map(Number);
  const prevYear = m === 1 ? y - 1 : y;
  const prevMonth = m === 1 ? 12 : m - 1;
  const ym = `${prevYear}-${String(prevMonth).padStart(2, "0")}`;
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(period(ym).length).padStart(2, "0")}`,
  };
}

export function enumerateDatesDesc(fromIso: string, toIso: string): string[] {
  if (!fromIso || !toIso || fromIso > toIso) return [];
  const out: string[] = [];
  let cur = toIso;
  for (let guard = 0; guard < 95 && cur >= fromIso; guard++) {
    out.push(cur);
    cur = shiftIsoDate(cur, -1);
  }
  return out;
}

export function maskSensitiveId(
  value: string | null | undefined,
  visibleTail = 4,
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= visibleTail) return "X".repeat(trimmed.length);
  return "X".repeat(trimmed.length - visibleTail) + trimmed.slice(-visibleTail);
}

export type EmployeeProfileData = {
  id: string;
  employee_code: string;
  full_name: string;
  designation: string | null;
  department: string | null;
  email: string | null;
  phone: string | null;
  whatsapp_country_code: string;
  whatsapp_number: string | null;
  whatsapp_consent: boolean;
  whatsapp_verified: boolean;
  joining_date: string | null;
  employment_type: string;
  status: string;
  salary_type: SalaryType;
  salary_rate: number;
  basic_salary: number;
  payment_method: string;
  upi_id: string | null;
  bank_details: {
    bank_name?: string;
    account_holder?: string;
    account_number?: string;
    ifsc_code?: string;
    branch?: string;
  };
  pan: string | null;
  uan: string | null;
  updated_at?: string;
  masked: boolean;
};

export type FinalizedSlipCoverage = {
  id: string;
  slip_number: string;
  pay_month: number;
  pay_year: number;
  period_start?: string | null;
  period_end?: string | null;
  gross_earnings?: number;
  net_pay: number;
  paid_amount?: number | null;
  status: string;
  payment_date?: string | null;
};

export type CoverageGap = {
  from: string;
  to: string;
  days: number;
};

export function findUnpaidCoverageGaps(
  from: string,
  to: string,
  finalizedSlips: FinalizedSlipCoverage[],
  joiningDate?: string | null,
): CoverageGap[] {
  if (!from || !to || from > to) return [];
  const start = joiningDate && joiningDate > from ? joiningDate : from;
  if (start > to) return [];
  const dates = enumerateDatesDesc(start, to).reverse();
  const gaps: CoverageGap[] = [];
  let gapStart: string | null = null;
  let gapCount = 0;
  let prevDt = "";
  for (const dt of dates) {
    const locked = isDateLockedBySlip(dt, finalizedSlips);
    if (!locked) {
      if (!gapStart) gapStart = dt;
      gapCount += 1;
      prevDt = dt;
    } else if (gapStart) {
      gaps.push({ from: gapStart, to: prevDt, days: gapCount });
      gapStart = null;
      gapCount = 0;
    }
  }
  if (gapStart) {
    gaps.push({ from: gapStart, to: prevDt, days: gapCount });
  }
  return gaps;
}

export function computeRangePayrollPreview(args: {
  from: string;
  to: string;
  today: string;
  weekOff: number;
  emp: Pay;
  days: Day[];
  sessions: WorkingSession[];
  policy: MonthlyProrationPolicy;
  finalizedSlips: FinalizedSlipCoverage[];
}) {
  const { from, to, today, weekOff, emp, days, sessions, policy, finalizedSlips } =
    args;
  const effectiveTo = to > today ? today : to;
  const allDates =
    from <= effectiveTo ? enumerateDatesDesc(from, effectiveTo).reverse() : [];
  const joinDate = emp.joining_date ?? null;
  const postJoinDates = allDates.filter((dt) => !joinDate || dt >= joinDate);

  const finalizedForOverlap = finalizedSlips.filter(
    (s) => s.status === "issued" || s.status === "paid",
  );
  const hasLegacyUnscopedSlip = finalizedForOverlap.some(
    (s) => !s.period_start || !s.period_end,
  );

  const eligibleDates: string[] = [];
  const lockedDates: string[] = [];
  for (const dt of postJoinDates) {
    if (isDateLockedBySlip(dt, finalizedForOverlap)) lockedDates.push(dt);
    else eligibleDates.push(dt);
  }

  const refMonth = from.slice(0, 7);
  const monthInfo = monthSummary(
    refMonth,
    weekOff,
    emp,
    days,
    policy,
    sessions,
  );

  let paidDays = 0;
  let actualSec = 0;
  let payableSec = 0;
  let sessionsCount = 0;
  let excludedEarnings = 0;

  for (const dt of postJoinDates) {
    const dayRow = days.find((d) => d.work_date === dt);
    const dSess = sessions.filter(
      (s) => s.work_date === dt && s.status !== "cancelled",
    );
    const daily = computeDailyEarningsSummary({
      date: dt,
      day: dayRow,
      daySessions: dSess,
      emp,
      weekOff,
      policy,
      monthWorkingDays: monthInfo.working,
      monthLength: period(refMonth).length,
    });
    if (lockedDates.includes(dt)) {
      excludedEarnings += daily.estimated_earnings;
      continue;
    }
    if (dayRow?.mark === "present" || dayRow?.mark === "leave") paidDays += 1;
    else if (dayRow?.mark === "half") paidDays += 0.5;
    actualSec += daily.actual_seconds;
    payableSec += daily.payable_seconds;
    sessionsCount += daily.completed_slots;
  }

  const actualHours = Number((actualSec / 3600).toFixed(2));
  const payableHours = Number((payableSec / 3600).toFixed(2));
  const rate = Number(emp.salary_rate || emp.basic_salary || 0);
  const st = emp.salary_type;

  let baseEarnings = 0;
  if (st === "hourly") {
    baseEarnings = calculateSlotHourlyEarnings(payableSec, rate);
  } else if (st === "daily") {
    baseEarnings = roundMoney(rate * paidDays);
  } else if (st === "per_session") {
    baseEarnings = roundMoney(rate * sessionsCount);
  } else if (
    st === "fixed_monthly" ||
    st === "internship_stipend" ||
    st === "fixed_plus_commission"
  ) {
    const denom =
      policy === "fixed_30"
        ? 30
        : policy === "calendar_days"
          ? period(refMonth).length
          : Math.max(1, monthInfo.working);
    baseEarnings = roundMoney((rate * paidDays) / Math.max(1, denom));
  } else {
    baseEarnings = 0;
  }

  const previouslyPaidTotal = roundMoney(
    finalizedForOverlap
      .filter((s) => s.status === "paid")
      .reduce((acc, s) => acc + Number(s.net_pay || 0), 0),
  );

  const unpaidGaps = findUnpaidCoverageGaps(
    from,
    effectiveTo,
    finalizedForOverlap,
    joinDate,
  );

  return {
    period_start: from,
    period_end: to,
    effective_to: effectiveTo,
    eligible_dates: eligibleDates,
    locked_dates: lockedDates,
    working_days: postJoinDates.filter(
      (dt) => new Date(dt + "T00:00:00Z").getUTCDay() !== weekOff,
    ).length,
    paid_days: paidDays,
    actual_hours: actualHours,
    payable_hours: payableHours,
    sessions_count: sessionsCount,
    salary_type: st,
    rate,
    base_earnings: baseEarnings,
    excluded_earnings: roundMoney(excludedEarnings),
    previously_paid_total: previouslyPaidTotal,
    finalized_slips: finalizedForOverlap,
    unpaid_gaps: unpaidGaps,
    has_legacy_unscoped_slip: hasLegacyUnscopedSlip,
    blocked:
      eligibleDates.length === 0
        ? "All dates in this range are already covered by finalized salary slips."
        : null,
  };
}

export type DayReportStatus =
  | "Report Saved"
  | "Partially Saved"
  | "Pending Report"
  | "No Report";

export function computeDayReportStatus(params: {
  sessions: Pick<WorkingSession, "status" | "work_report">[];
  dailyReport?: { content?: string | null } | null;
  dayStatus: string;
}): DayReportStatus {
  const activeOrCompleted = params.sessions.filter(
    (s) => s.status !== "cancelled",
  );
  if (activeOrCompleted.length > 0) {
    const savedCount = activeOrCompleted.filter((s) =>
      Boolean(s.work_report && s.work_report.trim()),
    ).length;
    if (savedCount === activeOrCompleted.length) return "Report Saved";
    if (savedCount > 0) return "Partially Saved";
    return "Pending Report";
  }
  if (params.dailyReport?.content?.trim()) return "Report Saved";
  if (params.dayStatus === "present" || params.dayStatus === "half") {
    return "Pending Report";
  }
  return "No Report";
}

export type DatePaymentStatus =
  | "Estimated"
  | "Unpaid"
  | "Partially Paid"
  | "Paid"
  | "No Earnings";

export function computeDatePaymentStatus<
  T extends {
    pay_month: number;
    pay_year: number;
    status: string;
    period_start?: string | null;
    period_end?: string | null;
    slip_number?: string;
    net_pay?: number;
  },
>(params: {
  date: string;
  estimatedEarnings: number;
  slips: T[];
}): {
  payment_status: DatePaymentStatus;
  slip_number: string | null;
  is_finalized: boolean;
  is_single_day_slip: boolean;
  recorded_slip_net_pay: number | null;
} {
  const slip = isDateLockedBySlip(params.date, params.slips);
  if (slip) {
    const isSingleDay = Boolean(
      slip.period_start &&
        slip.period_end &&
        slip.period_start === slip.period_end,
    );
    return {
      payment_status: slip.status === "paid" ? "Paid" : "Unpaid",
      slip_number: slip.slip_number ?? null,
      is_finalized: true,
      is_single_day_slip: isSingleDay,
      recorded_slip_net_pay:
        typeof slip.net_pay === "number" ? roundMoney(slip.net_pay) : null,
    };
  }
  if (params.estimatedEarnings <= 0) {
    return {
      payment_status: "No Earnings",
      slip_number: null,
      is_finalized: false,
      is_single_day_slip: false,
      recorded_slip_net_pay: null,
    };
  }
  return {
    payment_status: "Estimated",
    slip_number: null,
    is_finalized: false,
    is_single_day_slip: false,
    recorded_slip_net_pay: null,
  };
}
