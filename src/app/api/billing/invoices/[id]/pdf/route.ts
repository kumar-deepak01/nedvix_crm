import { resolveOrgBranding } from "@/lib/billing/branding";
import { buildInvoiceFilename, generateInvoicePdf } from "@/lib/billing/pdf";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";
import type { BillingInvoice } from "@/lib/billing/types";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.view");
    const { id } = await context.params;

    const { data: invoice, error } = await adminDb
      .from("billing_invoices")
      .select("*, items:billing_invoice_items(*)")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (error || !invoice) {
      return new Response("Invoice not found", { status: 404 });
    }

    const fallback = invoice.status !== "draft" && invoice.branding_snapshot?.business_name?.trim()
      ? undefined
      : (await resolveOrgBranding(adminDb, ctx.accountId)).snapshot;
    const pdfBytes = await generateInvoicePdf(
      invoice as unknown as BillingInvoice,
      fallback,
    );
    const filename = buildInvoiceFilename(invoice as { invoice_number: string; customer_name: string });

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
