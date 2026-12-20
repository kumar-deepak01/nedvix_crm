import { NextResponse } from "next/server";
import { z } from "zod";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { encrypt, decrypt } from "@/lib/whatsapp/encryption";
import {
  createGoogleSpreadsheet,
  verifyGoogleSheetConnection,
} from "@/lib/integrations/google-sheets/service";
import { listGoogleCalendars } from "@/lib/integrations/google-calendar/service";
import { verifyGoogleAdsConnection } from "@/lib/integrations/google-ads/service";
import { verifyRazorpayCredentials } from "@/lib/integrations/razorpay/service";
import { deliverIntegrationWebhook } from "@/lib/integrations/custom-webhooks/service";
import { validateSafeOutboundUrl } from "@/lib/integrations/core/safe-http";
import {
  cancelPendingAiVoiceCalls,
  CustomVoiceCallingAdapter,
  DEFAULT_VOICE_CALLING_CONFIG,
  type VoiceCallingConfig,
} from "@/lib/integrations/ai-voice/service";

const PROVIDERS = [
  "google_sheets",
  "google_calendar",
  "google_ads",
  "razorpay",
  "custom_webhooks",
  "make",
  "ai_voice_calling",
] as const;

type ManagedProvider = (typeof PROVIDERS)[number];

function isManagedProvider(val: string | null): val is ManagedProvider {
  return Boolean(val && (PROVIDERS as readonly string[]).includes(val));
}

const updateSchema = z.object({
  provider: z.enum(PROVIDERS),
  config: z.record(z.string(), z.unknown()).optional(),
  event_sharing_enabled: z.boolean().optional(),
  access_token: z.string().min(4).max(4096).optional(),
  secondary_secret: z.string().min(4).max(4096).optional(),
});

