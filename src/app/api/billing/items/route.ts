import { NextResponse } from "next/server";
import { z } from "zod";
import {
  billingErrorResponse,
  requireBillingPermission,
} from "@/lib/billing/permissions";

const itemSchema = z.object({
  name: z.string().trim().min(1).max(150),
  description: z.string().max(400).nullable().optional(),
  hsn_sac: z.string().max(32).nullable().optional(),
  unit_price: z.number().min(0).max(1_000_000_000),
  tax_rate: z.number().min(0).max(100).default(0),
});

export async function GET() {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.view");
    const { data, error } = await adminDb
      .from("billing_items")
      .select("*")
      .eq("account_id", ctx.accountId)
      .eq("is_active", true)
      .order("name", { ascending: true });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ items: data ?? [] });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.create");
    const body = await request.json().catch(() => null);
    const parsed = itemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid item" },
        { status: 400 },
      );
    }

    const { data, error } = await adminDb
      .from("billing_items")
      .insert({
        account_id: ctx.accountId,
        ...parsed.data,
        created_by: ctx.userId,
        updated_by: ctx.userId,
      })
      .select("*")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ item: data }, { status: 201 });
  } catch (err) {
    return billingErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const { ctx, adminDb } = await requireBillingPermission("billing.edit");
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Item id is required" }, { status: 400 });
    }

    const { error } = await adminDb
      .from("billing_items")
      .update({ is_active: false, updated_by: ctx.userId, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("account_id", ctx.accountId);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return billingErrorResponse(err);
  }
}
