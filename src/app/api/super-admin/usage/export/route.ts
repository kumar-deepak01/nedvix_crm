import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";

export const dynamic = "force-dynamic";

function csvCell(val: unknown): string {
  const s = val === null || val === undefined ? "" : String(val);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function GET() {
  try {
    const ctx = await requirePlatformAdmin({ minRole: "admin" });
    await enforcePlatformRateLimit(`sa:usage:export:${ctx.userId}`, 10, 300);

    const admin = supabaseAdmin();
    const [{ data: accounts, error: accErr }, { data: snapshots, error: snapErr }] =
      await Promise.all([
        admin.from("accounts").select("id, name, status, expires_at").order("name"),
        admin
          .from("organization_usage_snapshots")
          .select("*")
          .order("snapshot_date", { ascending: false }),
      ]);

    if (accErr) throw accErr;
    if (snapErr && snapErr.code !== "42P01" && snapErr.code !== "PGRST205") {
      throw snapErr;
    }

    const latestByAccount = new Map<string, Record<string, unknown>>();
    for (const row of snapshots ?? []) {
      const accId = row.account_id as string;
      if (!latestByAccount.has(accId)) {
        latestByAccount.set(accId, row as Record<string, unknown>);
      }
    }

    const headers = [
      "Organization ID",
      "Organization Name",
      "Account Status",
      "Measurement Status",
      "Last Measured At",
      "Estimated DB Bytes",
      "Attributed Media Bytes",
      "Total Tracked Bytes",
      "Media Object Count",
      "Contacts",
      "Conversations",
      "Messages",
      "Leads",
      "AI Requests",
      "AI Tokens",
    ];

    const lines = [headers.map(csvCell).join(",")];
    const nowMs = Date.now();

    for (const acc of accounts ?? []) {
      const accId = acc.id as string;
      const snap = latestByAccount.get(accId);
      const rawStatus = (acc.status as string | null) ?? "active";
      const expMs = acc.expires_at ? Date.parse(acc.expires_at as string) : NaN;
      const effectiveStatus =
        rawStatus === "active" && Number.isFinite(expMs) && expMs <= nowMs
          ? "expired"
          : rawStatus;

      const entities = (snap?.entity_counts as Record<string, number>) ?? {};
      const ai = (snap?.ai_metrics as Record<string, number>) ?? {};

      lines.push(
        [
          accId,
          acc.name,
          effectiveStatus,
          snap ? snap.measurement_status : "not_measured",
          snap ? snap.measured_at : "",
          snap ? snap.estimated_db_bytes : 0,
          snap ? snap.attributed_media_bytes : 0,
          snap ? snap.total_tracked_bytes : 0,
          snap ? snap.media_object_count : 0,
          entities.contacts ?? 0,
          entities.conversations ?? 0,
          entities.messages ?? 0,
          entities.leads ?? 0,
          ai.total_requests ?? 0,
          ai.total_tokens ?? 0,
        ]
          .map(csvCell)
          .join(","),
      );
    }

    await admin.from("platform_audit_logs").insert({
      admin_user_id: ctx.userId,
      action: "resource_usage.csv_exported",
      new_state: { rowCount: (accounts ?? []).length },
      request_id: randomUUID(),
    });

    const dateTag = new Date().toISOString().slice(0, 10);
    return new NextResponse(lines.join("\r\n"), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="nedvixcrm-resource-usage-${dateTag}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
