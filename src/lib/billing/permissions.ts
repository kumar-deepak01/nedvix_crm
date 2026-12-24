import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getCurrentAccount, type AccountContext } from "@/lib/auth/account";
import type { AccountRole } from "@/lib/auth/roles";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { isAccountActiveForBackground } from "@/lib/platform/lifecycle";
import {
  BILLING_PERMISSION_KEYS,
  type BillingPermission,
} from "./types";

const DEFAULT_ADMIN_BILLING_PERMS: readonly BillingPermission[] = [
  "billing.view",
  "billing.create",
  "billing.edit",
  "billing.record_payment",
  "billing.export",
  "billing.manage_settings",
];

/**
 * Resolves effective Billing & Payroll permissions for a user in an account:
 * - Owner: full billing + payroll access
 * - Admin: billing access by default; payroll only when explicitly granted
 * - Agent / Viewer: no billing or payroll access unless explicitly granted
 */
export async function resolveUserBillingPermissions(
  adminDb: SupabaseClient,
  accountId: string,
  userId: string,
  role: AccountRole,
): Promise<Set<BillingPermission>> {
  if (role === "owner") {
    return new Set(BILLING_PERMISSION_KEYS);
  }

  const perms = new Set<BillingPermission>(
    role === "admin" ? DEFAULT_ADMIN_BILLING_PERMS : [],
  );

  const { data } = await adminDb
    .from("billing_permissions")
    .select("permissions")
    .eq("account_id", accountId)
    .eq("user_id", userId)
    .maybeSingle();

  if (Array.isArray(data?.permissions)) {
    for (const p of data.permissions) {
      if ((BILLING_PERMISSION_KEYS as readonly string[]).includes(p)) {
        perms.add(p as BillingPermission);
      }
    }
  }

  return perms;
}

export async function requireBillingPermission(
  permission: BillingPermission,
): Promise<{
  ctx: AccountContext;
  adminDb: SupabaseClient;
  permissions: Set<BillingPermission>;
}> {
  const ctx = await getCurrentAccount();
  const active = await isAccountActiveForBackground(ctx.accountId);
  if (!active) {
    throw new BillingPermissionError("Organization is suspended or archived.", 403);
  }

  const adminDb = supabaseAdmin();
  const permissions = await resolveUserBillingPermissions(
    adminDb,
    ctx.accountId,
    ctx.userId,
    ctx.role,
  );

  if (!permissions.has(permission)) {
    throw new BillingPermissionError(
      `Missing required permission: ${permission}`,
      403,
    );
  }

  return { ctx, adminDb, permissions };
}

export class BillingPermissionError extends Error {
  status: number;
  constructor(message: string, status = 403) {
    super(message);
    this.status = status;
  }
}

export function billingErrorResponse(err: unknown): Response {
  if (err instanceof BillingPermissionError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  const message = err instanceof Error ? err.message : "Internal server error";
  const status = message.toLowerCase().includes("unauthenticated") ? 401 : 500;
  return NextResponse.json({ error: message }, { status });
}
