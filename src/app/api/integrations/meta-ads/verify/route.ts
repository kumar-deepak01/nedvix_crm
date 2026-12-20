import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { decrypt, encrypt } from "@/lib/whatsapp/encryption";
import { verifyMetaDatasetConnection } from "@/lib/integrations/meta-ads/capi";
import { normalizeMetaAdsConfig } from "@/lib/integrations/meta-ads/types";

const verifySchema = z.object({
  access_token: z.string().min(10).max(2048).optional(),
  waba_id: z.string().max(64).optional(),
  dataset_id: z.string().max(64).optional(),
  meta_business_id: z.string().max(64).optional(),
});

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => ({}));
    const parsed = verifySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
        { status: 400 },
      );
    }

    const admin = supabaseAdmin();
    const { data: existing } = await admin
      .from("organization_integrations")
      .select("id, encrypted_access_token, config")
      .eq("account_id", ctx.accountId)
      .eq("provider", "meta_ads")
      .maybeSingle();

    const config = normalizeMetaAdsConfig(
      existing?.config as Record<string, unknown> | undefined,
    );
    const wabaId = parsed.data.waba_id?.trim() || config.waba_id;
    const datasetId = parsed.data.dataset_id?.trim() || config.dataset_id;
    const metaBusinessId =
      parsed.data.meta_business_id?.trim() || config.meta_business_id;

    let tokenToUse = parsed.data.access_token?.trim() ?? "";
    if (!tokenToUse && existing?.encrypted_access_token) {
      try {
        tokenToUse = decrypt(existing.encrypted_access_token);
      } catch {
        return NextResponse.json(
          { error: "Stored credentials could not be decrypted. Please re-enter your Meta access token." },
          { status: 400 },
        );
      }
    }

    if (!tokenToUse) {
      return NextResponse.json(
        { error: "Enter a Meta access token before testing the connection." },
        { status: 400 },
      );
    }

    const result = await verifyMetaDatasetConnection({
      accessToken: tokenToUse,
      wabaId,
      datasetId,
      metaBusinessId: metaBusinessId || undefined,
    });

    const nowIso = new Date().toISOString();
    const nextConfig = {
      ...config,
      waba_id: wabaId,
      dataset_id: datasetId,
      meta_business_id: metaBusinessId,
    };

    const nextEncryptedToken = parsed.data.access_token
      ? encrypt(tokenToUse)
      : existing?.encrypted_access_token ?? null;

    await admin.from("organization_integrations").upsert(
      {
        account_id: ctx.accountId,
        provider: "meta_ads",
        status: result.ok ? "connected" : "action_required",
        encrypted_access_token: nextEncryptedToken,
        config: nextConfig,
        last_verified_at: result.ok ? nowIso : null,
        last_error: result.ok ? null : result.error ?? "Verification failed",
        connected_by: ctx.userId,
        updated_at: nowIso,
      },
      { onConflict: "account_id,provider" },
    );

    await admin.from("integration_audit_logs").insert({
      account_id: ctx.accountId,
      provider: "meta_ads",
      actor_user_id: ctx.userId,
      action: result.ok ? "meta_ads.verified" : "meta_ads.verification_failed",
      details: {
        dataset_id: datasetId,
        waba_id: wabaId,
        ok: result.ok,
      },
    });

    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: 422 },
      );
    }

    return NextResponse.json({
      ok: true,
      datasetName: result.datasetName,
      wabaName: result.wabaName,
      lastVerifiedAt: nowIso,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
