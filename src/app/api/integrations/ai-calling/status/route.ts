import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  cancelPendingAiVoiceCalls,
  DEFAULT_VOICE_CALLING_CONFIG,
  type VoiceCallingConfig,
} from "@/lib/integrations/ai-voice/service";

const patchSchema = z.object({
  enabled: z.boolean().optional(),
  delay_minutes: z.number().int().min(0).max(1440).optional(),
});

export async function GET() {
  try {
    const ctx = await requireRole("viewer");
    const admin = supabaseAdmin();
    const { data: row } = await admin
      .from("organization_integrations")
      .select("status, event_sharing_enabled, config, last_error")
      .eq("account_id", ctx.accountId)
      .eq("provider", "ai_voice_calling")
      .maybeSingle();

    const cfg: VoiceCallingConfig = {
      ...DEFAULT_VOICE_CALLING_CONFIG,
      ...((row?.config ?? {}) as Partial<VoiceCallingConfig>),
      rules: {
        ...DEFAULT_VOICE_CALLING_CONFIG.rules,
        ...(((row?.config ?? {}) as Partial<VoiceCallingConfig>).rules ?? {}),
      },
    };

    const configured = Boolean(
      row && row.status === "connected" && cfg.call_api_url?.trim(),
    );
    const enabled = Boolean(
      configured && row?.event_sharing_enabled && cfg.rules.auto_calling_enabled,
    );
    const canManage = ctx.role === "owner" || ctx.role === "admin";

    return NextResponse.json({
      configured,
      enabled,
      status: row?.status ?? "not_connected",
      delay_minutes: cfg.rules.delay_minutes ?? 5,
      provider_name: cfg.provider_name || "AI Voice Calling",
      last_error: row?.last_error ?? null,
      can_manage: canManage,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const body = await request.json().catch(() => null);
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
        { status: 400 },
      );
    }

    const admin = supabaseAdmin();
    const { data: row } = await admin
      .from("organization_integrations")
      .select("id, status, event_sharing_enabled, config")
      .eq("account_id", ctx.accountId)
      .eq("provider", "ai_voice_calling")
      .maybeSingle();

    const cfg: VoiceCallingConfig = {
      ...DEFAULT_VOICE_CALLING_CONFIG,
      ...((row?.config ?? {}) as Partial<VoiceCallingConfig>),
      rules: {
        ...DEFAULT_VOICE_CALLING_CONFIG.rules,
        ...(((row?.config ?? {}) as Partial<VoiceCallingConfig>).rules ?? {}),
      },
    };

    const configured = Boolean(
      row && row.status === "connected" && cfg.call_api_url?.trim(),
    );

    if (parsed.data.enabled === true && !configured) {
      return NextResponse.json(
        { error: "Setup Required: configure AI Voice Calling provider first." },
        { status: 400 },
      );
    }

    const nextEnabled =
      parsed.data.enabled !== undefined
        ? parsed.data.enabled
        : Boolean(row?.event_sharing_enabled && cfg.rules.auto_calling_enabled);
    const nextDelay =
      parsed.data.delay_minutes !== undefined
        ? parsed.data.delay_minutes
        : cfg.rules.delay_minutes;

    const nextConfig: VoiceCallingConfig = {
      ...cfg,
      rules: {
        ...cfg.rules,
        auto_calling_enabled: nextEnabled,
        delay_minutes: nextDelay,
      },
    };

    const { error: updErr } = await admin
      .from("organization_integrations")
      .update({
        event_sharing_enabled: nextEnabled,
        config: nextConfig,
        updated_at: new Date().toISOString(),
      })
      .eq("account_id", ctx.accountId)
      .eq("provider", "ai_voice_calling");

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 });
    }

    let cancelledCalls = 0;
    if (parsed.data.enabled === false) {
      const cancelRes = await cancelPendingAiVoiceCalls(
        admin,
        ctx.accountId,
        "ai_calling_disabled",
      );
      cancelledCalls = cancelRes.cancelled;
    }

    return NextResponse.json({
      ok: true,
      configured,
      enabled: nextEnabled,
      delay_minutes: nextDelay,
      cancelled_calls: cancelledCalls,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
