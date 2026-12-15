import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  isPlatformRole,
  PlatformAdminError,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const ctx = await requirePlatformAdmin({
      minRole: "owner",
      requireRecentAuth: true,
      request,
    });
    await enforcePlatformRateLimit(`sa:admins:mutate:${ctx.userId}`, 20, 60);

    const { userId } = await params;
    if (!UUID_RE.test(userId)) {
      throw new PlatformAdminError(400, "INVALID_INPUT", "Invalid user ID.");
    }

    const body = (await request.json().catch(() => null)) as {
      operation?: unknown;
      role?: unknown;
    } | null;

    const operation = body?.operation;
    if (
      operation !== "update_role" &&
      operation !== "deactivate" &&
      operation !== "reactivate"
    ) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Valid operation ('update_role', 'deactivate', or 'reactivate') is required.",
      );
    }

    if (operation === "update_role" && !isPlatformRole(body?.role)) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Valid platform role ('owner' or 'admin') is required.",
      );
    }

    const admin = supabaseAdmin();
    const requestId = randomUUID();
    const { data, error } = await admin.rpc("manage_platform_admin", {
      p_actor_user_id: ctx.userId,
      p_target_user_id: userId,
      p_operation: operation,
      p_role: operation === "update_role" ? (body?.role as string) : null,
      p_request_id: requestId,
    });

    if (error) {
      if (error.code === "P0001") {
        throw new PlatformAdminError(409, "FINAL_OWNER_PROTECTED", error.message);
      }
      if (error.code === "22023") {
        throw new PlatformAdminError(400, "INVALID_INPUT", error.message);
      }
      if (error.code === "42501") {
        throw new PlatformAdminError(403, "FORBIDDEN", error.message);
      }
      throw error;
    }

    return NextResponse.json({ admin: data, requestId });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
