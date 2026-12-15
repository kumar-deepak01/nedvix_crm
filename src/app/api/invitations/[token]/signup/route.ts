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

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const ip = getClientIp(request);
  const limit = checkRateLimit(`invite-signup:${ip}`, RATE_LIMITS.invitationRedeem);
  if (!limit.success) return rateLimitResponse(limit);

  const { token } = await params;
  if (!token || typeof token !== "string") {
    return NextResponse.json(
      { error: "Missing invitation token." },
      { status: 400 },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    fullName?: unknown;
    email?: unknown;
    password?: unknown;
  } | null;

  const fullName = typeof body?.fullName === "string" ? body.fullName.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!fullName || !email || !email.includes("@")) {
    return NextResponse.json(
      { error: "Full name and valid email address are required." },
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

  const { data: invite, error: inviteErr } = await admin
    .from("account_invitations")
    .select("id, account_id, role, expires_at, accepted_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (inviteErr) {
    return NextResponse.json(
      { error: "Failed to verify invitation." },
      { status: 500 },
    );
  }

  if (!invite) {
    return NextResponse.json(
      { error: "Invitation not found." },
      { status: 404 },
    );
  }

  if (invite.accepted_at) {
    return NextResponse.json(
      { error: "This invitation has already been used." },
      { status: 409 },
    );
  }

  if (new Date(invite.expires_at as string).getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "This invitation has expired." },
      { status: 410 },
    );
  }

  if (invite.role === "owner") {
    return NextResponse.json(
      { error: "Invitations cannot grant owner privileges." },
      { status: 403 },
    );
  }

  // Create the invited member's auth user with email_confirm: false so
  // unverified email addresses are never marked verified automatically.
  const { data: createdUser, error: createErr } =
    await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: false,
      user_metadata: { full_name: fullName },
    });

  if (createErr || !createdUser?.user) {
    const msg = createErr?.message?.toLowerCase() ?? "";
    if (msg.includes("already") || msg.includes("registered") || msg.includes("exists")) {
      return NextResponse.json(
        {
          error:
            "An account with this email already exists. Please sign in to accept the invitation.",
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: createErr?.message || "Could not create user account." },
      { status: 400 },
    );
  }

  const newUserId = createdUser.user.id;

  const { data: accountId, error: rpcErr } = await admin.rpc(
    "complete_invited_member_signup",
    {
      p_token_hash: tokenHash,
      p_user_id: newUserId,
      p_full_name: fullName,
      p_email: email,
    },
  );

  if (rpcErr) {
    // Compensation: avoid orphaned auth.users record if concurrent redemption beat us.
    await admin.auth.admin.deleteUser(newUserId).catch(() => {});
    const status = rpcErr.code === "22023" ? 409 : 400;
    return NextResponse.json(
      { error: rpcErr.message || "Could not complete invitation signup." },
      { status },
    );
  }

  const origin =
    request.headers.get("origin") ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    "https://nedvixcrm.nedvixventures.online";
  const emailRedirectTo = `${origin.replace(/\/+$/, "")}/auth/callback?next=${encodeURIComponent("/dashboard")}`;
  await admin.auth
    .resend({
      type: "signup",
      email,
      options: { emailRedirectTo },
    })
    .catch(() => {});

  return NextResponse.json(
    { ok: true, accountId, requiresEmailVerification: true },
    { status: 201 },
  );
}
