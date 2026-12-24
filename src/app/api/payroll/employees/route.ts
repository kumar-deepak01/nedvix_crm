import { NextResponse } from "next/server";
import { z } from "zod";
import {
  formatOrgEmployeeCode,
  maskBankAccountNumber,
} from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const salaryComponentSchema = z.object({
  label: z.string().trim().min(1).max(100),
  amount: z.number().min(0).max(100_000_000),
  is_recurring: z.boolean().optional().default(true),
});

const employeeSchema = z.object({
  linked_user_id: z.string().uuid().nullable().optional(),
  employee_code: z.string().trim().max(40).optional(),
  full_name: z.string().trim().min(1).max(150),
  photo_url: z.string().max(500).nullable().optional(),
  designation: z.string().max(120).nullable().optional(),
  department: z.string().max(120).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  whatsapp_country_code: z.string().max(8).optional().default("+91"),
  whatsapp_number: z.string().max(30).nullable().optional(),
  whatsapp_consent: z.boolean().optional().default(false),
  whatsapp_verified: z.boolean().optional().default(false),
  email: z.string().max(160).nullable().optional(),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  employment_type: z
    .enum(["full_time", "part_time", "intern", "contract", "freelancer"])
    .default("full_time"),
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
    .optional()
    .default("fixed_monthly"),
  salary_rate: z.number().min(0).max(100_000_000).optional(),
  commission_rate: z.number().min(0).max(100).optional().default(0),
  basic_salary: z.number().min(0).max(100_000_000),
  default_earnings: z.array(salaryComponentSchema).optional().default([]),
  default_deductions: z.array(salaryComponentSchema).optional().default([]),
  payment_method: z
    .enum(["bank_transfer", "upi", "cash", "cheque", "other"])
    .default("bank_transfer"),
  upi_id: z.string().max(120).nullable().optional(),
  bank_details: z
    .object({
      account_holder: z.string().max(120).optional(),
      bank_name: z.string().max(120).optional(),
      account_number: z.string().max(40).optional(),
      ifsc_code: z.string().max(32).optional(),
      branch: z.string().max(120).optional(),
    })
    .optional()
    .default({}),
  pan: z.string().max(32).nullable().optional(),
  uan: z.string().max(32).nullable().optional(),
});

export async function GET(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.view");
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status")?.trim() || "";
    const department = searchParams.get("department")?.trim() || "";

    let query = adminDb
      .from("payroll_employees")
      .select("*")
      .eq("account_id", ctx.accountId)
      .order("full_name", { ascending: true });

    if (status && status !== "all") query = query.eq("status", status);
    if (department) query = query.eq("department", department);

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const masked = (data ?? []).map((emp) => {
      const bank = (emp.bank_details ?? {}) as Record<string, string | undefined>;
      return {
        ...emp,
        bank_account_masked: maskBankAccountNumber(bank.account_number),
        bank_details: {
          bank_name: bank.bank_name ?? "",
          ifsc_code: bank.ifsc_code ?? "",
          account_holder: bank.account_holder ?? "",
          account_number: maskBankAccountNumber(bank.account_number) ?? "",
        },
      };
    });

    return NextResponse.json({ employees: masked });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.manage");
    const body = await request.json().catch(() => null);
    const parsed = employeeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid employee payload" },
        { status: 400 },
      );
    }

    let employeeCode = parsed.data.employee_code?.trim() || "";
    if (!employeeCode) {
      const [{ data: generatedCode, error: codeErr }, { data: accRow }] =
        await Promise.all([
          adminDb.rpc("next_billing_employee_code", {
            p_account_id: ctx.accountId,
          }),
          adminDb
            .from("accounts")
            .select("name")
            .eq("id", ctx.accountId)
            .maybeSingle(),
        ]);

      if (codeErr || !generatedCode) {
        return NextResponse.json(
          { error: "Failed to auto-generate Employee ID" },
          { status: 500 },
        );
      }
      const seqMatch = String(generatedCode).match(/(\d+)$/);
      const seqNum = seqMatch ? Number(seqMatch[1]) : 101;
      employeeCode = formatOrgEmployeeCode(accRow?.name, seqNum);
    }

    const { data, error } = await adminDb
      .from("payroll_employees")
      .insert({
        account_id: ctx.accountId,
        ...parsed.data,
        employee_code: employeeCode,
        salary_rate: parsed.data.salary_rate ?? parsed.data.basic_salary,
        created_by: ctx.userId,
        updated_by: ctx.userId,
      })
      .select("*")
      .single();

    if (error) {
      const msg = error.code === "23505"
        ? "An employee with this Employee ID already exists."
        : error.message;
      return NextResponse.json({ error: msg }, { status: error.code === "23505" ? 409 : 500 });
    }

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "payroll",
      entity_type: "employee",
      entity_id: data.id,
      action: "employee.created",
      actor_user_id: ctx.userId,
      details: { employee_code: data.employee_code },
    });

    return NextResponse.json({ employee: data }, { status: 201 });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
