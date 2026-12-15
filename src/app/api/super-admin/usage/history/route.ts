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

export async function GET(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({ minRole: "admin" });
    await enforcePlatformRateLimit(`sa:usage:history:${ctx.userId}`, 60, 60);

    const url = new URL(request.url);
    const accountId = (url.searchParams.get("accountId") ?? "").trim();
    if (!UUID_RE.test(accountId)) {
      throw new PlatformAdminError(400, "INVALID_INPUT", "Valid accountId is required.");
    }

    const days = [7, 30, 90].includes(Number(url.searchParams.get("days")))
      ? Number(url.searchParams.get("days"))
      : 30;
    const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const admin = supabaseAdmin();
    const { data, error } = await admin
      .from("organization_usage_snapshots")
      .select(
        "snapshot_date, measured_at, measurement_status, estimated_db_bytes, attributed_media_bytes, total_tracked_bytes, media_object_count, ai_metrics, workload_metrics",
      )
      .eq("account_id", accountId)
      .gte("snapshot_date", cutoffDate)
      .order("snapshot_date", { ascending: true });

    if (error && error.code !== "42P01" && error.code !== "PGRST205") {
      throw error;
    }

    return NextResponse.json({ snapshots: data ?? [] });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
