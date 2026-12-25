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
import {
  deliverSalarySlipViaWhatsApp,
} from "@/lib/billing/whatsapp-salary";
import type { PdfImageBytesCache } from "@/lib/billing/pdf";
import {
  requireWorkspaceWhatsAppToken,
  type WorkspaceWhatsAppToken,
} from "@/lib/whatsapp/require-token";
import type { SalaryComponentItem } from "@/lib/billing/types";

const bulkSchema = z.object({
  pay_month: z.number().int().min(1).max(12),
  pay_year: z.number().int().min(2000).max(2100),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  send_whatsapp: z.boolean().optional(),
  confirmed: z.literal(true),
  entries: z
    .array(
      z.object({
        employee_id: z.string().uuid(),
        basic_salary: z.number().min(0),
        additional_earnings: z.number().min(0).default(0),
        deductions: z.number().min(0).default(0),
        paid_days: z.number().min(0).max(31).default(30),
        working_days: z.number().min(0).max(31).default(30),
      }),
    )
    .min(1)
    .max(200),
});

export async function POST(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.generate");
    const body = await request.json().catch(() => null);
    const parsed = bulkSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid bulk payload" },
        { status: 400 },
      );
    }

    const input = parsed.data;
    const org = await resolveOrgBranding(adminDb, ctx.accountId);
    const nowIso = new Date().toISOString();

    const results: Array<{
      employee_id: string;
      status: "created" | "skipped_duplicate" | "error";
      slip_number?: string;
      error?: string;
    }> = [];

    // Keep just IDs pending. Bound rendering and upload memory even on a 200-slip run.
    const pending: string[] = [];
    const imageBytesCache: PdfImageBytesCache = new Map();
    let deliveryContextPromise: Promise<{
      waCreds: WorkspaceWhatsAppToken | null;
      templateMeta: { name: string; language: string; body_text: string } | null;
    }> | null = null;

    function getDeliveryContext() {
      if (!deliveryContextPromise) {
        const templateName =
          org.settings.salary_slip_template_name?.trim() || null;
        deliveryContextPromise = Promise.all([
          requireWorkspaceWhatsAppToken(ctx.accountId, adminDb).catch(() => null),
          templateName
            ? adminDb
                .from("message_templates")
                .select("name, language, body_text")
                .eq("account_id", ctx.accountId)
                .eq("name", templateName)
                .eq("status", "APPROVED")
                .eq("header_type", "document")
                .maybeSingle()
                .then((r) => r.data ?? null, () => null)
            : Promise.resolve(null),
        ]).then(([waCreds, templateMeta]) => ({ waCreds, templateMeta }));
      }
      return deliveryContextPromise;
    }

    async function flushDeliveries() {
      const slipIds = pending.splice(0);
      if (slipIds.length === 0) return;
      const { waCreds, templateMeta } = await getDeliveryContext();
      await Promise.all(
        slipIds.map((slipId) =>
          deliverSalarySlipViaWhatsApp({
            org,
            adminDb,
            accountId: ctx.accountId,
            slipId,
            actorUserId: ctx.userId,
            waCreds,
            templateMeta,
            imageBytesCache,
          }),
        ),
      );
    }

    const uniqueEmployeeIds = Array.from(
      new Set(input.entries.map((entry) => entry.employee_id)),
    );
    const { data: employeeRows, error: empErr } = await adminDb
      .from("payroll_employees")
      .select("*")
      .eq("account_id", ctx.accountId)
      .in("id", uniqueEmployeeIds);
    if (empErr) {
      return NextResponse.json({ error: empErr.message }, { status: 500 });
    }
    const employeeById = new Map(
      (employeeRows ?? []).map((emp) => [emp.id as string, emp]),
    );

    for (const entry of input.entries) {
      const emp = employeeById.get(entry.employee_id);

      if (!emp) {
        results.push({
          employee_id: entry.employee_id,
          status: "error",
          error: "Employee not found",
        });
        continue;
      }

      const earnings: SalaryComponentItem[] = [
        { label: "Basic Salary", amount: entry.basic_salary, is_recurring: true },
      ];
      if (entry.additional_earnings > 0) {
        earnings.push({
          label: "Allowances & Earnings",
          amount: entry.additional_earnings,
          is_recurring: true,
        });
      }
      const deductions: SalaryComponentItem[] =
        entry.deductions > 0
          ? [{ label: "Deductions", amount: entry.deductions, is_recurring: true }]
          : [];

      const totals = calculateSalarySlipTotals({ earnings, deductions });

      const { data: slipNumber } = await adminDb.rpc(
        "next_billing_document_number",
        { p_account_id: ctx.accountId, p_doc_type: "salary_slip" },
      );

      const bank = (emp.bank_details ?? {}) as Record<string, string | undefined>;
      const { data: slip, error: insErr } = await adminDb
        .from("payroll_salary_slips")
        .insert({
          account_id: ctx.accountId,
          employee_id: emp.id,
          slip_number: String(slipNumber),
          pay_month: input.pay_month,
          pay_year: input.pay_year,
          issue_date: input.issue_date,
          working_days: entry.working_days,
          paid_days: entry.paid_days,
          lwp_days: Math.max(0, entry.working_days - entry.paid_days),
          gross_earnings: totals.gross_earnings,
          total_deductions: totals.total_deductions,
          net_pay: totals.net_pay,
          status: "issued",
          payment_method: emp.payment_method,
          employee_snapshot: {
            employee_code: emp.employee_code,
            full_name: emp.full_name,
            designation: emp.designation,
            department: emp.department,
            pan: emp.pan,
            uan: emp.uan,
            bank_account_masked: maskBankAccountNumber(bank.account_number),
          },
          branding_snapshot: org.snapshot,
          issued_at: nowIso,
          created_by: ctx.userId,
          updated_by: ctx.userId,
        })
        .select("id, slip_number")
        .single();

      if (insErr || !slip) {
        results.push({
          employee_id: entry.employee_id,
          status: insErr?.code === "23505" ? "skipped_duplicate" : "error",
          error: insErr?.message,
        });
        continue;
      }

      const itemRows = [
        ...earnings.map((e, idx) => ({
          account_id: ctx.accountId,
          slip_id: slip.id,
          sort_order: idx,
          component_type: "earning" as const,
          label: e.label,
          amount: e.amount,
          is_recurring: true,
        })),
        ...deductions.map((d, idx) => ({
          account_id: ctx.accountId,
          slip_id: slip.id,
          sort_order: earnings.length + idx,
          component_type: "deduction" as const,
          label: d.label,
          amount: d.amount,
          is_recurring: true,
        })),
      ];
      await adminDb.from("payroll_salary_slip_items").insert(itemRows);

      const shouldSendWa =
        input.send_whatsapp ?? org.settings.auto_send_salary_slip_whatsapp;
      if (shouldSendWa) {
        pending.push(slip.id);
        if (pending.length >= 3) await flushDeliveries();
      }

      results.push({
        employee_id: entry.employee_id,
        status: "created",
        slip_number: slip.slip_number,
      });
    }

    await flushDeliveries();
    return NextResponse.json({
      created: results.filter((r) => r.status === "created").length,
      skipped: results.filter((r) => r.status === "skipped_duplicate").length,
      errors: results.filter((r) => r.status === "error").length,
      results,
    });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
