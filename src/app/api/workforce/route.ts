import {
  randomBytes,
  createHash,
  scrypt,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { requireBillingPermission } from "@/lib/billing/permissions";
import { resolveOrgBranding } from "@/lib/billing/branding";
import {
  generateSalarySlipPdf,
  buildSalarySlipFilename,
} from "@/lib/billing/pdf";
import { maskBankAccountNumber } from "@/lib/billing/calculations";
import type { PayrollSalarySlip } from "@/lib/billing/types";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";
import {
  computeRangePayrollPreview,
  maskSensitiveId,
  monthSummary,
  period,
} from "@/lib/workforce/month";

export const runtime = "nodejs";
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{2,47}$/);
const month = z.string().regex(/^20\d\d-(0[1-9]|1[012])$/);
const id = z.string().uuid(),
  day = z.iso.date();
const secret = () => randomBytes(32).toString("hex");
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const derive = (value: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      value,
      salt,
      64,
      { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 },
      (err, buf) => (err ? reject(err) : resolve(buf)),
    ),
  );
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers });
const deny = (error = "Access unavailable", status = 403) =>
  json({ error }, status);
const profile =
  "id,employee_code,full_name,designation,department,status,joining_date,updated_at";
const pay =
  "id,employee_code,full_name,designation,department,status,joining_date,basic_salary,salary_type,salary_rate,updated_at";
const fullProfileCols =
  "id,employee_code,full_name,designation,department,email,phone,whatsapp_country_code,whatsapp_number,whatsapp_consent,whatsapp_verified,joining_date,employment_type,status,salary_type,salary_rate,basic_salary,payment_method,upi_id,bank_details,pan,uan,updated_at";
const fields =
  "work_date,employee_id,mark,revision,hours,actual_hours,payable_hours,sessions,clock_in,clock_out";
const sessionFields =
  "id,work_date,employee_id,session_number,work_topic,clock_in,clock_out,scheduled_end_at,auto_checkout_at,duration_seconds,payable_seconds,checkout_method,source,status";
const sessionFieldsWithReport = `${sessionFields},work_report,work_report_updated_at`;
const reportFields =
  "id,work_date,employee_id,content,submitted_by_type,created_at,updated_at";
function parseBoundedRange(fromRaw: unknown, toRaw: unknown) {
  const from = day.parse(fromRaw);
  const to = day.parse(toRaw);
  if (from > to) throw new Error("Invalid range");
  const diffDays =
    (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) /
    86_400_000;
  if (diffDays > 93) throw new Error("Range exceeds 93 days");
  return { from, to };
}
function mapPunchError(err: { code?: string; message?: string }): {
  message: string;
  status: number;
} {
  const msg = err.message ?? "";
  if (msg.includes("Work topic required")) {
    return {
      message: "Please enter your Class Topic / Planned Work before checking in.",
      status: 400,
    };
  }
  if (msg.includes("Target session already closed or superseded")) {
    return {
      message: "This working slot has already been closed or superseded. Refreshing state.",
      status: 409,
    };
  }
  if (msg.includes("Work reports disabled")) {
    return { message: "Daily work reports are disabled by your organisation.", status: 403 };
  }
  if (msg.includes("Work report cannot be empty")) {
    return { message: "Please enter your daily work report before saving.", status: 400 };
  }
  if (msg.includes("Work report exceeds 4000 characters")) {
    return { message: "Work report cannot exceed 4,000 characters.", status: 400 };
  }
  if (msg.includes("Future work report not allowed")) {
    return { message: "Cannot submit a work report for a future date.", status: 400 };
  }
  if (msg.includes("Work report unavailable before joining date")) {
    return { message: "Work report is unavailable before your joining date.", status: 409 };
  }
  if (msg.includes("Self check-in disabled")) {
    return { message: "Self check-in is disabled by your organisation.", status: 403 };
  }
  if (msg.includes("Payroll period locked")) {
    return {
      message: "Attendance is locked because a salary slip has already been issued for this period.",
      status: 409,
    };
  }
  if (msg.includes("Already checked in")) {
    return { message: "You are already checked in.", status: 409 };
  }
  if (msg.includes("Single session limit reached")) {
    return { message: "Single check-in mode allows only one session per day.", status: 409 };
  }
  if (msg.includes("Already marked by HR")) {
    return { message: "Today's attendance has already been recorded by HR.", status: 409 };
  }
  if (msg.includes("Open session from previous date")) {
    return {
      message: "You have an unclosed session from a previous date. Check out first or contact HR.",
      status: 409,
    };
  }
  if (msg.includes("No open check-in")) {
    return { message: "No active check-in session found.", status: 409 };
  }
  if (msg.includes("Attendance unavailable before joining date")) {
    return { message: "Attendance is unavailable before your joining date.", status: 409 };
  }
  if (msg.includes("Session invalid or portal inactive")) {
    return { message: "Portal session is invalid or inactive. Please sign in again.", status: 401 };
  }
  if (err.code === "23P01") {
    return { message: "Session times overlap an existing working session.", status: 409 };
  }
  if (err.code === "23505") {
    return { message: "A session already exists for this check-in.", status: 409 };
  }
  return { message: "Punch unavailable. Refresh or contact HR.", status: 409 };
}
const edits = z
  .array(
    z.object({
      employee_id: id,
      mark: z.enum(["present", "absent", "half", "leave", "unpaid", "off"]),
      hours: z.number().min(0).max(24).nullable(),
      sessions: z.number().int().min(0).max(100).nullable(),
      revision: z.number().int().nonnegative(),
      reason: z.string().trim().max(240),
    }),
  )
  .min(1)
  .max(200);
