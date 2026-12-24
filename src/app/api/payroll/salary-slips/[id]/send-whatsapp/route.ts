import { NextResponse } from "next/server";
import { z } from "zod";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";
import { deliverSalarySlipViaWhatsApp } from "@/lib/billing/whatsapp-salary";

const bodySchema = z.object({
  retry: z.boolean().optional().default(false),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("payroll.share");
    const { id } = await context.params;
    const raw = await request.json().catch(() => ({}));
    const parsed = bodySchema.safeParse(raw);
    const isRetry = parsed.success ? parsed.data.retry : false;

    const result = await deliverSalarySlipViaWhatsApp({
      adminDb,
      accountId: ctx.accountId,
      slipId: id,
      actorUserId: ctx.userId,
      isRetry,
    });

    if (!result.ok && result.status === "failed") {
      return NextResponse.json({ error: result.error, result }, { status: 400 });
    }
    return NextResponse.json({ result });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
