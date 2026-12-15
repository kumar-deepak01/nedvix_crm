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

export async function GET() {
  try {
    const ctx = await requirePlatformAdmin({ minRole: "admin" });
    await enforcePlatformRateLimit(`sa:admins:list:${ctx.userId}`, 60, 60);

    const admin = supabaseAdmin();
    const { data: rows, error } = await admin
      .from("platform_admins")
      .select("user_id, role, is_active, created_by, created_at, updated_at")
      .order("created_at", { ascending: true });

    if (error) throw error;

    const userIds = (rows ?? []).map((r) => r.user_id as string);
    const profileMap = new Map<
      string,
      { full_name: string | null; email: string | null }
    >();

    if (userIds.length > 0) {
      const { data: profiles } = await admin
        .from("profiles")
        .select("user_id, full_name, email")
        .in("user_id", userIds);

      for (const p of profiles ?? []) {
        profileMap.set(p.user_id as string, {
          full_name: (p.full_name as string | null) ?? null,
          email: (p.email as string | null) ?? null,
        });
      }
    }

    const enriched = await Promise.all(
      (rows ?? []).map(async (row) => {
        const uid = row.user_id as string;
        const prof = profileMap.get(uid);
        let email = prof?.email ?? null;
        let fullName = prof?.full_name ?? null;
        let emailVerified = false;

        const { data: authRes } = await admin.auth.admin.getUserById(uid);
        if (authRes?.user) {
          email = authRes.user.email ?? email;
          emailVerified = Boolean(authRes.user.email_confirmed_at);
          if (!fullName && typeof authRes.user.user_metadata?.full_name === "string") {
            fullName = authRes.user.user_metadata.full_name;
          }
        }

        return {
          userId: uid,
          fullName,
          email,
          emailVerified,
          role: row.role,
          isActive: row.is_active,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        };
      }),
    );

    return NextResponse.json({
      admins: enriched,
      currentUserId: ctx.userId,
      currentUserRole: ctx.role,
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({
      minRole: "owner",
      requireRecentAuth: true,
      request,
    });
    await enforcePlatformRateLimit(`sa:admins:add:${ctx.userId}`, 15, 60);

    const body = (await request.json().catch(() => null)) as {
      email?: unknown;
      userId?: unknown;
      role?: unknown;
    } | null;

    if (!body || !isPlatformRole(body.role)) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "A valid platform role ('owner' or 'admin') is required.",
      );
    }

    const admin = supabaseAdmin();
    let targetUserId: string | null = null;

    if (typeof body.userId === "string" && body.userId.trim()) {
      const candidate = body.userId.trim();
      if (!UUID_RE.test(candidate)) {
        throw new PlatformAdminError(400, "INVALID_INPUT", "Invalid user ID format.");
      }
      const { data: authRes, error: authErr } = await admin.auth.admin.getUserById(candidate);
      if (authErr || !authRes?.user) {
        throw new PlatformAdminError(
          404,
          "USER_NOT_FOUND",
          "No existing authentication user found for that ID.",
        );
      }
      if (!authRes.user.email_confirmed_at) {
        throw new PlatformAdminError(
          400,
          "EMAIL_UNVERIFIED",
          "Target user must have a verified email address before becoming a platform administrator.",
        );
      }
      targetUserId = authRes.user.id;
    } else if (typeof body.email === "string" && body.email.trim()) {
      const normalizedEmail = body.email.trim().toLowerCase();
      const { data: profileMatches, error: profErr } = await admin
        .from("profiles")
        .select("user_id, email")
        .ilike("email", normalizedEmail)
        .limit(2);

      if (profErr) throw profErr;
      if (!profileMatches || profileMatches.length === 0) {
        throw new PlatformAdminError(
          404,
          "USER_NOT_FOUND",
          "No existing verified user found with that email address.",
        );
      }

      const candidateId = profileMatches[0].user_id as string;
      const { data: authRes, error: authErr } = await admin.auth.admin.getUserById(candidateId);
      if (
        authErr ||
        !authRes?.user ||
        authRes.user.email?.toLowerCase() !== normalizedEmail
      ) {
        throw new PlatformAdminError(
          404,
          "USER_NOT_FOUND",
          "Verified authentication identity does not match that email.",
        );
      }
      if (!authRes.user.email_confirmed_at) {
        throw new PlatformAdminError(
          400,
          "EMAIL_UNVERIFIED",
          "Target user must have a verified email address before becoming a platform administrator.",
        );
      }
      targetUserId = authRes.user.id;
    } else {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Provide an existing verified user's email address or user ID.",
      );
    }

    const requestId = randomUUID();
    const { data, error } = await admin.rpc("manage_platform_admin", {
      p_actor_user_id: ctx.userId,
      p_target_user_id: targetUserId,
      p_operation: "add",
      p_role: body.role,
      p_request_id: requestId,
    });

    if (error) {
      if (error.code === "23505") {
        throw new PlatformAdminError(
          409,
          "ALREADY_ADMIN",
          "User is already a platform administrator.",
        );
      }
      if (error.code === "22023") {
        throw new PlatformAdminError(400, "INVALID_INPUT", error.message);
      }
      if (error.code === "42501") {
        throw new PlatformAdminError(403, "FORBIDDEN", error.message);
      }
      throw error;
    }

    return NextResponse.json({ admin: data, requestId }, { status: 201 });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
