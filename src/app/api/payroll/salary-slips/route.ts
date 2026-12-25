import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOrgBranding } from "@/lib/billing/branding";
import {
  calculateSalarySlipTotals,
  maskBankAccountNumber,
} from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";
import { deliverSalarySlipViaWhatsApp } from "@/lib/billing/whatsapp-salary";

import {
  computeRangePayrollPreview,
  monthSummary,
  period,
} from "@/lib/workforce/month";
const slipItemSchema = z.object({
  component_type: z.enum(["earning", "deduction"]),
  label: z.string().trim().min(1).max(100),
  amount: z.number().min(0).max(100_000_000),
  is_recurring: z.boolean().optional().default(true),
});

const createSlipSchema = z.object({
  attendance_review: z.string().max(4096).optional(),
  idempotency_key: z.string().max(120).optional(),
  employee_id: z.string().uuid(),
  pay_month: z.number().int().min(1).max(12),
  pay_year: z.number().int().min(2000).max(2100),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  working_days: z.number().min(0).max(31).default(30),
  paid_days: z.number().min(0).max(31).default(30),
  lwp_days: z.number().min(0).max(31).default(0),
  overtime_hours: z.number().min(0).max(500).default(0),
  salary_type: z
    .enum([
      "fixed_monthly",
      "daily",
      "hourly",
      "per_session",
      "internship_stipend",
      "commission",
      "fixed_plus_commission",
      "custom",
    ])
    .optional(),
  rate_used: z.number().min(0).optional(),
  hours_worked: z.number().min(0).max(744).optional(),
  sessions_count: z.number().int().min(0).max(1000).optional(),
  half_days: z.number().min(0).max(31).optional(),
  paid_leave_days: z.number().min(0).max(31).optional(),
  commission_amount: z.number().min(0).optional(),
  overtime_amount: z.number().min(0).optional(),
  advance_deduction: z.number().min(0).optional(),
  mode: z.enum(["draft", "issue"]).default("issue"),
  payment_method: z.string().max(40).default("bank_transfer"),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  payment_reference: z.string().max(120).nullable().optional(),
  notes: z.string().max(800).nullable().optional(),
  items: z.array(slipItemSchema).min(1).max(100),
});

