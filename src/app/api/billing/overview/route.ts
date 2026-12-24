import { NextResponse } from "next/server";
import { getCurrentAccount } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { resolveOrgBranding } from "@/lib/billing/branding";
import { formatOrgEmployeeCode, roundMoney } from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  BillingPermissionError,
  resolveUserBillingPermissions,
} from "@/lib/billing/permissions";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";

export async function GET(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    if (!(await isAccountActiveForBackground(ctx.accountId))) {
      throw new BillingPermissionError("Organization is restricted.", 403);
    }

    const adminDb = supabaseAdmin();
    const permissions = await resolveUserBillingPermissions(
      adminDb,
      ctx.accountId,
      ctx.userId,
      ctx.role,
    );

    const canBilling = permissions.has("billing.view");
    const canPayroll = permissions.has("payroll.view");
    if (!canBilling && !canPayroll) {
      throw new BillingPermissionError(
        "You do not have permission to view Billing & Payroll.",
        403,
      );
    }

    const { searchParams } = new URL(request.url);
    const from = searchParams.get("from")?.trim() || "";
    const to = searchParams.get("to")?.trim() || "";
    const today = new Date().toISOString().slice(0, 10);

    const org = await resolveOrgBranding(adminDb, ctx.accountId);

    let collected = 0;
    let paidInvoices = 0;
    let outstanding = 0;
    let unpaidInvoices = 0;
    let overdueInvoices = 0;

    if (canBilling) {
      let invQuery = adminDb
        .from("billing_invoices")
        .select("status, grand_total, amount_paid, balance_due, due_date, issue_date")
        .eq("account_id", ctx.accountId)
        .neq("status", "draft")
        .neq("status", "cancelled");

      if (from) invQuery = invQuery.gte("issue_date", from);
      if (to) invQuery = invQuery.lte("issue_date", to);

      const { data: invoices } = await invQuery;
      for (const inv of invoices ?? []) {
        const paid = Number(inv.amount_paid ?? 0);
        const bal = Number(inv.balance_due ?? 0);
        collected = roundMoney(collected + paid);
        if (inv.status === "paid" || bal <= 0) {
          paidInvoices += 1;
        } else {
          outstanding = roundMoney(outstanding + bal);
          unpaidInvoices += 1;
          if (inv.status === "overdue" || (inv.due_date && inv.due_date < today)) {
            overdueInvoices += 1;
          }
        }
      }
    }

    let netPayroll: number | null = null;
    let issuedSalarySlips: number | null = null;

    if (canPayroll) {
      let slipQuery = adminDb
        .from("payroll_salary_slips")
        .select("net_pay, status, issue_date")
        .eq("account_id", ctx.accountId)
        .in("status", ["issued", "paid"]);

      if (from) slipQuery = slipQuery.gte("issue_date", from);
      if (to) slipQuery = slipQuery.lte("issue_date", to);

      const { data: slips } = await slipQuery;
      netPayroll = 0;
      issuedSalarySlips = 0;
      for (const s of slips ?? []) {
        netPayroll = roundMoney(netPayroll + Number(s.net_pay ?? 0));
        issuedSalarySlips += 1;
      }
    }

    let nextEmployeeCode: string | null = null;
    if (canPayroll) {
      const { data: seqRow } = await adminDb
        .from("billing_settings")
        .select("employee_next_seq")
        .eq("account_id", ctx.accountId)
        .maybeSingle();
      nextEmployeeCode = formatOrgEmployeeCode(
        org.accountName,
        seqRow?.employee_next_seq ?? 101,
      );
    }

    return NextResponse.json({
      account_name: org.accountName,
      default_currency: org.defaultCurrency,
      timezone: org.timezone,
      next_employee_code: nextEmployeeCode,
      permissions: Array.from(permissions),
      branding: org.snapshot,
      settings: org.settings,
      summary: {
        collected,
        paid_invoices: paidInvoices,
        outstanding,
        unpaid_invoices: unpaidInvoices,
        overdue_invoices: overdueInvoices,
        net_payroll: netPayroll,
        issued_salary_slips: issuedSalarySlips,
      },
    });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