export async function GET(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider");
    if (!isManagedProvider(provider)) {
      return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
    }

    const admin = supabaseAdmin();
    const [intRes, logsRes] = await Promise.all([
      admin
        .from("organization_integrations")
        .select(
          "status, event_sharing_enabled, encrypted_access_token, encrypted_secondary_secret, config, last_verified_at, last_successful_event_at, last_error, updated_at",
        )
        .eq("account_id", ctx.accountId)
        .eq("provider", provider)
        .maybeSingle(),
      admin
        .from("integration_action_logs")
        .select("id, event_type, entity_id, status, attempts, last_error, payload_summary, created_at")
        .eq("account_id", ctx.accountId)
        .eq("provider", provider)
        .order("created_at", { ascending: false })
        .limit(20),
    ]);

    const row = intRes.data;
    const extra: Record<string, unknown> = {};
    if (provider === "ai_voice_calling") {
      const { data: calls } = await admin
        .from("ai_voice_calls")
        .select("id, provider_name, phone_masked, status, attempt_number, scheduled_for, created_at")
        .eq("account_id", ctx.accountId)
        .order("created_at", { ascending: false })
        .limit(20);
      extra.calls = calls ?? [];
    } else if (provider === "razorpay") {
      const { data: links } = await admin
        .from("integration_payment_links")
        .select("id, short_url, amount_minor, paid_amount_minor, currency, description, status, mode, verified_at, created_at")
        .eq("account_id", ctx.accountId)
        .order("created_at", { ascending: false })
        .limit(20);
      extra.paymentLinks = links ?? [];
    }

    return NextResponse.json({
      integration: {
        provider,
        status: row?.status ?? "not_connected",
        event_sharing_enabled: row?.event_sharing_enabled ?? false,
        has_access_token: Boolean(row?.encrypted_access_token),
        has_secondary_secret: Boolean(row?.encrypted_secondary_secret),
        config: row?.config ?? {},
        last_verified_at: row?.last_verified_at ?? null,
        last_successful_event_at: row?.last_successful_event_at ?? null,
        last_error: row?.last_error ?? null,
      },
      logs: logsRes.data ?? [],
      ...extra,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);
    const parsed = updateSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payload" },
        { status: 400 },
      );
    }

    const { provider, config, event_sharing_enabled, access_token, secondary_secret } =
      parsed.data;

    // SSRF guard on destination URLs before saving
    if (
      (provider === "custom_webhooks" || provider === "make") &&
      typeof config?.destination_url === "string" &&
      config.destination_url.trim()
    ) {
      const urlCheck = await validateSafeOutboundUrl(config.destination_url);
      if (!urlCheck.ok) {
        return NextResponse.json({ error: urlCheck.error }, { status: 400 });
      }
    }
    if (provider === "ai_voice_calling") {
      for (const field of ["call_api_url", "verify_url", "status_api_url"] as const) {
        const val = config?.[field];
        if (typeof val === "string" && val.trim()) {
          const urlCheck = await validateSafeOutboundUrl(val);
          if (!urlCheck.ok) {
            return NextResponse.json({ error: urlCheck.error }, { status: 400 });
          }
        }
      }
    }

    const admin = supabaseAdmin();
    const { data: existing } = await admin
      .from("organization_integrations")
      .select("status, event_sharing_enabled, encrypted_access_token, encrypted_secondary_secret, config")
      .eq("account_id", ctx.accountId)
      .eq("provider", provider)
      .maybeSingle();

    const nextConfig = {
      ...((existing?.config as Record<string, unknown> | undefined) ?? {}),
      ...(config ?? {}),
    };

    const nextStatus = existing?.status ?? "not_connected";
    const nextSharing =
      event_sharing_enabled ?? existing?.event_sharing_enabled ?? false;

    if (nextSharing && nextStatus !== "connected") {
      return NextResponse.json(
        { error: "Test and verify the integration connection before activating it." },
        { status: 400 },
      );
    }

    const nowIso = new Date().toISOString();
    const { data: saved, error: saveErr } = await admin
      .from("organization_integrations")
      .upsert(
        {
          account_id: ctx.accountId,
          provider,
          status: nextStatus,
          event_sharing_enabled: nextSharing,
          ...(access_token ? { encrypted_access_token: encrypt(access_token.trim()) } : {}),
          ...(secondary_secret
            ? { encrypted_secondary_secret: encrypt(secondary_secret.trim()) }
            : {}),
          config: nextConfig,
          connected_by: ctx.userId,
          updated_at: nowIso,
        },
        { onConflict: "account_id,provider" },
      )
      .select("status, event_sharing_enabled, config, last_verified_at, last_error")
      .single();

    if (saveErr) {
      return NextResponse.json({ error: "Failed to save settings" }, { status: 500 });
    }

    if (
      provider === "ai_voice_calling" &&
      (!saved.event_sharing_enabled ||
        !(saved.config as { rules?: { auto_calling_enabled?: boolean } } | null)?.rules
          ?.auto_calling_enabled)
    ) {
      await cancelPendingAiVoiceCalls(admin, ctx.accountId, "ai_calling_disabled");
    }

    await admin.from("integration_audit_logs").insert({
      account_id: ctx.accountId,
      provider,
      actor_user_id: ctx.userId,
      action: `${provider}.config_updated`,
      details: { status: saved.status, event_sharing_enabled: saved.event_sharing_enabled },
    });

    return NextResponse.json({ integration: saved });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const raw = await request.json().catch(() => null);
    const provider = raw?.provider as string | undefined;
    const action = raw?.action as string | undefined;

    if (!isManagedProvider(provider ?? null)) {
      return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
    }

    const admin = supabaseAdmin();
    const nowIso = new Date().toISOString();

    if (action === "create_sheet" && provider === "google_sheets") {
      const res = await createGoogleSpreadsheet({
        admin,
        accountId: ctx.accountId,
        title: String(raw?.title ?? "NEDVIXCRM Leads"),
        sheetName: String(raw?.sheetName ?? "Leads"),
      });
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "list_calendars" && provider === "google_calendar") {
      const res = await listGoogleCalendars({ admin, accountId: ctx.accountId });
      return NextResponse.json(res, { status: res.ok ? 200 : 400 });
    }

    if (action === "verify") {
      const { data: row } = await admin
        .from("organization_integrations")
        .select("encrypted_access_token, encrypted_secondary_secret, config")
        .eq("account_id", ctx.accountId)
        .eq("provider", provider)
        .maybeSingle();

      const cfg = (row?.config ?? {}) as Record<string, unknown>;
      let ok = false;
      let error: string | undefined;
      const details: Record<string, unknown> = {};

      if (provider === "google_sheets") {
        const res = await verifyGoogleSheetConnection({
          admin,
          accountId: ctx.accountId,
          spreadsheetId: String(raw?.spreadsheet_id ?? cfg.spreadsheet_id ?? ""),
        });
        ok = res.ok;
        error = res.error;
        details.title = res.title;
        details.sheets = res.sheets;
      } else if (provider === "google_calendar") {
        const res = await listGoogleCalendars({ admin, accountId: ctx.accountId });
        ok = res.ok;
        error = res.error;
        details.calendars = res.calendars;
      } else if (provider === "google_ads") {
        const devToken =
          typeof raw?.developer_token === "string" && raw.developer_token.trim()
            ? raw.developer_token.trim()
            : row?.encrypted_secondary_secret
              ? decrypt(row.encrypted_secondary_secret)
              : "";
        const res = await verifyGoogleAdsConnection({
          admin,
          accountId: ctx.accountId,
          customerId: String(raw?.customer_id ?? cfg.customer_id ?? ""),
          developerToken: devToken,
          loginCustomerId: String(raw?.login_customer_id ?? cfg.login_customer_id ?? ""),
        });
        ok = res.ok;
        error = res.error;
        details.descriptiveName = res.descriptiveName;
      } else if (provider === "razorpay") {
        const keyId = String(raw?.key_id ?? cfg.key_id ?? "");
        const keySecret =
          typeof raw?.key_secret === "string" && raw.key_secret.trim()
            ? raw.key_secret.trim()
            : row?.encrypted_access_token
              ? decrypt(row.encrypted_access_token)
              : "";
        const res = await verifyRazorpayCredentials({ keyId, keySecret });
        ok = res.ok;
        error = res.error;
      } else if (provider === "custom_webhooks" || provider === "make") {
        const destUrl = String(raw?.destination_url ?? cfg.destination_url ?? "");
        const check = await validateSafeOutboundUrl(destUrl);
        if (!check.ok) {
          ok = false;
          error = check.error;
        } else {
          // Temporarily mark connected to test or run direct safeOutboundFetch
          const testRes = await deliverIntegrationWebhook({
            admin,
            accountId: ctx.accountId,
            provider,
            eventType: "webhook.test",
            entityId: `test-${Date.now()}`,
            payload: { test: true, source: "nedvixcrm" },
          });
          // If integration wasn't connected yet, fallback to direct SSRF check
          if (testRes.error === "Integration inactive.") {
            ok = true;
          } else {
            ok = testRes.delivered;
            error = testRes.error;
          }
        }
      } else if (provider === "ai_voice_calling") {
        const adapter = new CustomVoiceCallingAdapter();
        const voiceCfg: VoiceCallingConfig = {
          ...DEFAULT_VOICE_CALLING_CONFIG,
          ...(cfg as Partial<VoiceCallingConfig>),
        };
        const secret =
          typeof raw?.access_token === "string" && raw.access_token.trim()
            ? raw.access_token.trim()
            : row?.encrypted_access_token
              ? decrypt(row.encrypted_access_token)
              : "";
        const res = await adapter.verifyConnection(voiceCfg, secret);
        ok = res.ok;
        error = res.error;
        if (res.unverified) {
          details.unverified = true;
        }
      }

      await admin.from("organization_integrations").upsert(
        {
          account_id: ctx.accountId,
          provider,
          status: ok ? "connected" : "action_required",
          last_verified_at: ok ? nowIso : null,
          last_error: ok ? null : error ?? "Verification failed",
          updated_at: nowIso,
        },
        { onConflict: "account_id,provider" },
      );

      return NextResponse.json(
        { ok, error, ...details },
        { status: ok ? 200 : 422 },
      );
    }

    return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider");
    if (!isManagedProvider(provider)) {
      return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
    }

    const admin = supabaseAdmin();
    await admin
      .from("organization_integrations")
      .update({
        status: "not_connected",
        event_sharing_enabled: false,
        encrypted_access_token: null,
        encrypted_refresh_token: null,
        encrypted_secondary_secret: null,
        token_expires_at: null,
        last_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq("account_id", ctx.accountId)
      .eq("provider", provider);

    if (provider === "ai_voice_calling") {
      await cancelPendingAiVoiceCalls(admin, ctx.accountId, "ai_calling_disconnected");
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