const today = (tz: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: tz }).format(new Date());
export async function POST(req: NextRequest) {
  if (
    req.headers.get("origin") !== req.nextUrl.origin ||
    req.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    return deny();
  try {
    const b = z.record(z.string(), z.unknown()).parse(await req.json());
    const op = z.string().parse(b.op),
      db = supabaseAdmin();
    if (
      [
        "settings",
        "delegate",
        "configure",
        "invite",
        "disable",
        "register",
        "save",
        "calculate",
        "session_admin",
        "admin_profile",
        "admin_slips",
      ].includes(op) ||
      (op === "history" && Boolean(b.employee))
    ) {
      const { ctx, permissions } = await requireBillingPermission(
        op === "calculate" ? "payroll.generate" : "attendance.manage",
      );
      const a = ctx.accountId,
        owner = ctx.role === "owner";
      const [p, org] = await Promise.all([
        db
          .from("workforce_portals")
          .select("*")
          .eq("account_id", a)
          .maybeSingle(),
        resolveOrgBranding(db, a),
      ]);
      if (p.error) throw p.error;
      const portal = p.data;
      const allowNewPortalSlug = op === "configure" && !portal && owner;
      if (
        (b.slug && !allowNewPortalSlug && portal?.slug !== b.slug) ||
        (b.account && b.account !== a)
      )
        return deny();
      if (op === "delegate") {
        if (!owner) return deny();
        const { error } = await db.rpc("workforce_delegate", {
          a,
          u: ctx.userId,
          e: id.parse(b.user),
          enabled: z.boolean().parse(b.enabled),
        });
        return error
          ? deny("Enter a valid staff profile ID for this workspace.", 400)
          : json({ ok: true });
      }
      if (op === "configure") {
        if (!owner) return deny();
        const input = z
          .object({
            slug,
            active: z.boolean(),
            self_service: z.boolean(),
            weekly_off: z.number().int().min(0).max(6),
            revision: z.number().int(),
            attendance_mode: z.enum(["single", "multiple"]).optional(),
            work_reports_enabled: z.boolean().optional(),
            full_day_min_hours: z.number().positive().max(24).nullable().optional(),
            half_day_min_hours: z.number().positive().max(24).nullable().optional(),
            slot_based_enabled: z.boolean().optional(),
            slot_duration_minutes: z.number().int().min(15).max(720).optional(),
            grace_period_minutes: z.number().int().min(0).max(60).optional(),
            auto_checkout_enabled: z.boolean().optional(),
            require_work_topic: z.boolean().optional(),
          })
          .parse(b);
        const { revision, ...values } = input;
        const q = portal
          ? db
              .from("workforce_portals")
              .update(values)
              .eq("account_id", a)
              .eq("revision", revision)
          : db.from("workforce_portals").insert({ ...values, account_id: a });
        const { error } = await q.select("slug").single();
        return error
          ? deny(
              "Check slug and revision. Weekly off is locked after the first register entry.",
              409,
            )
          : json({ ok: true });
      }
      if (op === "settings")
        return json({
          portal,
          owner,
          account: a,
          timezone: org.timezone,
          today: today(org.timezone),
          name: org.accountName,
        });
      if (op === "history") {
        const e = id.parse(b.employee);
        const { from, to } = parseBoundedRange(b.from, b.to);
        const canViewSalary = permissions.has("payroll.view");
        const curDate = today(org.timezone);
        const { year: curYear, m: curMonth } = period(curDate.slice(0, 7));
        if (portal?.active) {
          await db.rpc("workforce_reconcile_expired_sessions", { a, e });
        }
        const years = Array.from(
          new Set([curYear, Number(from.slice(0, 4)), Number(to.slice(0, 4))]),
        );
        const [empRes, days, sessions, reports, activeRes, monthlySlipsRes] =
          await Promise.all([
            db
              .from("payroll_employees")
              .select(canViewSalary ? pay : profile)
              .eq("account_id", a)
              .eq("id", e)
              .single(),
            db
              .from("workforce_days")
              .select(fields)
              .eq("account_id", a)
              .eq("employee_id", e)
              .gte("work_date", from)
              .lte("work_date", to)
              .order("work_date", { ascending: false }),
            db
              .from("workforce_sessions")
              .select(sessionFields)
              .eq("account_id", a)
              .eq("employee_id", e)
              .gte("work_date", from)
              .lte("work_date", to)
              .neq("status", "cancelled")
              .order("clock_in", { ascending: true }),
            db
              .from("workforce_work_reports")
              .select(reportFields)
              .eq("account_id", a)
              .eq("employee_id", e)
              .gte("work_date", from)
              .lte("work_date", to)
              .order("work_date", { ascending: false }),
            db
              .from("workforce_sessions")
              .select(sessionFields)
              .eq("account_id", a)
              .eq("employee_id", e)
              .eq("status", "active")
              .is("clock_out", null)
              .maybeSingle(),
            canViewSalary
              ? db
                  .from("payroll_salary_slips")
                  .select(
                    "id,slip_number,pay_month,pay_year,period_start,period_end,issue_date,gross_earnings,total_deductions,net_pay,status,payment_date",
                  )
                  .eq("account_id", a)
                  .eq("employee_id", e)
                  .in("pay_year", years)
                  .in("status", ["issued", "paid"])
              : Promise.resolve({ data: [], error: null }),
          ]);
        let monthlySlipsFallback: {
          data: unknown[] | null;
          error: { code?: string; message?: string } | null;
        } | null = null;
        if (monthlySlipsRes.error?.code === "42703" && canViewSalary) {
          monthlySlipsFallback = await db
            .from("payroll_salary_slips")
            .select(
              "id,slip_number,pay_month,pay_year,issue_date,gross_earnings,total_deductions,net_pay,status,payment_date",
            )
            .eq("account_id", a)
            .eq("employee_id", e)
            .in("pay_year", years)
            .in("status", ["issued", "paid"]);
        }
        const effectiveSlipsRes = monthlySlipsFallback ?? monthlySlipsRes;
        if (
          empRes.error ||
          !empRes.data ||
          days.error ||
          sessions.error ||
          reports.error ||
          activeRes.error ||
          effectiveSlipsRes.error
        )
          return deny();
        const allPeriodSlips = (effectiveSlipsRes.data ?? []) as Array<{
          id: string;
          slip_number: string;
          pay_month: number;
          pay_year: number;
          period_start?: string | null;
          period_end?: string | null;
          issue_date: string;
          gross_earnings: number;
          total_deductions: number;
          net_pay: number;
          status: string;
          payment_date: string | null;
        }>;
        const curMonthSlips = allPeriodSlips.filter(
          (s) => s.pay_year === curYear && s.pay_month === curMonth,
        );
        const lockedPeriods = allPeriodSlips.map((s) => ({
          pay_year: s.pay_year,
          pay_month: s.pay_month,
          period_start: s.period_start ?? null,
          period_end: s.period_end ?? null,
          slip_number: s.slip_number,
        }));
        return json({
          employee: empRes.data,
          can_view_salary: canViewSalary,
          can_manage_employees: permissions.has("payroll.manage"),
          can_generate_slip: permissions.has("payroll.generate"),
          timezone: org.timezone,
          today: curDate,
          weekly_off: portal?.weekly_off ?? 0,
          proration_policy:
            org.settings.monthly_proration_policy ?? "calendar_days",
          portal: portal
            ? {
                active: Boolean(portal.active),
                attendance_mode: portal.attendance_mode ?? "single",
                work_reports_enabled: portal.work_reports_enabled ?? true,
                slot_based_enabled: Boolean(portal.slot_based_enabled),
                slot_duration_minutes: portal.slot_duration_minutes ?? 90,
                grace_period_minutes: portal.grace_period_minutes ?? 5,
                auto_checkout_enabled: Boolean(portal.auto_checkout_enabled),
                require_work_topic: Boolean(portal.require_work_topic),
              }
            : null,
          days: days.data ?? [],
          sessions: sessions.data ?? [],
          work_reports: reports.data ?? [],
          active_session: activeRes.data ?? null,
          ...(canViewSalary
            ? {
                monthly_slips: curMonthSlips,
                locked_periods: lockedPeriods,
              }
            : {}),
        });
      }
      if (op === "admin_profile") {
        if (!permissions.has("payroll.view")) return deny();
        const e = id.parse(b.employee);
        const reveal = b.reveal === true;
        const { data: prof, error: profErr } = await db
          .from("payroll_employees")
          .select(fullProfileCols)
          .eq("account_id", a)
          .eq("id", e)
          .maybeSingle();
        if (profErr) throw profErr;
        if (!prof) return deny();
        const rawBank = (prof.bank_details ?? {}) as Record<string, unknown>;
        const rawAcct =
          typeof rawBank.account_number === "string"
            ? rawBank.account_number
            : null;
        return json({
          profile: {
            ...prof,
            bank_details: {
              ...rawBank,
              account_number: reveal
                ? rawAcct
                : rawAcct
                  ? maskBankAccountNumber(rawAcct)
                  : null,
            },
            pan: reveal ? prof.pan : maskSensitiveId(prof.pan as string | null),
            uan: reveal ? prof.uan : maskSensitiveId(prof.uan as string | null),
            masked: !reveal,
          },
        });
      }
      if (op === "admin_slips") {
        if (!permissions.has("payroll.view")) return deny();
        const e = id.parse(b.employee);
        const limit = z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .default(12)
          .parse(b.limit);
        const offset = z
          .number()
          .int()
          .min(0)
          .max(500)
          .optional()
          .default(0)
          .parse(b.offset);
        const { data: rows, error: slipErr } = await db
          .from("payroll_salary_slips")
          .select("*, items:payroll_salary_slip_items(*)")
          .eq("account_id", a)
          .eq("employee_id", e)
          .order("pay_year", { ascending: false })
          .order("pay_month", { ascending: false })
          .order("created_at", { ascending: false })
          .range(offset, offset + limit);
        if (slipErr) throw slipErr;
        const list = rows ?? [];
        return json({
          slips: list.slice(0, limit),
          has_more: list.length > limit,
        });
      }
      if (!portal?.active)
        return deny("The owner must launch the portal first.");
      if (op === "save") {
        const { error } = await db.rpc("workforce_mark", {
          a,
          u: ctx.userId,
          d: day.parse(b.date),
          changes: edits.parse(b.changes),
        });
        return error
          ? deny(
              "Check date, correction reason and issued slips. Reload before retrying.",
              409,
            )
          : json({ ok: true });
      }
      if (op === "register") {
        const d = day.parse(b.date);
        await db.rpc("workforce_reconcile_expired_sessions", { a, e: null });
        const [staff, days, sessions, reports, access] = await Promise.all([
          db
            .from("payroll_employees")
            .select(profile)
            .eq("account_id", a)
            .eq("status", "active")
            .order("full_name")
            .limit(201),
          db
            .from("workforce_days")
            .select(fields)
            .eq("account_id", a)
            .eq("work_date", d),
          db
            .from("workforce_sessions")
            .select(sessionFields)
            .eq("account_id", a)
            .eq("work_date", d)
            .neq("status", "cancelled")
            .order("clock_in", { ascending: true }),
          db
            .from("workforce_work_reports")
            .select(reportFields)
            .eq("account_id", a)
            .eq("work_date", d),
          owner
            ? db
                .from("workforce_access")
                .select("employee_id,enabled,expires")
                .eq("account_id", a)
            : Promise.resolve({ data: [], error: null }),
        ]);
        if (staff.error || days.error || sessions.error || reports.error || access.error)
          throw Error();
        if (staff.data.length > 200)
          return deny(
            "Register currently supports up to 200 active employees.",
            409,
          );
        return json({
          staff: staff.data,
          days: days.data,
          sessions: sessions.data ?? [],
          reports: reports.data ?? [],
          access: access.data,
        });
      }
      if (op === "session_admin") {
        const e = id.parse(b.employee);
        const action = z.enum(["add", "close", "cancel"]).parse(b.action);
        const { data, error } = await db.rpc("workforce_admin_session", {
          a,
          u: ctx.userId,
          e,
          op: action,
          d: day.parse(b.date),
          p_session_id: b.session_id ? id.parse(b.session_id) : null,
          p_clock_in: typeof b.clock_in === "string" ? b.clock_in : null,
          p_clock_out: typeof b.clock_out === "string" ? b.clock_out : null,
          p_reason: z.string().trim().min(1).max(240).parse(b.reason),
          p_work_topic:
            typeof b.work_topic === "string"
              ? z.string().trim().max(240).parse(b.work_topic)
              : null,
        });
        if (error) {
          console.error("[workforce:session_admin]", {
            accountId: a,
            employeeId: e,
            action,
            code: error.code ?? null,
            message: error.message,
          });
          const mapped = mapPunchError(error);
          return deny(mapped.message, mapped.status);
        }
        return json({ ok: true, ...(data as Record<string, unknown>) });
      }
      const e = id.parse(b.employee);
      const emp = await db
        .from("payroll_employees")
        .select(pay)
        .eq("account_id", a)
        .eq("id", e)
        .eq("status", "active")
        .single();
      if (!emp.data) return deny();
      if (op === "calculate") {
        if (!permissions.has("payroll.view")) return deny();
        const m = month.parse(b.month);
        const monthStart = m + "-01";
        const monthEnd = m + "-" + period(m).length;
        const fromDate =
          typeof b.from === "string" && b.from.trim() ? day.parse(b.from) : monthStart;
        const toDate =
          typeof b.to === "string" && b.to.trim() ? day.parse(b.to) : monthEnd;
        const { year: calcYear, m: calcMonth } = period(m);
        const queryStart = fromDate < monthStart ? fromDate : monthStart;
        const queryEnd = toDate > monthEnd ? toDate : monthEnd;
        await db.rpc("workforce_reconcile_expired_sessions", { a, e });
        const [rows, monthSessions, finalizedSlipsRes] = await Promise.all([
          db
            .from("workforce_days")
            .select(fields)
            .eq("account_id", a)
            .eq("employee_id", e)
            .gte("work_date", queryStart)
            .lte("work_date", queryEnd),
          db
            .from("workforce_sessions")
            .select(sessionFields)
            .eq("account_id", a)
            .eq("employee_id", e)
            .gte("work_date", queryStart)
            .lte("work_date", queryEnd)
            .neq("status", "cancelled")
            .order("clock_in", { ascending: true }),
          db
            .from("payroll_salary_slips")
            .select(
              "id,slip_number,pay_month,pay_year,period_start,period_end,gross_earnings,net_pay,status",
            )
            .eq("account_id", a)
            .eq("employee_id", e)
            .in("status", ["issued", "paid"])
            .or(
              `and(pay_year.eq.${calcYear},pay_month.eq.${calcMonth}),and(period_start.lte.${queryEnd},period_end.gte.${queryStart})`,
            ),
        ]);
        let finalizedSlipsFallback: {
          data: unknown[] | null;
          error: { code?: string; message?: string } | null;
        } | null = null;
        if (finalizedSlipsRes.error?.code === "42703") {
          finalizedSlipsFallback = await db
            .from("payroll_salary_slips")
            .select(
              "id,slip_number,pay_month,pay_year,gross_earnings,net_pay,status",
            )
            .eq("account_id", a)
            .eq("employee_id", e)
            .eq("pay_year", calcYear)
            .eq("pay_month", calcMonth)
            .in("status", ["issued", "paid"]);
        }
        const effectiveSlips = finalizedSlipsFallback ?? finalizedSlipsRes;
        if (rows.error || monthSessions.error || effectiveSlips.error) {
          throw rows.error ?? monthSessions.error ?? effectiveSlips.error;
        }
        const summary = monthSummary(
          m,
          portal.weekly_off,
          emp.data,
          rows.data,
          org.settings.monthly_proration_policy ?? "calendar_days",
          monthSessions.data ?? [],
        );
        const preview = computeRangePayrollPreview({
          from: fromDate,
          to: toDate,
          today: today(org.timezone),
          weekOff: portal.weekly_off,
          emp: emp.data,
          days: rows.data,
          sessions: monthSessions.data ?? [],
          policy: org.settings.monthly_proration_policy ?? "calendar_days",
          finalizedSlips: (effectiveSlips.data ?? []) as Array<{
            id: string;
            slip_number: string;
            pay_month: number;
            pay_year: number;
            period_start?: string | null;
            period_end?: string | null;
            gross_earnings: number;
            net_pay: number;
            paid_amount?: number | null;
            status: string;
          }>,
        });
        return json({
          ...summary,
          preview,
        });
      }
      if (!owner) return deny();
      const invite = op === "invite" ? secret() : null;
      const { error } = await db
        .from("workforce_access")
        .upsert({
          account_id: a,
          employee_id: e,
          enabled: !!invite,
          invitation: invite ? digest(invite) : null,
          expires: invite ? new Date(Date.now() + 3600000).toISOString() : null,
          verifier: null,
          session_hash: null,
          session_until: null,
          version: randomUUID(),
        });
      if (error) throw error;
      await db
        .from("workforce_events")
        .insert({
          account_id: a,
          employee_id: e,
          actor: ctx.userId,
          action: op,
        });
      return json({ invite });
    }
    const s = slug.parse(b.slug),
      key = "__Host-workforce-" + s;
    const cookie = req.cookies.get(key)?.value;
    const hash = digest(cookie || "");
    const respond = (token: string) => {
      const res = json({ ok: true });
      res.cookies.set(key, token, {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        maxAge: token ? 28800 : 0,
      });
      return res;
    };
    const { data: p } = await db
      .from("workforce_portals")
      .select("*")
      .eq("slug", s)
      .eq("active", true)
      .maybeSingle();
    if (!p || !(await isAccountActiveForBackground(p.account_id)))
      return deny();
    const a = p.account_id;
    if (op === "login") {
      const code = z.string().trim().min(1).max(128).parse(b.code),
        password = z.string().min(12).max(128).parse(b.password);
      const ip = req.headers.get("x-real-ip") || "unknown";
      for (const name of ["code:" + code.toLowerCase(), "ip:" + ip]) {
        const check = await db.rpc("workforce_attempt", {
          k: name.startsWith("ip:")
            ? "ip:" + digest(a + ":" + ip)
            : digest(a + ":" + name),
        });
        if (!check.data) return deny("Try again in 15 minutes.", 429);
      }
      const { data: emp } = await db
        .from("payroll_employees")
        .select("id")
        .eq("account_id", a)
        .eq("status", "active")
        .eq(code.includes("@") ? "email" : "employee_code", code)
        .maybeSingle();
      const { data: l } = await db
        .from("workforce_access")
        .select("*")
        .eq("account_id", a)
        .eq("employee_id", emp?.id ?? randomUUID())
        .eq("enabled", true)
        .maybeSingle();
      const invitation = b.invite
        ? digest(z.string().length(64).parse(b.invite))
        : null;
      if (!l || !emp) return deny();
      const salt = invitation
        ? secret()
        : l?.verifier?.split(":")[0] || secret();
      const keyBytes = await derive(password, salt);

      if (invitation) {
        if (
          l.invitation !== invitation ||
          !l.expires ||
          Date.parse(l.expires) <= Date.now()
        )
          return deny();
      } else if (
        !l.verifier ||
        !timingSafeEqual(keyBytes, Buffer.from(l.verifier.split(":")[1], "hex"))
      )
        return deny();
      const token = secret();
      const q = db
        .from("workforce_access")
        .update({
          session_hash: digest(token),
          session_until: new Date(Date.now() + 28800000).toISOString(),
          version: randomUUID(),
          ...(invitation
            ? {
                verifier: salt + ":" + keyBytes.toString("hex"),
                invitation: null,
                expires: null,
              }
            : {}),
        })
        .eq("account_id", a)
        .eq("employee_id", emp.id)
        .eq("version", l.version)
        .eq("enabled", true);
      if (invitation)
        q.eq("invitation", invitation).gt("expires", new Date().toISOString());
      const saved = await q.select("employee_id").single();
      if (!saved.data) return deny();
      await db
        .from("workforce_limits")
        .delete()
        .eq("bucket", digest(a + ":code:" + code.toLowerCase()));
      return respond(token);
    }
    if (!cookie) return deny("Please sign in.", 401);
    const { data: l } = await db
      .from("workforce_access")
      .select("employee_id")
      .eq("account_id", a)
      .eq("session_hash", hash)
      .eq("enabled", true)
      .gt("session_until", new Date().toISOString())
      .maybeSingle();
    if (!l) return deny("Please sign in.", 401);
    const e = l.employee_id;
    if (op === "logout") {
      const out = await db
        .from("workforce_access")
        .update({ session_hash: null })
        .eq("account_id", a)
        .eq("employee_id", e)
        .eq("session_hash", hash);
      if (out.error) throw out.error;
      return respond("");
    }
    const { data: emp } = await db
      .from("payroll_employees")
      .select(pay)
      .eq("account_id", a)
      .eq("id", e)
      .eq("status", "active")
      .single();
    if (!emp) return deny();
    if (op === "in" || op === "out") {
      const idemKey =
        typeof b.idempotency_key === "string" && b.idempotency_key.trim()
          ? z.string().trim().min(8).max(120).parse(b.idempotency_key)
          : null;
      const workTopic =
        op === "in" && typeof b.work_topic === "string"
          ? z.string().trim().max(240).parse(b.work_topic)
          : null;
      if (op === "in" && p.slot_based_enabled && p.require_work_topic && !workTopic) {
        return deny(
          "Please enter your Class Topic / Planned Work before checking in.",
          400,
        );
      }
      const targetSessionId =
        op === "out" && typeof b.session_id === "string" && b.session_id.trim()
          ? id.parse(b.session_id)
          : null;
      const { data, error } = await db.rpc("workforce_punch_v2", {
        a,
        e,
        h: hash,
        checkout: op === "out",
        idem_key: idemKey,
        p_work_topic: workTopic,
        target_session_id: targetSessionId,
      });
      if (error) {
        console.error("[workforce:punch]", {
          accountId: a,
          employeeId: e,
          op,
          code: error.code ?? null,
          message: error.message,
        });
        const mapped = mapPunchError(error);
        return deny(mapped.message, mapped.status);
      }
      return json({ ok: true, ...((data as Record<string, unknown>) ?? {}) });
    }
    const org = await resolveOrgBranding(db, a);
    const slips = () => db.from("payroll_salary_slips");
    if (op === "pdf") {
      const { data: slip } = await slips()
        .select("*,items:payroll_salary_slip_items(*)")
        .eq("account_id", a)
        .eq("employee_id", e)
        .eq("id", id.parse(b.id))
        .in("status", ["issued", "paid"])
        .single();
      if (!slip) return deny();
      const fallback = (slip as PayrollSalarySlip).branding_snapshot?.business_name?.trim()
        ? undefined
        : org.snapshot;
      const bytes = await generateSalarySlipPdf(
        slip as PayrollSalarySlip,
        fallback,
      );
      return new Response(new Uint8Array(bytes), {
        headers: {
          ...headers,
          "Content-Type": "application/pdf",
          "Content-Disposition":
            'attachment; filename="' + buildSalarySlipFilename(slip) + '"',
        },
      });
    }
    if (op === "slot_report") {
      const sessionId = id.parse(b.session_id);
      const content = z.string().trim().min(1).max(4000).parse(b.content);
      const { data, error } = await db.rpc("workforce_save_slot_report", {
        a,
        e,
        h: hash,
        p_session_id: sessionId,
        p_report: content,
      });
      if (error) {
        if (error.code === "42883") {
          return deny(
            "Slot-level work reports require migration 097 to be applied.",
            409,
          );
        }
        const mapped = mapPunchError(error);
        return deny(mapped.message, mapped.status);
      }
      return json({ ok: true, ...((data as Record<string, unknown>) ?? {}) });
    }
    if (op === "report") {
      const content = z.string().trim().min(1).max(4000).parse(b.content);
      const reportDate = b.date ? day.parse(b.date) : null;
      const { data, error } = await db.rpc("workforce_save_work_report", {
        a,
        e,
        h: hash,
        p_date: reportDate,
        p_content: content,
      });
      if (error) {
        const mapped = mapPunchError(error);
        return deny(mapped.message, mapped.status);
      }
      return json({ ok: true, ...((data as Record<string, unknown>) ?? {}) });
    }
    if (op === "history") {
      const { from, to } = parseBoundedRange(b.from, b.to);
      await db.rpc("workforce_reconcile_expired_sessions", { a, e });
      const [days, sessions, reports] = await Promise.all([
        db
          .from("workforce_days")
          .select(fields)
          .eq("account_id", a)
          .eq("employee_id", e)
          .gte("work_date", from)
          .lte("work_date", to)
          .order("work_date", { ascending: false }),
        db
          .from("workforce_sessions")
          .select(sessionFields)
          .eq("account_id", a)
          .eq("employee_id", e)
          .gte("work_date", from)
          .lte("work_date", to)
          .neq("status", "cancelled")
          .order("clock_in", { ascending: true }),
        db
          .from("workforce_work_reports")
          .select(reportFields)
          .eq("account_id", a)
          .eq("employee_id", e)
          .gte("work_date", from)
          .lte("work_date", to)
          .order("work_date", { ascending: false }),
      ]);
      if (days.error || sessions.error || reports.error) throw Error();
      return json({
        days: days.data ?? [],
        sessions: sessions.data ?? [],
        work_reports: reports.data ?? [],
      });
    }
    if (op === "profile") {
      const reveal = b.reveal === true;
      const { data: fullEmp, error: profErr } = await db
        .from("payroll_employees")
        .select(fullProfileCols)
        .eq("account_id", a)
        .eq("id", e)
        .eq("status", "active")
        .single();
      if (profErr || !fullEmp) return deny();
      const bank = (fullEmp.bank_details ?? {}) as Record<string, string | undefined>;
      return json({
        profile: {
          ...fullEmp,
          bank_details: {
            bank_name: bank.bank_name ?? "",
            account_holder: bank.account_holder ?? "",
            ifsc_code: bank.ifsc_code ?? "",
            branch: bank.branch ?? "",
            account_number: reveal
              ? bank.account_number ?? ""
              : maskBankAccountNumber(bank.account_number) ?? "",
          },
          pan: reveal ? fullEmp.pan : maskSensitiveId(fullEmp.pan),
          uan: reveal ? fullEmp.uan : maskSensitiveId(fullEmp.uan),
          masked: !reveal,
        },
      });
    }
    if (op === "slips") {
      const limit = z.number().int().min(1).max(50).optional().default(12).parse(b.limit);
      const offset = z.number().int().min(0).max(500).optional().default(0).parse(b.offset);
      const { data: rows, error: slipErr } = await slips()
        .select("id,pay_month,pay_year,issue_date,net_pay,status,slip_number,payment_date")
        .eq("account_id", a)
        .eq("employee_id", e)
        .in("status", ["paid", "issued"])
        .order("pay_year", { ascending: false })
        .order("pay_month", { ascending: false })
        .range(offset, offset + limit);
      if (slipErr) throw slipErr;
      const list = rows ?? [];
      return json({
        slips: list.slice(0, limit),
        has_more: list.length > limit,
      });
    }
    if (op !== "me") return deny();
    const date = today(org.timezone),
      m = month.parse(b.month || date.slice(0, 7));
    const { year: mYear, m: mMonth } = period(m);
    await db.rpc("workforce_reconcile_expired_sessions", { a, e });
    const [days, monthSessions, openSession, monthReports, history] = await Promise.all([
      db
        .from("workforce_days")
        .select(fields)
        .eq("account_id", a)
        .eq("employee_id", e)
        .gte("work_date", m + "-01")
        .lte("work_date", m + "-" + period(m).length),
      db
        .from("workforce_sessions")
        .select(sessionFieldsWithReport)
        .eq("account_id", a)
        .eq("employee_id", e)
        .gte("work_date", m + "-01")
        .lte("work_date", m + "-" + period(m).length)
        .neq("status", "cancelled")
        .order("clock_in", { ascending: true }),
      db
        .from("workforce_sessions")
        .select(sessionFields)
        .eq("account_id", a)
        .eq("employee_id", e)
        .eq("status", "active")
        .is("clock_out", null)
        .maybeSingle(),
      db
        .from("workforce_work_reports")
        .select(reportFields)
        .eq("account_id", a)
        .eq("employee_id", e)
        .gte("work_date", m + "-01")
        .lte("work_date", m + "-" + period(m).length),
      slips()
        .select(
          "id,pay_month,pay_year,period_start,period_end,issue_date,net_pay,status,slip_number,payment_date",
        )
        .eq("account_id", a)
        .eq("employee_id", e)
        .eq("pay_year", mYear)
        .eq("pay_month", mMonth)
        .in("status", ["paid", "issued"]),
    ]);
    let historyRes: {
      data: unknown[] | null;
      error: { code?: string; message?: string } | null;
    } = history;
    if (historyRes.error?.code === "42703") {
      historyRes = await slips()
        .select("id,pay_month,pay_year,issue_date,net_pay,status,slip_number,payment_date")
        .eq("account_id", a)
        .eq("employee_id", e)
        .eq("pay_year", mYear)
        .eq("pay_month", mMonth)
        .in("status", ["paid", "issued"]);
    }
    let sessionsRes: {
      data: unknown[] | null;
      error: { code?: string; message?: string } | null;
    } = monthSessions;
    if (sessionsRes.error?.code === "42703") {
      sessionsRes = await db
        .from("workforce_sessions")
        .select(sessionFields)
        .eq("account_id", a)
        .eq("employee_id", e)
        .gte("work_date", m + "-01")
        .lte("work_date", m + "-" + period(m).length)
        .neq("status", "cancelled")
        .order("clock_in", { ascending: true });
    }
    if (days.error || sessionsRes.error || openSession.error || monthReports.error || historyRes.error)
      throw Error();
    return json({
      name: org.accountName,
      logo: org.snapshot.logo_url,
      employee: emp,
      timezone: org.timezone,
      date,
      days: days.data,
      sessions: sessionsRes.data ?? [],
      active_session: openSession.data ?? null,
      work_reports: monthReports.data ?? [],
      history: historyRes.data,
      self: p.self_service,
      work_reports_enabled: p.work_reports_enabled ?? true,
      weekly_off: p.weekly_off,
      proration_policy: org.settings.monthly_proration_policy ?? "calendar_days",
      attendance_mode: p.attendance_mode ?? "single",
      slot_based_enabled: Boolean(p.slot_based_enabled),
      slot_duration_minutes: p.slot_duration_minutes ?? 90,
      grace_period_minutes: p.grace_period_minutes ?? 5,
      auto_checkout_enabled: p.auto_checkout_enabled ?? true,
      require_work_topic: Boolean(p.require_work_topic),
      summary: monthSummary(
        m,
        p.weekly_off,
        emp,
        days.data,
        org.settings.monthly_proration_policy ?? "calendar_days",
        monthSessions.data ?? [],
      ),
    });
  } catch (err) {
    if (err instanceof z.ZodError) return deny("Check your entries.", 400);
    return deny("Unable to complete request. Check access and setup.", 403);
  }
}
