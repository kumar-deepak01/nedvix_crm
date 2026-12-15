import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { runCentralizedResourceMeasurement } from "@/lib/platform/resource-monitoring";

export const dynamic = "force-dynamic";

function safeEqual(aRaw: string | null, bRaw: string | undefined): boolean {
  if (!aRaw || !bRaw) return false;
  const a = Buffer.from(aRaw, "utf8");
  const b = Buffer.from(bRaw, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function verifyCronSecret(request: Request): boolean {
  const customHeader = request.headers.get("x-cron-secret");
  if (safeEqual(customHeader, process.env.AUTOMATION_CRON_SECRET)) {
    return true;
  }

  const authHeader = request.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (safeEqual(token, process.env.CRON_SECRET)) {
      return true;
    }
  }

  return false;
}

const MIN_INTERVAL_MS: Record<string, number> = {
  daily: 20 * 60 * 60 * 1000,
  hourly_12: 11 * 60 * 60 * 1000,
  hourly_6: 5.5 * 60 * 60 * 1000,
};

export async function GET(request: Request) {
  if (!process.env.AUTOMATION_CRON_SECRET && !process.env.CRON_SECRET) {
    return NextResponse.json(
      { error: "Cron secret is not configured" },
      { status: 503 },
    );
  }
  if (!verifyCronSecret(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = supabaseAdmin();
  const { data: cfg, error: cfgErr } = await admin
    .from("platform_monitoring_config")
    .select("measurement_frequency, last_success_at")
    .eq("id", 1)
    .maybeSingle();

  if (cfgErr && cfgErr.code !== "42P01" && cfgErr.code !== "PGRST205") {
    return NextResponse.json({ error: cfgErr.message }, { status: 500 });
  }

  const freq = (cfg?.measurement_frequency as string | undefined) ?? "daily";
  if (freq === "manual") {
    return NextResponse.json({ ok: true, skipped: true, reason: "manual_only" });
  }

  const minMs = MIN_INTERVAL_MS[freq] ?? MIN_INTERVAL_MS.daily;
  if (cfg?.last_success_at) {
    const elapsed = Date.now() - Date.parse(cfg.last_success_at as string);
    if (Number.isFinite(elapsed) && elapsed < minMs) {
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: "within_frequency_window",
      });
    }
  }

  try {
    const result = await runCentralizedResourceMeasurement({ prune: true });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    console.error("[super-admin-usage-cron] failed:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Measurement failed" },
      { status: 500 },
    );
  }
}
