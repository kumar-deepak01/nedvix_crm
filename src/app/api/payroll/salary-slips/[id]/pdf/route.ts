import { resolveOrgBranding } from "@/lib/billing/branding";
import {
  buildSalarySlipFilename,
  generateSalarySlipPdf,
} from "@/lib/billing/pdf";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";
import type { PayrollSalarySlip } from "@/lib/billing/types";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.view");
    const { id } = await context.params;

    const { data: slip, error } = await adminDb
      .from("payroll_salary_slips")
      .select("*, items:payroll_salary_slip_items(*)")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (error || !slip) {
      return new Response("Salary slip not found", { status: 404 });
    }

    const fallback = slip.status !== "draft" && slip.branding_snapshot?.business_name?.trim()
      ? undefined
      : (await resolveOrgBranding(adminDb, ctx.accountId)).snapshot;
    const pdfBytes = await generateSalarySlipPdf(
      slip as unknown as PayrollSalarySlip,
      fallback,
    );
    const filename = buildSalarySlipFilename(
      slip as {
        pay_month: number;
        pay_year: number;
        employee_snapshot?: Record<string, unknown>;
        slip_number: string;
      },
    );

    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
