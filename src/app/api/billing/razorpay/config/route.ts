import { NextResponse } from "next/server";
import { z } from "zod";
import { encrypt } from "@/lib/whatsapp/encryption";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const configSchema = z.object({
  is_active: z.boolean().optional(),
  key_id: z.string().trim().max(120).nullable().optional(),
  key_secret: z.string().trim().max(240).optional(),
  webhook_secret: z.string().trim().max(240).optional(),
  razorpayx_enabled: z.boolean().optional(),
  razorpayx_account_number: z.string().trim().max(60).nullable().optional(),
  razorpayx_key_id: z.string().trim().max(120).nullable().optional(),
  razorpayx_key_secret: z.string().trim().max(240).optional(),
  razorpayx_webhook_secret: z.string().trim().max(240).optional(),
});

export async function GET() {
  try {
    const { ctx, adminDb } = await requireBillingPermission(
      "billing.manage_settings",
    );
    const { data } = await adminDb
      .from("billing_razorpay_configs")
      .select(
        "is_active, key_id, encrypted_key_secret, encrypted_webhook_secret, razorpayx_enabled, razorpayx_account_number, razorpayx_key_id, encrypted_razorpayx_key_secret, encrypted_razorpayx_webhook_secret, updated_at",
      )
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    return NextResponse.json({
      config: {
        is_active: data?.is_active ?? false,
        key_id: data?.key_id ?? "",
        has_key_secret: Boolean(data?.encrypted_key_secret),
        has_webhook_secret: Boolean(data?.encrypted_webhook_secret),
        razorpayx_enabled: data?.razorpayx_enabled ?? false,
        razorpayx_account_number: data?.razorpayx_account_number ?? "",
        razorpayx_key_id: data?.razorpayx_key_id ?? "",
        has_razorpayx_key_secret: Boolean(data?.encrypted_razorpayx_key_secret),
        has_razorpayx_webhook_secret: Boolean(
          data?.encrypted_razorpayx_webhook_secret,
        ),
        updated_at: data?.updated_at ?? null,
      },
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
    const parsed = configSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid Razorpay config" },
        { status: 400 },
      );
    }

    const input = parsed.data;
    const patch: Record<string, unknown> = {
      account_id: ctx.accountId,
      updated_by: ctx.userId,
      updated_at: new Date().toISOString(),
    };

    if (input.is_active !== undefined) patch.is_active = input.is_active;
    if (input.key_id !== undefined) patch.key_id = input.key_id || null;
    if (input.key_secret) patch.encrypted_key_secret = encrypt(input.key_secret);
    if (input.webhook_secret) {
      patch.encrypted_webhook_secret = encrypt(input.webhook_secret);
    }
    if (input.razorpayx_enabled !== undefined) {
      patch.razorpayx_enabled = input.razorpayx_enabled;
    }
    if (input.razorpayx_account_number !== undefined) {
      patch.razorpayx_account_number = input.razorpayx_account_number || null;
    }
    if (input.razorpayx_key_id !== undefined) {
      patch.razorpayx_key_id = input.razorpayx_key_id || null;
    }
    if (input.razorpayx_key_secret) {
      patch.encrypted_razorpayx_key_secret = encrypt(
        input.razorpayx_key_secret,
      );
    }
    if (input.razorpayx_webhook_secret) {
      patch.encrypted_razorpayx_webhook_secret = encrypt(
        input.razorpayx_webhook_secret,
      );
    }

    const { error } = await adminDb
      .from("billing_razorpay_configs")
      .upsert(patch, { onConflict: "account_id" });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "billing",
      entity_type: "razorpay_config",
      entity_id: ctx.accountId,
      action: "razorpay_config.updated",
      actor_user_id: ctx.userId,
      details: {
        is_active: input.is_active,
        razorpayx_enabled: input.razorpayx_enabled,
      },
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
