import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  enforcePlatformRateLimit,
  PlatformAdminError,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";
import { invalidateEntitlementCache } from "@/lib/platform/entitlements";
import { CRM_MODULES, isCrmModuleId } from "@/lib/platform/modules";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({ minRole: "admin" });
    await enforcePlatformRateLimit(`sa:features:get:${ctx.userId}`, 60, 60);

    const { searchParams } = new URL(request.url);
    const accountId = searchParams.get("accountId")?.trim() || null;

    const admin = supabaseAdmin();
    const { data: accounts, error: accErr } = await admin
      .from("accounts")
      .select("id, name, business_category, plan_label, created_at")
      .order("name", { ascending: true });

    if (accErr) throw accErr;

    const selectedAccountId =
      accountId && UUID_RE.test(accountId)
        ? accountId
        : (accounts?.[0]?.id as string | undefined) ?? null;

    let lockedModules: string[] = [];
    let updatedAt: string | null = null;
    let updatedByEmail: string | null = null;
    let history: Array<{
      id: string;
      action: string;
      actorEmail: string | null;
      previousState: unknown;
      newState: unknown;
      createdAt: string;
    }> = [];

    if (selectedAccountId) {
      const [entRes, logsRes] = await Promise.all([
        admin
          .from("organization_entitlements")
          .select("locked_modules, updated_by, updated_at")
          .eq("account_id", selectedAccountId)
          .maybeSingle(),
        admin
          .from("platform_audit_logs")
          .select("id, admin_user_id, action, previous_state, new_state, created_at")
          .eq("target_account_id", selectedAccountId)
          .ilike("action", "entitlement.%")
          .order("created_at", { ascending: false })
          .limit(20),
      ]);

      if (entRes.data) {
        lockedModules = Array.isArray(entRes.data.locked_modules)
          ? (entRes.data.locked_modules as string[])
          : [];
        updatedAt = (entRes.data.updated_at as string | null) ?? null;
      }

      const logRows = logsRes.data ?? [];
      const userIds = Array.from(
        new Set(
          [
            entRes.data?.updated_by as string | null,
            ...logRows.map((l) => l.admin_user_id as string | null),
          ].filter(Boolean),
        ),
      ) as string[];

      const emailByUser = new Map<string, string>();
      if (userIds.length > 0) {
        const { data: profs } = await admin
          .from("profiles")
          .select("user_id, email")
          .in("user_id", userIds);
        for (const p of profs ?? []) {
          if (p.email) emailByUser.set(p.user_id as string, p.email as string);
        }
      }

      if (entRes.data?.updated_by) {
        updatedByEmail =
          emailByUser.get(entRes.data.updated_by as string) ??
          (entRes.data.updated_by as string);
      }

      history = logRows.map((l) => ({
        id: l.id as string,
        action: l.action as string,
        actorEmail: l.admin_user_id
          ? emailByUser.get(l.admin_user_id as string) ?? null
          : null,
        previousState: l.previous_state,
        newState: l.new_state,
        createdAt: l.created_at as string,
      }));
    }

    return NextResponse.json({
      organizations: accounts ?? [],
      selectedAccountId,
      lockedModules,
      updatedAt,
      updatedByEmail,
      history,
      modules: CRM_MODULES,
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({
      minRole: "admin",
      requireRecentAuth: true,
      request,
    });
    await enforcePlatformRateLimit(`sa:features:put:${ctx.userId}`, 30, 60);

    const body = (await request.json().catch(() => null)) as {
      accountId?: unknown;
      lockedModules?: unknown;
      action?: unknown;
    } | null;

    const accountId =
      typeof body?.accountId === "string" ? body.accountId.trim() : "";
    if (!UUID_RE.test(accountId)) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Valid target organization accountId is required.",
      );
    }

    if (!Array.isArray(body?.lockedModules)) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "lockedModules must be an array of module IDs.",
      );
    }

    const sanitized = Array.from(
      new Set(body.lockedModules.filter(isCrmModuleId)),
    );
    if (sanitized.length !== body.lockedModules.length) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "One or more module identifiers are invalid.",
      );
    }

    const action =
      typeof body.action === "string" && body.action.startsWith("entitlement.")
        ? body.action
        : "entitlement.bulk_updated";

    const requestId = randomUUID();
    const admin = supabaseAdmin();

    const { data, error } = await admin.rpc("update_organization_entitlements", {
      p_actor_user_id: ctx.userId,
      p_account_id: accountId,
      p_locked_modules: sanitized,
      p_action: action,
      p_request_id: requestId,
    });

    if (error) throw error;

    invalidateEntitlementCache(accountId);

    return NextResponse.json({
      entitlement: data,
      requestId,
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
