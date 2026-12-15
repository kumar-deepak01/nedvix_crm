import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({ minRole: "admin" });
    await enforcePlatformRateLimit(`sa:audit:${ctx.userId}`, 60, 60);

    const { searchParams } = new URL(request.url);
    const limitParam = Number(searchParams.get("limit") ?? "50");
    const limit = Number.isFinite(limitParam)
      ? Math.min(Math.max(Math.trunc(limitParam), 1), 100)
      : 50;
    const actionFilter = searchParams.get("action")?.trim() || null;

    const admin = supabaseAdmin();
    let query = admin
      .from("platform_audit_logs")
      .select(
        "id, admin_user_id, target_account_id, target_user_id, action, previous_state, new_state, request_id, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(limit);

    if (actionFilter) {
      query = query.ilike("action", `%${actionFilter}%`);
    }

    const { data: logs, error } = await query;
    if (error) throw error;

    const userIds = Array.from(
      new Set(
        (logs ?? [])
          .flatMap((l) => [l.admin_user_id, l.target_user_id])
          .filter(Boolean),
      ),
    ) as string[];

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

    return NextResponse.json({
      logs: (logs ?? []).map((log) => {
        const actor = log.admin_user_id
          ? profileMap.get(log.admin_user_id as string)
          : undefined;
        const targetUser = log.target_user_id
          ? profileMap.get(log.target_user_id as string)
          : undefined;
        return {
          id: log.id,
          action: log.action,
          actorUserId: log.admin_user_id,
          actorEmail: actor?.email ?? null,
          actorName: actor?.full_name ?? null,
          targetAccountId: log.target_account_id,
          targetUserId: log.target_user_id,
          targetEmail: targetUser?.email ?? null,
          previousState: log.previous_state,
          newState: log.new_state,
          requestId: log.request_id,
          createdAt: log.created_at,
        };
      }),
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
