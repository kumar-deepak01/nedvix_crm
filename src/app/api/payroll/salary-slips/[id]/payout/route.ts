import { NextResponse } from "next/server";
import { z } from "zod";
import { maskBankAccountNumber } from "@/lib/billing/calculations";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";
import {
  executeRazorpayXPayout,
  getOrgRazorpayXCredentials,
} from "@/lib/billing/razorpay";

const payoutSchema = z.object({
  confirmed: z.literal(true),
  payout_mode: z.enum(["IMPS", "NEFT", "RTGS", "UPI"]).default("IMPS"),
  idempotency_key: z.string().min(4).max(120).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.generate");
    const { id: slipId } = await context.params;
    const raw = await request.json().catch(() => null);
    const parsed = payoutSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            "Explicit authorized confirmation is required before initiating a RazorpayX salary payout.",
        },
        { status: 400 },
      );
    }

    const creds = await getOrgRazorpayXCredentials(adminDb, ctx.accountId);
    if (!creds) {
      return NextResponse.json(
        {
          error:
            "RazorpayX payouts are not configured for this organization. You can still mark salary slips as paid manually.",
        },
        { status: 400 },
      );
    }

    const { data: slip } = await adminDb
      .from("payroll_salary_slips")
      .select("id, employee_id, slip_number, net_pay, status")
      .eq("id", slipId)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!slip) {
      return NextResponse.json({ error: "Salary slip not found" }, { status: 404 });
    }

    const { data: employee } = await adminDb
      .from("payroll_employees")
      .select("id, full_name, bank_details, upi_id")
      .eq("id", slip.employee_id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!employee) {
      return NextResponse.json({ error: "Employee not found" }, { status: 404 });
    }

    const bank = (employee.bank_details ?? {}) as {
      account_holder?: string;
      account_number?: string;
      ifsc_code?: string;
      bank_name?: string;
    };

    const mode = parsed.data.payout_mode;
    if (mode === "UPI" && !employee.upi_id) {
      return NextResponse.json(
        { error: "Employee UPI ID is required for UPI payout." },
        { status: 400 },
      );
    }
    if (mode !== "UPI" && (!bank.account_number || !bank.ifsc_code)) {
      return NextResponse.json(
        {
          error:
            "Employee bank account number and IFSC code are required for bank payout.",
        },
        { status: 400 },
      );
    }

    const idempotencyKey =
      parsed.data.idempotency_key ?? `payout:${ctx.accountId}:${slipId}`;
    const beneficiarySnapshot = {
      name: bank.account_holder || employee.full_name,
      bank_name: bank.bank_name ?? null,
      ifsc_code: bank.ifsc_code ?? null,
      account_masked: maskBankAccountNumber(bank.account_number),
      upi_id: employee.upi_id ?? null,
    };

    // Atomic row-locked reservation prevents duplicate payouts
    const { data: reserved, error: resErr } = await adminDb.rpc(
      "reserve_payroll_payout",
      {
        p_account_id: ctx.accountId,
        p_slip_id: slipId,
        p_actor_user_id: ctx.userId,
        p_payout_mode: mode,
        p_beneficiary_snapshot: beneficiarySnapshot,
        p_idempotency_key: idempotencyKey,
      },
    );

    if (resErr) {
      const code = resErr.code === "P0002" ? 404 : 400;
      return NextResponse.json({ error: resErr.message }, { status: code });
    }

    const resObj = reserved as {
      payout: { id: string; status: string; external_payout_id?: string };
      deduplicated: boolean;
    };

    if (resObj.deduplicated) {
      return NextResponse.json({
        payout: resObj.payout,
        deduplicated: true,
      });
    }

    const rzpResult = await executeRazorpayXPayout({
      creds,
      accountId: ctx.accountId,
      payoutId: resObj.payout.id,
      slipId,
      amount: Number(slip.net_pay),
      currency: "INR",
      mode,
      beneficiaryName: bank.account_holder || employee.full_name,
      bankAccountNumber: bank.account_number,
      ifscCode: bank.ifsc_code,
      upiId: employee.upi_id ?? undefined,
      idempotencyKey,
    });

    const nowIso = new Date().toISOString();
    if (!rzpResult.ok) {
      await adminDb
        .from("payroll_payouts")
        .update({
          status: "failed",
          failure_reason: rzpResult.error,
          updated_at: nowIso,
        })
        .eq("id", resObj.payout.id)
        .eq("account_id", ctx.accountId);

      // Never mark salary slip paid when payout fails
      return NextResponse.json(
        { error: rzpResult.error, status: "failed" },
        { status: 502 },
      );
    }

    // Store external payout ID; salary slip stays "issued" until webhook confirms "processed"
    const isImmediateProcessed = rzpResult.status === "processed";
    await adminDb
      .from("payroll_payouts")
      .update({
        external_payout_id: rzpResult.externalPayoutId,
        status: isImmediateProcessed ? "processed" : "processing",
        settled_at: isImmediateProcessed ? nowIso : null,
        updated_at: nowIso,
      })
      .eq("id", resObj.payout.id)
      .eq("account_id", ctx.accountId);

    if (isImmediateProcessed) {
      await adminDb
        .from("payroll_salary_slips")
        .update({
          status: "paid",
          paid_at: nowIso,
          payment_date: nowIso.slice(0, 10),
          payment_reference: rzpResult.externalPayoutId,
          updated_by: ctx.userId,
          updated_at: nowIso,
        })
        .eq("id", slipId)
        .eq("account_id", ctx.accountId);
    }

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "payroll",
      entity_type: "payout",
      entity_id: resObj.payout.id,
      action: "payout.initiated",
      actor_user_id: ctx.userId,
      details: {
        slip_id: slipId,
        external_payout_id: rzpResult.externalPayoutId,
        status: rzpResult.status,
      },
    });

    return NextResponse.json({
      payout: {
        ...resObj.payout,
        external_payout_id: rzpResult.externalPayoutId,
        status: isImmediateProcessed ? "processed" : "processing",
      },
    });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
