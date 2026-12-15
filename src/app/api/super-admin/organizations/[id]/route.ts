import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  PlatformAdminError,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requirePlatformAdmin({
      minRole: "admin",
      requireRecentAuth: true,
      request,
    });
    await enforcePlatformRateLimit(`sa:orgs:edit:${ctx.userId}`, 30, 60);

    const { id } = await params;
    if (!UUID_RE.test(id)) {
      throw new PlatformAdminError(400, "INVALID_INPUT", "Invalid organization ID.");
    }

    const body = (await request.json().catch(() => null)) as {
      name?: unknown;
      businessCategory?: unknown;
      contactEmail?: unknown;
      contactPhone?: unknown;
      businessAddress?: unknown;
      website?: unknown;
      internalNotes?: unknown;
      planLabel?: unknown;
      expiresAt?: unknown;
    } | null;

    if (!body || typeof body.name !== "string" || !body.name.trim()) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Organization name is required.",
      );
    }

    const admin = supabaseAdmin();
    const { data: existing, error: fetchErr } = await admin
      .from("accounts")
      .select(
        "id, name, business_category, contact_email, contact_phone, business_address, website, internal_notes, plan_label, expires_at",
      )
      .eq("id", id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) {
      throw new PlatformAdminError(404, "NOT_FOUND", "Organization not found.");
    }

    const patch = {
      name: body.name.trim(),
      business_category:
        typeof body.businessCategory === "string"
          ? body.businessCategory.trim() || null
          : existing.business_category,
      contact_email:
        typeof body.contactEmail === "string"
          ? body.contactEmail.trim() || null
          : existing.contact_email,
      contact_phone:
        typeof body.contactPhone === "string"
          ? body.contactPhone.trim() || null
          : existing.contact_phone,
      business_address:
        typeof body.businessAddress === "string"
          ? body.businessAddress.trim() || null
          : existing.business_address,
      website:
        typeof body.website === "string"
          ? body.website.trim() || null
          : existing.website,
      internal_notes:
        typeof body.internalNotes === "string"
          ? body.internalNotes.trim() || null
          : existing.internal_notes,
      plan_label:
        typeof body.planLabel === "string"
          ? body.planLabel.trim() || null
          : existing.plan_label,
      expires_at:
        body.expiresAt === null || body.expiresAt === ""
          ? null
          : typeof body.expiresAt === "string"
            ? new Date(body.expiresAt).toISOString()
            : existing.expires_at,
    };

    const { data: updated, error: updateErr } = await admin
      .from("accounts")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();

    if (updateErr) throw updateErr;

    const requestId = randomUUID();
    await admin.from("platform_audit_logs").insert({
      admin_user_id: ctx.userId,
      target_account_id: id,
      action: "organization.updated",
      previous_state: {
        name: existing.name,
        business_category: existing.business_category,
        plan_label: existing.plan_label,
        expires_at: existing.expires_at,
      },
      new_state: {
        name: updated.name,
        business_category: updated.business_category,
        plan_label: updated.plan_label,
        expires_at: updated.expires_at,
      },
      request_id: requestId,
    });

    return NextResponse.json({ organization: updated, requestId });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
