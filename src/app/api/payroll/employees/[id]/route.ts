import { NextResponse } from "next/server";
import { z } from "zod";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const updateEmployeeSchema = z.object({
  full_name: z.string().trim().min(1).max(150).optional(),
  designation: z.string().max(120).nullable().optional(),
  department: z.string().max(120).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  whatsapp_country_code: z.string().max(8).optional(),
  whatsapp_number: z.string().max(30).nullable().optional(),
  whatsapp_consent: z.boolean().optional(),
  whatsapp_verified: z.boolean().optional(),
  email: z.string().max(160).nullable().optional(),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  employment_type: z
    .enum(["full_time", "part_time", "intern", "contract", "freelancer"])
    .optional(),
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
  salary_rate: z.number().min(0).max(100_000_000).optional(),
  commission_rate: z.number().min(0).max(100).optional(),
  basic_salary: z.number().min(0).max(100_000_000).optional(),
  default_earnings: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(100),
        amount: z.number().min(0).max(100_000_000),
        is_recurring: z.boolean().optional(),
      }),
    )
    .optional(),
  default_deductions: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(100),
        amount: z.number().min(0).max(100_000_000),
        is_recurring: z.boolean().optional(),
      }),
    )
    .optional(),
  payment_method: z
    .enum(["bank_transfer", "upi", "cash", "cheque", "other"])
    .optional(),
  upi_id: z.string().max(120).nullable().optional(),
  bank_details: z.record(z.string(), z.unknown()).optional(),
  pan: z.string().max(32).nullable().optional(),
  uan: z.string().max(32).nullable().optional(),
  status: z.enum(["active", "inactive"]).optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.manage");
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = updateEmployeeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid employee update" },
        { status: 400 },
      );
    }

    const { data, error } = await adminDb
      .from("payroll_employees")
      .update({
        ...parsed.data,
        updated_by: ctx.userId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .select("*")
      .maybeSingle();

    if (error || !data) {
      return NextResponse.json({ error: error?.message || "Employee not found" }, { status: error ? 500 : 404 });
    }
    return NextResponse.json({ employee: data });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.manage");
    const { id } = await context.params;
    const { error } = await adminDb
      .from("payroll_employees")
      .update({
        status: "inactive",
        updated_by: ctx.userId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .eq("account_id", ctx.accountId);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
