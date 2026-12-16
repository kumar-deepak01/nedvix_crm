import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  checkPlatformRateLimit,
  platformErrorResponse,
  validateSameOrigin,
} from "@/lib/platform/admin-auth";
import { sendSuperAdminPasswordChangedEmail } from "@/lib/platform/brevo";
import {
  hashRecoverySecret,
  validateStrongAdminPassword,
} from "@/lib/platform/password-otp";
import { getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  try {
    validateSameOrigin(request);
    const ip = getClientIp(request);

    const body = (await request.json().catch(() => null)) as {
      email?: unknown;
      challengeId?: unknown;
      resetToken?: unknown;
      password?: unknown;
      confirmPassword?: unknown;
    } | null;

    const email =
      typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const challengeId =
      typeof body?.challengeId === "string" ? body.challengeId.trim() : "";
    const resetToken =
      typeof body?.resetToken === "string" ? body.resetToken.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const confirmPassword =
      typeof body?.confirmPassword === "string" ? body.confirmPassword : "";

    if (!email || !UUID_RE.test(challengeId) || !resetToken) {
      return NextResponse.json(
        { error: "Invalid password reset authorization. Please verify a new OTP." },
        { status: 400 },
      );
    }

    if (password !== confirmPassword) {
      return NextResponse.json(
        { error: "Passwords do not match." },
        { status: 400 },
      );
    }

    const strength = validateStrongAdminPassword(password);
    if (!strength.valid) {
      return NextResponse.json(
        { error: strength.errors[0] || "Password does not meet security requirements." },
        { status: 400 },
      );
    }

    const admin = supabaseAdmin();
    const requestId = randomUUID();

    const ipLimit = await checkPlatformRateLimit(
      `sa:pwd-reset:complete:ip:${ip}`,
      10,
      15 * 60,
    );
    if (!ipLimit.allowed) {
      await admin.from("platform_audit_logs").insert({
        action: "password_recovery.rate_limited",
        new_state: { stage: "complete" },
        request_id: requestId,
      });
      return NextResponse.json(
        { error: "Too many password reset attempts. Please try again later." },
        { status: 429 },
      );
    }

    // Revalidate active platform administrator status before resetting password
    const { data: adminMatches, error: lookupErr } = await admin.rpc(
      "lookup_verified_platform_admin_by_email",
      { p_email: email },
    );
    if (lookupErr) throw lookupErr;

    const matched = Array.isArray(adminMatches) ? adminMatches[0] : null;
    if (!matched || !matched.user_id || !matched.email) {
      await admin.from("platform_audit_logs").insert({
        action: "password_recovery.suspicious_request",
        new_state: { stage: "complete", reason: "admin_ineligible_or_inactive" },
        request_id: requestId,
      });
      return NextResponse.json(
        { error: "Administrator account is not eligible for password reset." },
        { status: 403 },
      );
    }

    const adminUserId = matched.user_id as string;
    const verifiedEmail = matched.email as string;
    const displayName = (matched.display_name as string) || "Platform Administrator";
    const resetTokenHash = hashRecoverySecret(
      "reset_token",
      adminUserId,
      resetToken,
    );

    // Atomically consume single-use reset authorization token
    const { data: consumed, error: consumeErr } = await admin.rpc(
      "consume_platform_password_reset_token",
      {
        p_challenge_id: challengeId,
        p_admin_user_id: adminUserId,
        p_reset_token_hash: resetTokenHash,
      },
    );
    if (consumeErr) throw consumeErr;

    if (consumed !== true) {
      await admin.from("platform_audit_logs").insert({
        target_user_id: adminUserId,
        action: "password_recovery.suspicious_request",
        new_state: { stage: "complete", reason: "invalid_or_replayed_reset_token" },
        request_id: requestId,
      });
      return NextResponse.json(
        { error: "Reset authorization is invalid, expired, or already used." },
        { status: 400 },
      );
    }

    // Update password via Supabase Admin API (preserves existing MFA factors)
    const { error: updateErr } = await admin.auth.admin.updateUserById(
      adminUserId,
      { password },
    );
    if (updateErr) {
      console.error(
        "[super-admin/password-reset] updateUserById failed:",
        updateErr.message,
      );
      await admin.from("platform_audit_logs").insert({
        admin_user_id: adminUserId,
        target_user_id: adminUserId,
        action: "password_recovery.update_failed",
        new_state: { challengeId },
        request_id: requestId,
      });
      return NextResponse.json(
        { error: "Failed to update password. Please request a new verification code." },
        { status: 500 },
      );
    }

    // Best-effort global session revocation where supported by auth-js
    const adminAuth = admin.auth.admin as unknown as {
      signOut?: (jwtOrUserId: string, scope?: string) => Promise<unknown>;
    };
    if (typeof adminAuth.signOut === "function") {
      await adminAuth.signOut(adminUserId, "global").catch(() => {});
    }

    // Send security notification email (never includes the new password)
    const changedAtIso = new Date().toISOString();
    await sendSuperAdminPasswordChangedEmail({
      toEmail: verifiedEmail,
      displayName,
      changedAtIso,
    }).catch(() => {});

    await admin.from("platform_audit_logs").insert({
      admin_user_id: adminUserId,
      target_user_id: adminUserId,
      action: "password_recovery.completed",
      new_state: { challengeId, mfaPreserved: true },
      request_id: requestId,
    });

    return NextResponse.json({
      ok: true,
      redirectTo: "/super-admin/login?reset=success",
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