export async function GET(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.view");
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search")?.trim() || "";
    const month = Number(searchParams.get("month") || "0");
    const year = Number(searchParams.get("year") || "0");
    const department = searchParams.get("department")?.trim() || "";
    const status = searchParams.get("status")?.trim() || "";

    let query = adminDb
      .from("payroll_salary_slips")
      .select("*, items:payroll_salary_slip_items(*)")
      .eq("account_id", ctx.accountId)
      .order("pay_year", { ascending: false })
      .order("pay_month", { ascending: false })
      .order("created_at", { ascending: false });

    if (month >= 1 && month <= 12) query = query.eq("pay_month", month);
    if (year >= 2000 && year <= 2100) query = query.eq("pay_year", year);
    if (status && status !== "all") query = query.eq("status", status);

    const { data, error } = await query.limit(200);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    let rows = data ?? [];
    if (search) {
      const q = search.toLowerCase();
      rows = rows.filter((r) => {
        const snap = (r.employee_snapshot ?? {}) as Record<string, unknown>;
        return (
          String(snap.full_name ?? "").toLowerCase().includes(q) ||
          String(snap.employee_code ?? "").toLowerCase().includes(q) ||
          String(r.slip_number ?? "").toLowerCase().includes(q)
        );
      });
    }
    if (department) {
      rows = rows.filter(
        (r) =>
          String((r.employee_snapshot as Record<string, unknown> | null)?.department ?? "") ===
          department,
      );
    }

    const slipIds = rows.map((r) => r.id).filter(Boolean);
    const deliveryBySlip = new Map<string, Record<string, unknown>>();
    if (slipIds.length > 0) {
      const { data: deliveries } = await adminDb
        .from("payroll_whatsapp_deliveries")
        .select(
          "id, slip_id, recipient_phone, template_name, provider_message_id, status, attempt_count, error_code, error_message, submitted_at, sent_at, delivered_at, read_at, created_at",
        )
        .eq("account_id", ctx.accountId)
        .in("slip_id", slipIds)
        .order("created_at", { ascending: false });

      for (const d of deliveries ?? []) {
        if (!deliveryBySlip.has(d.slip_id)) {
          deliveryBySlip.set(d.slip_id, d);
        }
      }
    }

    const enriched = rows.map((r) => ({
      ...r,
      latest_delivery: deliveryBySlip.get(r.id) ?? null,
    }));

    return NextResponse.json({ salary_slips: enriched });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.generate");
    const body = await request.json().catch(() => null);
    const parsed = createSlipSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid salary slip payload" },
        { status: 400 },
      );
    }

    const input = parsed.data;
    const { data: employee } = await adminDb
      .from("payroll_employees")
      .select("*")
      .eq("id", input.employee_id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!employee) {
      return NextResponse.json({ error: "Employee not found" }, { status: 404 });
    }

    const earnings = input.items.filter((i) => i.component_type === "earning");
    const deductions = input.items.filter((i) => i.component_type === "deduction");
    const totals = calculateSalarySlipTotals({ earnings, deductions });

    const org = await resolveOrgBranding(adminDb, ctx.accountId);

    const { data: slipNumber, error: numErr } = await adminDb.rpc(
      "next_billing_document_number",
      { p_account_id: ctx.accountId, p_doc_type: "salary_slip" },
    );
    if (numErr || !slipNumber) {
      return NextResponse.json(
        { error: "Failed to allocate salary slip number" },
        { status: 500 },
      );
    }
    let reviewedAttendance: {
      month: string;
      revSum: number;
      sessCount: number;
    } | null = null;
    if (input.attendance_review) {
      const m = input.pay_year + "-" + String(input.pay_month).padStart(2, "0");
      const monthStart = m + "-01";
      const monthEnd = m + "-" + period(m).length;
      const hasRange = Boolean(input.period_start && input.period_end);
      const queryStart =
        hasRange && input.period_start! < monthStart
          ? input.period_start!
          : monthStart;
      const queryEnd =
        hasRange && input.period_end! > monthEnd ? input.period_end! : monthEnd;
      await adminDb.rpc("workforce_reconcile_expired_sessions", {
        a: ctx.accountId,
        e: input.employee_id,
      });
      const [p, days, sessions, finalizedSlipsRes] = await Promise.all([
        adminDb
          .from("workforce_portals")
          .select("weekly_off")
          .eq("account_id", ctx.accountId)
          .eq("active", true)
          .single(),
        adminDb
          .from("workforce_days")
          .select("*")
          .eq("account_id", ctx.accountId)
          .eq("employee_id", input.employee_id)
          .gte("work_date", queryStart)
          .lte("work_date", queryEnd),
        adminDb
          .from("workforce_sessions")
          .select(
            "id,work_date,employee_id,session_number,work_topic,clock_in,clock_out,scheduled_end_at,auto_checkout_at,duration_seconds,payable_seconds,checkout_method,source,status",
          )
          .eq("account_id", ctx.accountId)
          .eq("employee_id", input.employee_id)
          .gte("work_date", queryStart)
          .lte("work_date", queryEnd)
          .neq("status", "cancelled"),
        hasRange
          ? adminDb
              .from("payroll_salary_slips")
              .select(
                "id,slip_number,pay_month,pay_year,period_start,period_end,gross_earnings,net_pay,status",
              )
              .eq("account_id", ctx.accountId)
              .eq("employee_id", input.employee_id)
              .in("status", ["issued", "paid"])
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (
        !p.data ||
        days.error ||
        sessions.error ||
        finalizedSlipsRes.error ||
        employee.status !== "active"
      ) {
        return NextResponse.json(
          { error: "Check employee and portal access" },
          { status: 409 },
        );
      }
      if (hasRange) {
        const preview = computeRangePayrollPreview({
          from: input.period_start!,
          to: input.period_end!,
          today: input.issue_date,
          weekOff: p.data.weekly_off,
          emp: employee,
          days: days.data,
          sessions: sessions.data ?? [],
          policy: org.settings.monthly_proration_policy ?? "calendar_days",
          finalizedSlips: (finalizedSlipsRes.data ?? []) as Array<{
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
        const expectedReview = JSON.stringify({
          employee: input.employee_id,
          from: preview.period_start,
          to: preview.period_end,
          base: preview.base_earnings,
          paid_days: preview.paid_days,
          working_days: preview.working_days,
          hours: preview.payable_hours,
          sessions: preview.sessions_count,
        });
        if (
          preview.blocked ||
          input.attendance_review !== expectedReview ||
          input.paid_days !== preview.paid_days ||
          input.working_days !== preview.working_days ||
          input.rate_used !== preview.rate ||
          input.salary_type !== preview.salary_type ||
          input.lwp_days ||
          input.half_days ||
          input.paid_leave_days ||
          input.hours_worked !== preview.payable_hours ||
          input.sessions_count !== preview.sessions_count ||
          earnings[0]?.amount !== preview.base_earnings
        ) {
          return NextResponse.json(
            { error: "Attendance or salary changed. Import the register again." },
            { status: 409 },
          );
        }
      } else {
        const r = monthSummary(
          m,
          p.data.weekly_off,
          employee,
          days.data,
          org.settings.monthly_proration_policy ?? "calendar_days",
          sessions.data ?? [],
        );
        if (
          r.blocked ||
          input.attendance_review !==
            JSON.stringify({ employee: input.employee_id, summary: r }) ||
          input.paid_days !== r.paid ||
          input.working_days !== r.working ||
          input.rate_used !== r.rate ||
          input.salary_type !== r.type ||
          input.lwp_days ||
          input.half_days ||
          input.paid_leave_days ||
          input.hours_worked !== r.hours ||
          input.sessions_count !== r.sessions ||
          earnings[0]?.amount !== r.base
        ) {
          return NextResponse.json(
            { error: "Attendance or salary changed. Import the register again." },
            { status: 409 },
          );
        }
      }
      reviewedAttendance = {
        month: m,
        revSum: (days.data ?? []).reduce(
          (sum, d) => sum + Number((d as { revision?: number }).revision || 0),
          0,
        ),
        sessCount: (sessions.data ?? []).length,
      };
    }
    const bank = (employee.bank_details ?? {}) as Record<string, string | undefined>;
    const employeeSnapshot = {
      employee_code: employee.employee_code,
      full_name: employee.full_name,
      designation: employee.designation,
      department: employee.department,
      pan: employee.pan,
      uan: employee.uan,
      bank_account_masked: maskBankAccountNumber(bank.account_number),
    };

    const nowIso = new Date().toISOString();
    const status = input.mode === "draft" ? "draft" : "issued";
    const pStart = input.period_start ?? null;
    const pEnd = input.period_end ?? null;
    if (pStart && pEnd && pStart > pEnd) {
      return NextResponse.json(
        { error: "period_start cannot be after period_end." },
        { status: 400 },
      );
    }

    if (status === "issued") {
      const { data: existingSlips } = await adminDb
        .from("payroll_salary_slips")
        .select("id, slip_number, pay_month, pay_year, period_start, period_end")
        .eq("account_id", ctx.accountId)
        .eq("employee_id", input.employee_id)
        .in("status", ["issued", "paid"]);
      const overlap = (existingSlips ?? []).find((s) => {
        const es = s as {
          pay_month: number;
          pay_year: number;
          period_start?: string | null;
          period_end?: string | null;
        };
        if (pStart && pEnd && es.period_start && es.period_end) {
          return es.period_start <= pEnd && es.period_end >= pStart;
        }
        if (!es.period_start || !es.period_end || !pStart || !pEnd) {
          return (
            es.pay_year === input.pay_year && es.pay_month === input.pay_month
          );
        }
        return false;
      });
      if (overlap) {
        return NextResponse.json(
          {
            error: `Salary slip ${(overlap as { slip_number: string }).slip_number} already covers overlapping dates in this period.`,
          },
          { status: 409 },
        );
      }
    }

    const slipPayload = {
      account_id: ctx.accountId,
      employee_id: input.employee_id,
      slip_number: String(slipNumber),
      idempotency_key: input.idempotency_key ?? null,
      pay_month: input.pay_month,
      pay_year: input.pay_year,
      issue_date: input.issue_date,
      ...(pStart && pEnd ? { period_start: pStart, period_end: pEnd } : {}),
      working_days: input.working_days,
      paid_days: input.paid_days,
      lwp_days: input.lwp_days,
      overtime_hours: input.overtime_hours,
      salary_type: input.salary_type ?? employee.salary_type ?? "fixed_monthly",
      rate_used: input.rate_used ?? employee.salary_rate ?? employee.basic_salary ?? 0,
      hours_worked: input.hours_worked ?? 0,
      sessions_count: input.sessions_count ?? 0,
      half_days: input.half_days ?? 0,
      paid_leave_days: input.paid_leave_days ?? 0,
      commission_amount: input.commission_amount ?? 0,
      overtime_amount: input.overtime_amount ?? 0,
      advance_deduction: input.advance_deduction ?? 0,
      gross_earnings: totals.gross_earnings,
      total_deductions: totals.total_deductions,
      net_pay: totals.net_pay,
      status,
      payment_method: input.payment_method,
      payment_date: input.payment_date ?? null,
      payment_reference: input.payment_reference ?? null,
      notes: input.notes ?? null,
      employee_snapshot: employeeSnapshot,
      branding_snapshot: org.snapshot,
      issued_at: status === "issued" ? nowIso : null,
      created_by: ctx.userId,
      updated_by: ctx.userId,
    };

    const { data: slip, error: slipErr } = reviewedAttendance
      ? await adminDb.rpc("workforce_insert_slip_checked", {
          a: ctx.accountId,
          e: input.employee_id,
          m: reviewedAttendance.month,
          p_expected_rev_sum: reviewedAttendance.revSum,
          p_expected_sess_count: reviewedAttendance.sessCount,
          p_slip: slipPayload,
        })
      : await adminDb
          .from("payroll_salary_slips")
          .insert(slipPayload)
          .select("*")
          .single();

    if (slipErr || !slip) {
      const msg =
        slipErr?.code === "23505"
          ? "An issued or paid salary slip already exists for this employee and pay period."
          : slipErr?.message || "Failed to create salary slip";
      return NextResponse.json(
        { error: msg },
        { status: slipErr?.code === "23505" ? 409 : 500 },
      );
    }

    const { data: items } = await adminDb
      .from("payroll_salary_slip_items")
      .insert(
        input.items.map((item, idx) => ({
          account_id: ctx.accountId,
          slip_id: slip.id,
          sort_order: idx,
          component_type: item.component_type,
          label: item.label,
          amount: item.amount,
          is_recurring: item.is_recurring ?? true,
        })),
      )
      .select("*");

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "payroll",
      entity_type: "salary_slip",
      entity_id: slip.id,
      action: status === "draft" ? "slip.draft_created" : "slip.issued",
      actor_user_id: ctx.userId,
      details: {
        slip_number: slip.slip_number,
        pay_month: slip.pay_month,
        pay_year: slip.pay_year,
        net_pay: slip.net_pay,
      },
    });

    let whatsappDelivery = null;
    if (status === "issued" && org.settings.auto_send_salary_slip_whatsapp) {
      whatsappDelivery = await deliverSalarySlipViaWhatsApp({
        org,
        adminDb,
        accountId: ctx.accountId,
        slipId: slip.id,
        actorUserId: ctx.userId,
      });
    }

    return NextResponse.json(
      {
        salary_slip: { ...slip, items: items ?? [] },
        whatsapp_delivery: whatsappDelivery,
      },
      { status: 201 },
    );
  } catch (err) {
    return billingErrorResponse(err);
  }
}
