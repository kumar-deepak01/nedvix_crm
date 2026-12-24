import type { MonthlyProrationPolicy, SalaryType } from "../billing/types";
import { calculateFlexibleSalary } from "../billing/calculations";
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
  sessions: number | null;
  clock_in?: string | null;
  clock_out?: string | null;
};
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
) {
  const { year, m, length } = period(month);
  const map = new Map(days.map((d) => [d.work_date, d]));
  let missing = 0,
    half = 0,
    paidLeave = 0,
    present = 0,
    absent = 0,
    working = 0,
    hours = 0,
    sessions = 0,
    unitsMissing = false;
  const calendar = Array.from({ length }, (_, i) => {
    const date = month + "-" + String(i + 1).padStart(2, "0"),
      row = map.get(date);
    if (emp.joining_date && date < emp.joining_date) return "before";
    const mark =
      row?.mark ?? (new Date(date).getUTCDay() === weekOff ? "off" : "missing");
    if (mark === "off") return mark;
    working++;
    if (mark === "pending" || mark === "missing") missing++;
    else if (mark === "absent" || mark === "unpaid") absent++;
    else if (mark === "leave") paidLeave++;
    else {
      if (mark === "half") half++;
      else present++;
      if (
        (emp.salary_type === "hourly" && row?.hours == null) ||
        (emp.salary_type === "per_session" && row?.sessions == null)
      )
        unitsMissing = true;
      hours += Number(row?.hours || 0);
      sessions += Number(row?.sessions || 0);
    }
    return mark;
  });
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
