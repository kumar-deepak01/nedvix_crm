import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { hashInviteToken } from "@/lib/auth/invitations";
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const ip = getClientIp(request);
  const limit = checkRateLimit(`activate-peek:${ip}`, RATE_LIMITS.invitationPeek);
  if (!limit.success) return rateLimitResponse(limit);

  const { token } = await params;
  if (!token) {
    return NextResponse.json({ error: "Invalid activation link." }, { status: 400 });
  }

  const admin = supabaseAdmin();
  const { data, error } = await admin
    .from("account_owner_activations")
    .select("id, account_id, owner_full_name, expires_at, activated_at, accounts(name)")
    .eq("token_hash", hashInviteToken(token))
    .maybeSingle();

  if (error || !data) {
    return NextResponse.json(
      { error: "Activation link not found or invalid." },
      { status: 404 },
    );
  }

  if (data.activated_at) {
    return NextResponse.json(
      { error: "This organization owner account has already been activated." },
      { status: 409 },
    );
  }

  if (new Date(data.expires_at as string).getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "This activation link has expired." },
      { status: 410 },
    );
  }

  const accountRel = data.accounts as { name?: string } | Array<{ name?: string }> | null;
  const organizationName = Array.isArray(accountRel)
    ? accountRel[0]?.name ?? "NEDVIXCRM Organization"
    : accountRel?.name ?? "NEDVIXCRM Organization";

  return NextResponse.json({
    organizationName,
    ownerFullName: data.owner_full_name,
    expiresAt: data.expires_at,
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const ip = getClientIp(request);
  const limit = checkRateLimit(
    `activate-submit:${ip}`,
    RATE_LIMITS.invitationRedeem,
  );
  if (!limit.success) return rateLimitResponse(limit);

  const { token } = await params;
  if (!token) {
    return NextResponse.json({ error: "Invalid activation link." }, { status: 400 });
  }

  const body = (await request.json().catch(() => null)) as {
    email?: unknown;
    password?: unknown;
  } | null;

  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!email || !email.includes("@")) {
    return NextResponse.json(
      { error: "Please enter your organization owner email address." },
      { status: 400 },
    );
  }

  if (password.length < 6) {
    return NextResponse.json(
      { error: "Password must be at least 6 characters." },
      { status: 400 },
    );
  }

  const admin = supabaseAdmin();
  const tokenHash = hashInviteToken(token);

  const { data: activation, error: fetchErr } = await admin
    .from("account_owner_activations")
    .select("id, account_id, owner_user_id, owner_email, expires_at, activated_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (fetchErr || !activation) {
    return NextResponse.json(
      { error: "Activation link not found or invalid." },
      { status: 404 },
    );
  }

  if (activation.activated_at) {
    return NextResponse.json(
      { error: "This activation link has already been used." },
      { status: 409 },
    );
  }

  if (new Date(activation.expires_at as string).getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "This activation link has expired." },
      { status: 410 },
    );
  }

  if ((activation.owner_email as string).toLowerCase() !== email) {
    return NextResponse.json(
      { error: "The email address does not match this activation invitation." },
      { status: 403 },
    );
  }

  // Atomic single-use claim before setting password
  const nowIso = new Date().toISOString();
  const { data: claimed, error: claimErr } = await admin
    .from("account_owner_activations")
    .update({ activated_at: nowIso })
    .eq("id", activation.id as string)
    .is("activated_at", null)
    .select("id")
    .maybeSingle();

  if (claimErr || !claimed) {
    return NextResponse.json(
      { error: "This activation link has already been used." },
      { status: 409 },
    );
  }

  const { error: pwErr } = await admin.auth.admin.updateUserById(
    activation.owner_user_id as string,
    {
      password,
      email_confirm: true,
    },
  );

  if (pwErr) {
    // Roll back claim if password update failed so owner isn't locked out
    await admin
      .from("account_owner_activations")
      .update({ activated_at: null })
      .eq("id", activation.id as string);
    return NextResponse.json(
      { error: pwErr.message || "Could not set account password." },
      { status: 400 },
    );
  }

  await admin
    .from("accounts")
    .update({ activated_at: nowIso })
    .eq("id", activation.account_id as string);

  await admin.from("platform_audit_logs").insert({
    target_account_id: activation.account_id as string,
    target_user_id: activation.owner_user_id as string,
    action: "organization.owner_activated",
    previous_state: { activated_at: null },
    new_state: { activated_at: nowIso },
    request_id: randomUUID(),
  });

  return NextResponse.json({ ok: true });
}
