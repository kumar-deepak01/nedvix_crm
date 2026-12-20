import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { encrypt } from "@/lib/whatsapp/encryption";
import {
  CRM_MILESTONES,
  DEFAULT_META_ADS_CONFIG,
  normalizeMetaAdsConfig,
} from "@/lib/integrations/meta-ads/types";
import { verifyMetaDatasetConnection } from "@/lib/integrations/meta-ads/capi";

const updateMetaAdsSchema = z.object({
  meta_business_id: z.string().max(64).optional(),
  waba_id: z.string().max(64).optional(),
  dataset_id: z.string().max(64).optional(),
  ad_account_id: z.string().max(64).optional(),
  test_event_code: z.string().max(64).optional(),
  attribution_window_days: z.number().int().min(1).max(28).optional(),
  consent_confirmed: z.boolean().optional(),
  event_sharing_enabled: z.boolean().optional(),
  enabled_milestones: z
    .record(z.enum(CRM_MILESTONES), z.boolean())
    .optional(),
  stage_mapping: z.record(z.string(), z.string()).optional(),
  access_token: z.string().min(10).max(2048).optional(),
  verify_on_save: z.boolean().optional(),
});

export async function GET() {
  try {
    const ctx = await requireRole("admin");
    const admin = supabaseAdmin();

    const [integrationRes, waConfigRes, pipelinesRes, stagesRes] =
      await Promise.all([
        admin
          .from("organization_integrations")
          .select(
            "id, provider, status, event_sharing_enabled, encrypted_access_token, config, last_verified_at, last_successful_event_at, last_error, updated_at",
          )
          .eq("account_id", ctx.accountId)
          .eq("provider", "meta_ads")
          .maybeSingle(),
        admin
          .from("whatsapp_config")
          .select("waba_id, status")
          .eq("account_id", ctx.accountId)
          .maybeSingle(),
        ctx.supabase
          .from("pipelines")
          .select("id, name")
          .eq("account_id", ctx.accountId)
          .order("created_at", { ascending: true }),
        ctx.supabase
          .from("pipeline_stages")
          .select("id, pipeline_id, name, position, color")
          .eq("account_id", ctx.accountId)
          .order("position", { ascending: true }),
      ]);

    if (
      integrationRes.error &&
      integrationRes.error.code !== "42P01" &&
      integrationRes.error.code !== "PGRST205"
    ) {
      return NextResponse.json(
        { error: "Failed to load Meta Ads integration" },
        { status: 500 },
      );
    }

    const row = integrationRes.data;
    const config = row
      ? normalizeMetaAdsConfig(row.config as Record<string, unknown>)
      : {
          ...DEFAULT_META_ADS_CONFIG,
          waba_id: waConfigRes.data?.waba_id ?? "",
        };

    return NextResponse.json({
      integration: {
        status: row?.status ?? "not_connected",
        event_sharing_enabled: row?.event_sharing_enabled ?? false,
        has_access_token: Boolean(row?.encrypted_access_token),
        config,
        last_verified_at: row?.last_verified_at ?? null,
        last_successful_event_at: row?.last_successful_event_at ?? null,
        last_error: row?.last_error ?? null,
        updated_at: row?.updated_at ?? null,
      },
      existing_whatsapp_waba_id: waConfigRes.data?.waba_id ?? null,
      pipelines: pipelinesRes.data ?? [],
      stages: stagesRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);
    const parsed = updateMetaAdsSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
        { status: 400 },
      );
    }

    const admin = supabaseAdmin();
    const { data: existing } = await admin
      .from("organization_integrations")
      .select(
        "id, status, event_sharing_enabled, encrypted_access_token, config, last_verified_at",
      )
      .eq("account_id", ctx.accountId)
      .eq("provider", "meta_ads")
      .maybeSingle();

    const prevConfig = normalizeMetaAdsConfig(
      existing?.config as Record<string, unknown> | undefined,
    );
    const input = parsed.data;

    const nextConfig = normalizeMetaAdsConfig({
      ...prevConfig,
      ...(input.meta_business_id !== undefined
        ? { meta_business_id: input.meta_business_id }
        : {}),
      ...(input.waba_id !== undefined ? { waba_id: input.waba_id } : {}),
      ...(input.dataset_id !== undefined
        ? { dataset_id: input.dataset_id }
        : {}),
      ...(input.ad_account_id !== undefined
        ? { ad_account_id: input.ad_account_id }
        : {}),
      ...(input.test_event_code !== undefined
        ? { test_event_code: input.test_event_code }
        : {}),
      ...(input.attribution_window_days !== undefined
        ? { attribution_window_days: input.attribution_window_days }
        : {}),
      ...(input.consent_confirmed !== undefined
        ? { consent_confirmed: input.consent_confirmed }
        : {}),
      ...(input.enabled_milestones !== undefined
        ? {
            enabled_milestones: {
              ...prevConfig.enabled_milestones,
              ...input.enabled_milestones,
            },
          }
        : {}),
      ...(input.stage_mapping !== undefined
        ? { stage_mapping: input.stage_mapping }
        : {}),
    });

    let encryptedToken = existing?.encrypted_access_token ?? null;
    if (input.access_token) {
      encryptedToken = encrypt(input.access_token.trim());
    }

    let nextStatus = existing?.status ?? "not_connected";
    let nextVerifiedAt = existing?.last_verified_at ?? null;
    let nextError: string | null = null;

    if (input.verify_on_save && input.access_token) {
      const check = await verifyMetaDatasetConnection({
        accessToken: input.access_token.trim(),
        wabaId: nextConfig.waba_id,
        datasetId: nextConfig.dataset_id,
        metaBusinessId: nextConfig.meta_business_id || undefined,
      });
      if (check.ok) {
        nextStatus = "connected";
        nextVerifiedAt = new Date().toISOString();
      } else {
        nextStatus = "action_required";
        nextError = check.error ?? "Verification failed";
      }
    } else if (
      nextStatus === "not_connected" &&
      encryptedToken &&
      nextConfig.waba_id &&
      nextConfig.dataset_id
    ) {
      nextStatus = "paused";
    }

    const requestedSharing =
      input.event_sharing_enabled ?? existing?.event_sharing_enabled ?? false;
    if (requestedSharing && nextStatus !== "connected") {
      return NextResponse.json(
        {
          error:
            "Verify and connect your Meta Dataset before enabling event sharing.",
        },
        { status: 400 },
      );
    }
    if (requestedSharing && !nextConfig.consent_confirmed) {
      return NextResponse.json(
        {
          error:
            "Please confirm Meta Business Tools data privacy & consent requirements before enabling event sharing.",
        },
        { status: 400 },
      );
    }

    const nowIso = new Date().toISOString();
    const { data: saved, error: saveErr } = await admin
      .from("organization_integrations")
      .upsert(
        {
          account_id: ctx.accountId,
          provider: "meta_ads",
          status: nextStatus,
          event_sharing_enabled: requestedSharing,
          encrypted_access_token: encryptedToken,
          config: nextConfig,
          last_verified_at: nextVerifiedAt,
          last_error: nextError,
          connected_by: ctx.userId,
          updated_at: nowIso,
        },
        { onConflict: "account_id,provider" },
      )
      .select(
        "status, event_sharing_enabled, config, last_verified_at, last_successful_event_at, last_error",
      )
      .single();

    if (saveErr) {
      return NextResponse.json(
        { error: "Failed to save Meta Ads configuration" },
        { status: 500 },
      );
    }

    await admin.from("integration_audit_logs").insert({
      account_id: ctx.accountId,
      provider: "meta_ads",
      actor_user_id: ctx.userId,
      action: input.access_token
        ? "meta_ads.credentials_updated"
        : "meta_ads.config_updated",
      details: {
        status: saved.status,
        event_sharing_enabled: saved.event_sharing_enabled,
        dataset_id: nextConfig.dataset_id || null,
        waba_id: nextConfig.waba_id || null,
      },
    });

    return NextResponse.json({
      integration: {
        status: saved.status,
        event_sharing_enabled: saved.event_sharing_enabled,
        has_access_token: Boolean(encryptedToken),
        config: normalizeMetaAdsConfig(saved.config as Record<string, unknown>),
        last_verified_at: saved.last_verified_at,
        last_successful_event_at: saved.last_successful_event_at,
        last_error: saved.last_error,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE() {
  try {
    const ctx = await requireRole("admin");
    const admin = supabaseAdmin();
    const nowIso = new Date().toISOString();

    await admin
      .from("organization_integrations")
      .update({
        status: "not_connected",
        event_sharing_enabled: false,
        encrypted_access_token: null,
        last_error: null,
        updated_at: nowIso,
      })
      .eq("account_id", ctx.accountId)
      .eq("provider", "meta_ads");

    await admin.from("integration_audit_logs").insert({
      account_id: ctx.accountId,
      provider: "meta_ads",
      actor_user_id: ctx.userId,
      action: "meta_ads.disconnected",
      details: {},
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
