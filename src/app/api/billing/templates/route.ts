import { NextResponse } from "next/server";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

export async function GET() {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.view");

    const { data, error } = await adminDb
      .from("message_templates")
      .select("id, name, language, category, status, body_text, footer_text")
      .eq("account_id", ctx.accountId)
      .eq("status", "APPROVED")
      .eq("header_type", "document")
      .order("name", { ascending: true });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ templates: data ?? [] });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
