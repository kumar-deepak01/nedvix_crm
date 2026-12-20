import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { INTEGRATION_REGISTRY } from "@/lib/integrations/registry";

export async function GET() {
  try {
    const ctx = await requireRole("admin");
    const admin = supabaseAdmin();

    const { data, error } = await admin
      .from("organization_integrations")
      .select(
        "provider, status, event_sharing_enabled, last_verified_at, last_successful_event_at, last_error",
      )
      .eq("account_id", ctx.accountId);

    if (error && error.code !== "42P01" && error.code !== "PGRST205") {
      return NextResponse.json(
        { error: "Failed to load integrations" },
        { status: 500 },
      );
    }

    const byProvider = new Map(
      (data ?? []).map((row) => [row.provider, row]),
    );

    const integrations = INTEGRATION_REGISTRY.map((entry) => {
      const saved = byProvider.get(entry.id);
      return {
        ...entry,
        status: saved?.status ?? "not_connected",
        eventSharingEnabled: saved?.event_sharing_enabled ?? false,
        lastVerifiedAt: saved?.last_verified_at ?? null,
        lastSuccessfulEventAt: saved?.last_successful_event_at ?? null,
        lastError: saved?.last_error ?? null,
      };
    });

    return NextResponse.json({ integrations });
  } catch (err) {
    return toErrorResponse(err);
  }
}
