import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { hashInviteToken } from "@/lib/auth/invitations";
import {
  enforcePlatformRateLimit,
  PlatformAdminError,
  platformErrorResponse,
  requirePlatformAdmin,
} from "@/lib/platform/admin-auth";
import { invalidateEntitlementCache } from "@/lib/platform/entitlements";
import { isCrmModuleId } from "@/lib/platform/modules";

import { CRM_MODULES } from "@/lib/platform/modules";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({ minRole: "admin" });
    await enforcePlatformRateLimit(`sa:orgs:list:${ctx.userId}`, 60, 60);

    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search")?.trim().toLowerCase() ?? "";
    const category = searchParams.get("category")?.trim() ?? "";
    const statusFilter = searchParams.get("statusFilter")?.trim() ?? "all";
    const sortBy = searchParams.get("sortBy")?.trim() ?? "created_at";
    const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
    const pageSize = Math.min(
      50,
      Math.max(1, Number(searchParams.get("pageSize") ?? "20") || 20),
    );

    const admin = supabaseAdmin();
    const { data: accounts, error: accErr } = await admin
      .from("accounts")
      .select(
        "id, name, owner_user_id, status, suspended_at, suspension_reason, archived_at, archive_reason, business_category, contact_email, contact_phone, business_address, website, internal_notes, plan_label, activated_at, expires_at, created_at, updated_at",
      )
      .order("created_at", { ascending: false });

    if (accErr) throw accErr;

    const [profilesRes, entitlementsRes] = await Promise.all([
      admin
        .from("profiles")
        .select("user_id, account_id, full_name, email, updated_at"),
      admin
        .from("organization_entitlements")
        .select("account_id, locked_modules"),
    ]);

    if (profilesRes.error) throw profilesRes.error;
    const profiles = profilesRes.data;

    const lockedCountByAccount = new Map<string, number>();
    for (const ent of entitlementsRes.data ?? []) {
      const locked = Array.isArray(ent.locked_modules) ? ent.locked_modules.length : 0;
      lockedCountByAccount.set(ent.account_id as string, locked);
    }

    const memberCountByAccount = new Map<string, number>();
    const profileByUserId = new Map<
      string,
      { full_name: string | null; email: string | null; updated_at: string | null }
    >();
    const latestProfileActivityByAccount = new Map<string, string>();

    for (const p of profiles ?? []) {
      const aid = p.account_id as string | null;
      const uid = p.user_id as string;
      profileByUserId.set(uid, {
        full_name: (p.full_name as string | null) ?? null,
        email: (p.email as string | null) ?? null,
        updated_at: (p.updated_at as string | null) ?? null,
      });
      if (aid) {
        memberCountByAccount.set(aid, (memberCountByAccount.get(aid) ?? 0) + 1);
        const ts = p.updated_at as string | null;
        if (ts) {
          const prev = latestProfileActivityByAccount.get(aid);
          if (!prev || ts > prev) latestProfileActivityByAccount.set(aid, ts);
        }
      }
    }

    const categories = Array.from(
      new Set(
        (accounts ?? [])
          .map((a) => (a.business_category as string | null)?.trim())
          .filter((v): v is string => Boolean(v)),
      ),
    ).sort();

    const nowMs = Date.now();
    const enriched = (accounts ?? []).map((acc) => {
      const owner = profileByUserId.get(acc.owner_user_id as string);
      const profTs = latestProfileActivityByAccount.get(acc.id as string);
      const accUpdated = acc.updated_at as string;
      const lastActivityAt =
        profTs && profTs > accUpdated ? profTs : accUpdated;

      const rawStatus = ((acc.status as string | null) ?? "active") as
        | "active"
        | "suspended"
        | "archived";
      const expiresAt = (acc.expires_at as string | null) ?? null;
      const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
      const isExpired =
        rawStatus === "active" && Number.isFinite(expMs) && expMs <= nowMs;
      const daysRemaining = Number.isFinite(expMs)
        ? Math.ceil((expMs - nowMs) / (24 * 60 * 60 * 1000))
        : null;
      const lockedCount = lockedCountByAccount.get(acc.id as string) ?? 0;

      return {
        id: acc.id as string,
        name: acc.name as string,
        ownerUserId: acc.owner_user_id as string,
        ownerName: owner?.full_name ?? null,
        ownerEmail: owner?.email ?? null,
        memberCount: memberCountByAccount.get(acc.id as string) ?? 0,
        status: rawStatus,
        isExpired,
        daysRemaining,
        enabledModuleCount: Math.max(0, CRM_MODULES.length - lockedCount),
        totalModuleCount: CRM_MODULES.length,
        suspendedAt: (acc.suspended_at as string | null) ?? null,
        suspensionReason: (acc.suspension_reason as string | null) ?? null,
        archivedAt: (acc.archived_at as string | null) ?? null,
        archiveReason: (acc.archive_reason as string | null) ?? null,
        businessCategory: (acc.business_category as string | null) ?? null,
        contactEmail: (acc.contact_email as string | null) ?? null,
        contactPhone: (acc.contact_phone as string | null) ?? null,
        businessAddress: (acc.business_address as string | null) ?? null,
        website: (acc.website as string | null) ?? null,
        internalNotes: (acc.internal_notes as string | null) ?? null,
        planLabel: (acc.plan_label as string | null) ?? null,
        activatedAt: (acc.activated_at as string | null) ?? null,
        expiresAt,
        createdAt: acc.created_at as string,
        lastActivityAt,
      };
    });

    const filtered = enriched.filter((org) => {
      if (statusFilter === "active" && (org.status !== "active" || org.isExpired)) {
        return false;
      }
      if (statusFilter === "suspended" && org.status !== "suspended") {
        return false;
      }
      if (statusFilter === "archived" && org.status !== "archived") {
        return false;
      }
      if (statusFilter === "expired" && !org.isExpired) {
        return false;
      }
      if (
        statusFilter === "expiring_soon" &&
        (org.status !== "active" ||
          org.daysRemaining === null ||
          org.daysRemaining <= 0 ||
          org.daysRemaining > 30)
      ) {
        return false;
      }
      if (category && org.businessCategory !== category) return false;
      if (!search) return true;
      return (
        org.name.toLowerCase().includes(search) ||
        (org.ownerName ?? "").toLowerCase().includes(search) ||
        (org.ownerEmail ?? "").toLowerCase().includes(search) ||
        (org.businessCategory ?? "").toLowerCase().includes(search) ||
        (org.contactEmail ?? "").toLowerCase().includes(search)
      );
    });

    filtered.sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "expires_at") {
        if (!a.expiresAt && !b.expiresAt) return 0;
        if (!a.expiresAt) return 1;
        if (!b.expiresAt) return -1;
        return a.expiresAt.localeCompare(b.expiresAt);
      }
      if (sortBy === "last_activity") {
        return b.lastActivityAt.localeCompare(a.lastActivityAt);
      }
      return b.createdAt.localeCompare(a.createdAt);
    });

    const total = filtered.length;
    const start = (page - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);

    return NextResponse.json({
      organizations: items,
      total,
      page,
      pageSize,
      categories,
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requirePlatformAdmin({
      minRole: "admin",
      requireRecentAuth: true,
      request,
    });
    await enforcePlatformRateLimit(`sa:orgs:create:${ctx.userId}`, 15, 60);

    const body = (await request.json().catch(() => null)) as {
      name?: unknown;
      businessCategory?: unknown;
      contactEmail?: unknown;
      contactPhone?: unknown;
      businessAddress?: unknown;
      website?: unknown;
      internalNotes?: unknown;
      ownerFullName?: unknown;
      ownerEmail?: unknown;
      ownerPhone?: unknown;
      planLabel?: unknown;
      activatedAt?: unknown;
      expiresAt?: unknown;
      idempotencyKey?: unknown;
      lockedModules?: unknown;
    } | null;

    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const businessCategory =
      typeof body?.businessCategory === "string" ? body.businessCategory.trim() : "";
    const contactEmail =
      typeof body?.contactEmail === "string" ? body.contactEmail.trim() : "";
    const contactPhone =
      typeof body?.contactPhone === "string" ? body.contactPhone.trim() : "";
    const ownerFullName =
      typeof body?.ownerFullName === "string" ? body.ownerFullName.trim() : "";
    const ownerEmail =
      typeof body?.ownerEmail === "string" ? body.ownerEmail.trim().toLowerCase() : "";

    if (!name || !businessCategory || !contactEmail || !contactPhone) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Organization name, business category, contact email, and phone number are required.",
      );
    }

    if (!ownerFullName || !ownerEmail || !ownerEmail.includes("@")) {
      throw new PlatformAdminError(
        400,
        "INVALID_INPUT",
        "Owner full name and valid email address are required.",
      );
    }

    const idempotencyKey =
      typeof body?.idempotencyKey === "string" && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : null;

    const admin = supabaseAdmin();

    // Check idempotency first before creating an auth user
    if (idempotencyKey) {
      const { data: existingAct } = await admin
        .from("account_owner_activations")
        .select("account_id, id")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();

      if (existingAct) {
        return NextResponse.json({
          accountId: existingAct.account_id,
          activationId: existingAct.id,
          idempotentReplay: true,
        });
      }
    }

    // Enforce single-account-per-user: reject if ownerEmail already belongs to an org
    const { data: existingProfile } = await admin
      .from("profiles")
      .select("user_id, account_id")
      .ilike("email", ownerEmail)
      .maybeSingle();

    if (existingProfile?.account_id) {
      throw new PlatformAdminError(
        409,
        "USER_ALREADY_IN_ORGANIZATION",
        "This email already belongs to an existing organization. Under NEDVIXCRM's single-account architecture, use a different owner email.",
      );
    }

    let ownerUserId: string;
    let createdNewAuthUser = false;

    if (existingProfile?.user_id) {
      ownerUserId = existingProfile.user_id as string;
    } else {
      const { data: createdAuth, error: authErr } =
        await admin.auth.admin.createUser({
          email: ownerEmail,
          email_confirm: true,
          user_metadata: { full_name: ownerFullName },
        });

      if (authErr || !createdAuth?.user) {
        const msg = authErr?.message?.toLowerCase() ?? "";
        if (msg.includes("already") || msg.includes("registered")) {
          throw new PlatformAdminError(
            409,
            "USER_ALREADY_EXISTS",
            "An authentication user with this email already exists. Verify whether they already belong to an organization.",
          );
        }
        throw new PlatformAdminError(
          400,
          "AUTH_PROVISION_FAILED",
          authErr?.message || "Failed to provision owner authentication account.",
        );
      }

      ownerUserId = createdAuth.user.id;
      createdNewAuthUser = true;
    }

    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = hashInviteToken(rawToken);
    const tokenExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const requestId = randomUUID();

    const activatedAt =
      typeof body?.activatedAt === "string" && body.activatedAt.trim()
        ? new Date(body.activatedAt).toISOString()
        : new Date().toISOString();
    const expiresAt =
      typeof body?.expiresAt === "string" && body.expiresAt.trim()
        ? new Date(body.expiresAt).toISOString()
        : null;

    const { data: rpcData, error: rpcErr } = await admin.rpc(
      "provision_organization_account",
      {
        p_actor_user_id: ctx.userId,
        p_owner_user_id: ownerUserId,
        p_org_name: name,
        p_business_category: businessCategory,
        p_contact_email: contactEmail,
        p_contact_phone: contactPhone,
        p_business_address:
          typeof body?.businessAddress === "string" ? body.businessAddress : null,
        p_website: typeof body?.website === "string" ? body.website : null,
        p_internal_notes:
          typeof body?.internalNotes === "string" ? body.internalNotes : null,
        p_owner_full_name: ownerFullName,
        p_owner_email: ownerEmail,
        p_owner_phone:
          typeof body?.ownerPhone === "string" ? body.ownerPhone : null,
        p_plan_label: typeof body?.planLabel === "string" ? body.planLabel : null,
        p_activated_at: activatedAt,
        p_expires_at: expiresAt,
        p_token_hash: tokenHash,
        p_token_expires_at: tokenExpiresAt,
        p_idempotency_key: idempotencyKey,
        p_request_id: requestId,
      },
    );

    if (rpcErr) {
      if (createdNewAuthUser) {
        await admin.auth.admin.deleteUser(ownerUserId).catch(() => {});
      }
      if (rpcErr.code === "23505") {
        throw new PlatformAdminError(
          409,
          "USER_ALREADY_IN_ORGANIZATION",
          rpcErr.message,
        );
      }
      throw rpcErr;
    }

    const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    const accountId = (row as { account_id?: string } | null)?.account_id;

    const initialLocked = Array.isArray(body?.lockedModules)
      ? Array.from(new Set(body.lockedModules.filter(isCrmModuleId)))
      : [];
    if (accountId && initialLocked.length > 0) {
      await admin.rpc("update_organization_entitlements", {
        p_actor_user_id: ctx.userId,
        p_account_id: accountId,
        p_locked_modules: initialLocked,
        p_action: "entitlement.initial_configured",
        p_request_id: requestId,
      });
      invalidateEntitlementCache(accountId);
    }

    const origin =
      request.headers.get("origin") ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      "https://nedvixcrm.nedvixventures.online";
    const activationUrl = `${origin.replace(/\/+$/, "")}/activate-owner/${rawToken}`;

    return NextResponse.json(
      {
        accountId,
        activationUrl,
        expiresAt: tokenExpiresAt,
        requestId,
      },
      { status: 201 },
    );
  } catch (err) {
    return platformErrorResponse(err);
  }
}
