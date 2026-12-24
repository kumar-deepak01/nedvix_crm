import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { BILLING_PERMISSION_KEYS } from "@/lib/billing/types";

const updatePermSchema = z.object({
  user_id: z.string().uuid(),
  permissions: z.array(z.enum(BILLING_PERMISSION_KEYS)),
});

export async function GET() {
  try {
    const ctx = await requireRole("owner");
    const adminDb = supabaseAdmin();
    const { data, error } = await adminDb
      .from("billing_permissions")
      .select("user_id, permissions, updated_at")
      .eq("account_id", ctx.accountId);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ permissions: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requireRole("owner");
    const body = await request.json().catch(() => null);
    const parsed = updatePermSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid permissions payload" },
        { status: 400 },
      );
    }

    const adminDb = supabaseAdmin();

    // Verify target user belongs to the caller's organization (tenant isolation)
    const { data: membership } = await adminDb
      .from("profiles")
      .select("user_id")
      .eq("user_id", parsed.data.user_id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!membership) {
      return NextResponse.json(
        { error: "User does not belong to this organization." },
        { status: 404 },
      );
    }

    const { data, error } = await adminDb
      .from("billing_permissions")
      .upsert(
        {
          account_id: ctx.accountId,
          user_id: parsed.data.user_id,
          permissions: parsed.data.permissions,
          updated_by: ctx.userId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "account_id,user_id" },
      )
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    await adminDb.from("billing_document_audit_logs").insert({
      account_id: ctx.accountId,
      domain: "billing",
      entity_type: "billing_permissions",
      entity_id: parsed.data.user_id,
      action: "permissions.updated",
      actor_user_id: ctx.userId,
      details: { permissions: parsed.data.permissions },
    });

    return NextResponse.json({ permission: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
