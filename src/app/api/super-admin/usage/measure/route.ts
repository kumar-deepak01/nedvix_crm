import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  PlatformAdminError,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";
import { runCentralizedResourceMeasurement } from "@/lib/platform/resource-monitoring";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({
      minRole: "admin",
      requireRecentAuth: true,
      request,
    });
    // Strict rate limit for manual measurement refreshes (5 per 5 minutes)
    await enforcePlatformRateLimit(`sa:usage:measure:${ctx.userId}`, 5, 300);

    const body = (await request.json().catch(() => null)) as {
      accountId?: unknown;
      accountIds?: unknown;
    } | null;

    let accountIds: string[] | undefined;
    if (typeof body?.accountId === "string" && body.accountId.trim()) {
      const id = body.accountId.trim();
      if (!UUID_RE.test(id)) {
        throw new PlatformAdminError(400, "INVALID_INPUT", "Invalid organization ID.");
      }
      accountIds = [id];
    } else if (Array.isArray(body?.accountIds)) {
      const valid = body.accountIds
        .filter((v): v is string => typeof v === "string" && UUID_RE.test(v.trim()))
        .map((v) => v.trim())
        .slice(0, 20);
      if (valid.length === 0) {
        throw new PlatformAdminError(400, "INVALID_INPUT", "No valid organization IDs provided.");
      }
      accountIds = valid;
    }

    const result = await runCentralizedResourceMeasurement({
      accountIds,
      prune: !accountIds,
    });

    if (!result.acquired) {
      return NextResponse.json(
        { error: "A resource measurement run is already in progress. Try again shortly." },
        { status: 409 },
      );
    }

    const admin = supabaseAdmin();
    await admin.from("platform_audit_logs").insert({
      admin_user_id: ctx.userId,
      target_account_id: accountIds?.length === 1 ? accountIds[0] : null,
      action: "resource_usage.manual_measure",
      new_state: {
        snapshotDate: result.snapshotDate,
        processedAccounts: result.processedAccounts,
        succeededAccounts: result.succeededAccounts,
        failedAccounts: result.failedAccounts,
        scoped: Boolean(accountIds),
      },
      request_id: randomUUID(),
    });

    return NextResponse.json({ ok: true, result });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
