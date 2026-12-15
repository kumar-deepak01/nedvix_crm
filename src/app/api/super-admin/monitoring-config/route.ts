import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  PlatformAdminError,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";
import {
  extractSupabaseProjectRef,
  type MeasurementFrequency,
} from "@/lib/platform/resource-monitoring";

export const dynamic = "force-dynamic";

const VALID_FREQUENCIES = new Set<MeasurementFrequency>([
  "manual",
  "daily",
  "hourly_6",
  "hourly_12",
]);

export async function GET() {
  try {
    const ctx = await requirePlatformAdmin({ minRole: "admin" });
    await enforcePlatformRateLimit(`sa:monitoring:read:${ctx.userId}`, 60, 60);

    const admin = supabaseAdmin();
    const { data, error } = await admin
      .from("platform_monitoring_config")
      .select("*")
      .eq("id", 1)
      .maybeSingle();

    if (error && error.code !== "42P01" && error.code !== "PGRST205") {
      throw error;
    }

    return NextResponse.json({
      migrationPending:
        error?.code === "42P01" || error?.code === "PGRST205",
      config: {
        measurementFrequency: data?.measurement_frequency ?? "daily",
        retentionDays: Number(data?.retention_days ?? 90),
        warningThresholdPct: Number(data?.warning_threshold_pct ?? 70),
        elevatedThresholdPct: Number(data?.elevated_threshold_pct ?? 85),
        criticalThresholdPct: Number(data?.critical_threshold_pct ?? 95),
        batchSize: Number(data?.batch_size ?? 10),
        lastRunAt: data?.last_run_at ?? null,
        lastSuccessAt: data?.last_success_at ?? null,
        lastFailureAt: data?.last_failure_at ?? null,
        lastError: data?.last_error ?? null,
        supabaseMonitoringConfigured: Boolean(
          process.env.SUPABASE_MANAGEMENT_ACCESS_TOKEN?.trim() &&
            extractSupabaseProjectRef(),
        ),
        vercelMonitoringConfigured: Boolean(
          process.env.VERCEL_ACCESS_TOKEN?.trim() &&
            process.env.VERCEL_PROJECT_ID?.trim(),
        ),
      },
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({
      minRole: "admin",
      requireRecentAuth: true,
      request,
    });
    await enforcePlatformRateLimit(`sa:monitoring:write:${ctx.userId}`, 20, 300);

    const body = (await request.json().catch(() => null)) as {
      measurementFrequency?: unknown;
      retentionDays?: unknown;
      warningThresholdPct?: unknown;
      elevatedThresholdPct?: unknown;
      criticalThresholdPct?: unknown;
      batchSize?: unknown;
    } | null;

    const admin = supabaseAdmin();
    const { data: prev, error: prevErr } = await admin
      .from("platform_monitoring_config")
      .select("*")
      .eq("id", 1)
      .maybeSingle();

    if (prevErr) throw prevErr;

    const measurementFrequency =
      typeof body?.measurementFrequency === "string"
        ? (body.measurementFrequency as MeasurementFrequency)
        : ((prev?.measurement_frequency as MeasurementFrequency) ?? "daily");

    if (!VALID_FREQUENCIES.has(measurementFrequency)) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Invalid measurement frequency.",
      );
    }

    const retentionDays =
      body?.retentionDays !== undefined
        ? Number(body.retentionDays)
        : Number(prev?.retention_days ?? 90);
    if (!Number.isInteger(retentionDays) || retentionDays < 7 || retentionDays > 365) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Retention days must be an integer between 7 and 365.",
      );
    }

    const warningThresholdPct =
      body?.warningThresholdPct !== undefined
        ? Number(body.warningThresholdPct)
        : Number(prev?.warning_threshold_pct ?? 70);
    const elevatedThresholdPct =
      body?.elevatedThresholdPct !== undefined
        ? Number(body.elevatedThresholdPct)
        : Number(prev?.elevated_threshold_pct ?? 85);
    const criticalThresholdPct =
      body?.criticalThresholdPct !== undefined
        ? Number(body.criticalThresholdPct)
        : Number(prev?.critical_threshold_pct ?? 95);

    if (
      !Number.isInteger(warningThresholdPct) ||
      !Number.isInteger(elevatedThresholdPct) ||
      !Number.isInteger(criticalThresholdPct) ||
      warningThresholdPct < 1 ||
      warningThresholdPct >= elevatedThresholdPct ||
      elevatedThresholdPct >= criticalThresholdPct ||
      criticalThresholdPct > 100
    ) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Thresholds must satisfy 1 <= warning < elevated < critical <= 100.",
      );
    }

    const batchSize =
      body?.batchSize !== undefined
        ? Number(body.batchSize)
        : Number(prev?.batch_size ?? 10);
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Batch size must be an integer between 1 and 100.",
      );
    }

    const { error: updErr } = await admin
      .from("platform_monitoring_config")
      .update({
        measurement_frequency: measurementFrequency,
        retention_days: retentionDays,
        warning_threshold_pct: warningThresholdPct,
        elevated_threshold_pct: elevatedThresholdPct,
        critical_threshold_pct: criticalThresholdPct,
        batch_size: batchSize,
        updated_by: ctx.userId,
      })
      .eq("id", 1);

    if (updErr) throw updErr;

    const reqId = randomUUID();
    const auditInserts: Array<Record<string, unknown>> = [];

    if (
      prev &&
      (prev.warning_threshold_pct !== warningThresholdPct ||
        prev.elevated_threshold_pct !== elevatedThresholdPct ||
        prev.critical_threshold_pct !== criticalThresholdPct)
    ) {
      auditInserts.push({
        admin_user_id: ctx.userId,
        action: "monitoring_thresholds.updated",
        previous_state: {
          warning: prev.warning_threshold_pct,
          elevated: prev.elevated_threshold_pct,
          critical: prev.critical_threshold_pct,
        },
        new_state: {
          warning: warningThresholdPct,
          elevated: elevatedThresholdPct,
          critical: criticalThresholdPct,
        },
        request_id: reqId,
      });
    }

    if (prev && prev.retention_days !== retentionDays) {
      auditInserts.push({
        admin_user_id: ctx.userId,
        action: "monitoring_retention.updated",
        previous_state: { retentionDays: prev.retention_days },
        new_state: { retentionDays },
        request_id: reqId,
      });
    }

    auditInserts.push({
      admin_user_id: ctx.userId,
      action: "monitoring_config.updated",
      previous_state: prev
        ? {
            measurementFrequency: prev.measurement_frequency,
            batchSize: prev.batch_size,
          }
        : null,
      new_state: { measurementFrequency, batchSize },
      request_id: reqId,
    });

    await admin.from("platform_audit_logs").insert(auditInserts);

    return NextResponse.json({
      ok: true,
      config: {
        measurementFrequency,
        retentionDays,
        warningThresholdPct,
        elevatedThresholdPct,
        criticalThresholdPct,
        batchSize,
      },
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
