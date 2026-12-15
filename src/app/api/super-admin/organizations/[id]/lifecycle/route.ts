import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { hashInviteToken } from "@/lib/auth/invitations";
import {
  enforcePlatformRateLimit,
  PlatformAdminError,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";
import { invalidateEntitlementCache } from "@/lib/platform/entitlements";
import { invalidateAccountLifecycleCache } from "@/lib/platform/lifecycle";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const LIFECYCLE_OPS = new Set([
  "suspend",
  "reactivate",
  "archive",
  "restore",
  "set_expiry",
  "extend_expiry",
  "clear_expiry",
]);

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requirePlatformAdmin({
      minRole: "admin",
      requireRecentAuth: true,
      request,
    });
    await enforcePlatformRateLimit(`sa:orgs:lifecycle:${ctx.userId}`, 25, 60);

    const { id } = await params;
    if (!UUID_RE.test(id)) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Invalid organization ID.",
      );
    }

    const body = (await request.json().catch(() => null)) as {
      operation?: unknown;
      reason?: unknown;
      expiresAt?: unknown;
      extendDays?: unknown;
    } | null;

    const operation =
      typeof body?.operation === "string" ? body.operation.trim() : "";

    const admin = supabaseAdmin();
    const requestId = randomUUID();

    if (operation === "resend_activation") {
      const { data: acc, error: accErr } = await admin
        .from("accounts")
        .select("id, owner_user_id")
        .eq("id", id)
        .maybeSingle();

      if (accErr) throw accErr;
      if (!acc) {
        throw new PlatformAdminError(404, "NOT_FOUND", "Organization not found.");
      }

      const { data: ownerProf } = await admin
        .from("profiles")
        .select("full_name, email")
        .eq("user_id", acc.owner_user_id as string)
        .maybeSingle();

      if (!ownerProf?.email) {
        throw new PlatformAdminError(
          400,
          "OWNER_NOT_FOUND",
          "Owner profile email could not be resolved.",
        );
      }

      // Expire any previous unactivated tokens for this account before issuing a fresh one
      await admin
        .from("account_owner_activations")
        .update({ expires_at: new Date().toISOString() })
        .eq("account_id", id)
        .is("activated_at", null);

      const rawToken = randomBytes(32).toString("base64url");
      const tokenHash = hashInviteToken(rawToken);
      const tokenExpiresAt = new Date(
        Date.now() + 7 * 24 * 60 * 60 * 1000,
      ).toISOString();

      const { error: insErr } = await admin
        .from("account_owner_activations")
        .insert({
          account_id: id,
          owner_user_id: acc.owner_user_id as string,
          owner_email: ownerProf.email as string,
          owner_full_name: (ownerProf.full_name as string) || "Organization Owner",
          token_hash: tokenHash,
          expires_at: tokenExpiresAt,
          created_by: ctx.userId,
        });

      if (insErr) throw insErr;

      await admin.from("platform_audit_logs").insert({
        admin_user_id: ctx.userId,
        target_account_id: id,
        target_user_id: acc.owner_user_id as string,
        action: "organization.activation_resent",
        previous_state: null,
        new_state: { expires_at: tokenExpiresAt },
        request_id: requestId,
      });

      const origin =
        request.headers.get("origin") ||
        process.env.NEXT_PUBLIC_SITE_URL ||
        "https://nedvixcrm.nedvixventures.online";
      const activationUrl = `${origin.replace(/\/+$/, "")}/activate-owner/${rawToken}`;

      return NextResponse.json({
        ok: true,
        activationUrl,
        expiresAt: tokenExpiresAt,
        requestId,
      });
    }

    if (!LIFECYCLE_OPS.has(operation)) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Unsupported lifecycle operation.",
      );
    }

    const reason =
      typeof body?.reason === "string" ? body.reason.trim() || null : null;
    const expiresAt =
      typeof body?.expiresAt === "string" && body.expiresAt.trim()
        ? new Date(body.expiresAt).toISOString()
        : null;
    const extendDays =
      typeof body?.extendDays === "number"
        ? Math.trunc(body.extendDays)
        : typeof body?.extendDays === "string" && body.extendDays.trim()
          ? Math.trunc(Number(body.extendDays))
          : null;

    if (operation === "set_expiry" && !expiresAt) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "A valid expiry date is required.",
      );
    }

    if (
      operation === "extend_expiry" &&
      (extendDays === null || !Number.isFinite(extendDays) || extendDays <= 0)
    ) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Extension days must be a positive integer.",
      );
    }

    const { data, error } = await admin.rpc("manage_organization_lifecycle", {
      p_actor_user_id: ctx.userId,
      p_account_id: id,
      p_operation: operation,
      p_reason: reason,
      p_expires_at: expiresAt,
      p_extend_days: extendDays,
      p_request_id: requestId,
    });

    if (error) {
      if (error.code === "22023") {
        throw new PlatformAdminError(400, "INVALID_INPUT", error.message);
      }
      if (error.code === "42501") {
        throw new PlatformAdminError(403, "FORBIDDEN", error.message);
      }
      throw error;
    }

    invalidateAccountLifecycleCache(id);
    invalidateEntitlementCache(id);

    return NextResponse.json({
      organization: data,
      requestId,
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
