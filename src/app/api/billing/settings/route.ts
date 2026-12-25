import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOrgBranding } from "@/lib/billing/branding";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const settingsSchema = z.object({
  use_crm_branding: z.boolean().optional(),
  business_name: z.string().max(150).nullable().optional(),
  logo_url: z.string().max(500).nullable().optional(),
  address: z.string().max(500).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  email: z.string().max(160).nullable().optional(),
  website: z.string().max(250).nullable().optional(),
  gstin: z.string().max(32).nullable().optional(),
  pan: z.string().max(32).nullable().optional(),
  invoice_prefix: z.string().min(1).max(20).optional(),
  salary_slip_prefix: z.string().min(1).max(20).optional(),
  default_currency: z.string().length(3).optional(),
  default_payment_terms: z.string().max(120).optional(),
  bank_details: z
    .object({
      account_holder: z.string().max(120).optional(),
      bank_name: z.string().max(120).optional(),
      account_number: z.string().max(40).optional(),
      ifsc_code: z.string().max(32).optional(),
      branch: z.string().max(120).optional(),
    })
    .optional(),
  upi_id: z.string().max(120).nullable().optional(),
  authorized_signature_url: z.string().max(500).nullable().optional(),
  company_stamp_url: z.string().max(500).nullable().optional(),
  footer_message: z.string().max(300).nullable().optional(),
  accent_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  template_style: z.enum(["modern", "classic", "minimal"]).optional(),
  gst_enabled: z.boolean().optional(),
  auto_send_salary_slip_whatsapp: z.boolean().optional(),
  salary_slip_template_name: z.string().max(120).nullable().optional(),
  monthly_proration_policy: z
    .enum(["calendar_days", "fixed_30", "working_days"])
    .optional(),
  payroll_cycle_type: z
    .enum(["monthly", "weekly", "biweekly_15", "every_10_days", "flexible"])
    .optional(),
  payroll_cycle_anchor_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  payroll_payment_day_offset: z.number().int().min(0).max(31).optional(),
});

export async function GET() {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.view");
    const org = await resolveOrgBranding(adminDb, ctx.accountId);
    return NextResponse.json({
      settings: org.settings,
      branding: org.snapshot,
      account_name: org.accountName,
    });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission(
      "billing.manage_settings",
    );
    const body = await request.json().catch(() => null);
    const parsed = settingsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid settings" },
        { status: 400 },
      );
    }

    const nowIso = new Date().toISOString();
    const { data, error } = await adminDb
      .from("billing_settings")
      .upsert(
        {
          account_id: ctx.accountId,
          ...parsed.data,
          updated_by: ctx.userId,
          updated_at: nowIso,
        },
        { onConflict: "account_id" },
      )
      .select("*")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "billing",
      entity_type: "billing_settings",
      entity_id: ctx.accountId,
      action: "settings.updated",
      actor_user_id: ctx.userId,
      details: { template_style: data.template_style },
    });

    const org = await resolveOrgBranding(adminDb, ctx.accountId);
    return NextResponse.json({ settings: org.settings, branding: org.snapshot });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
