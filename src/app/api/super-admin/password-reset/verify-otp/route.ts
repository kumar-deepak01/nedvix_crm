import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  checkPlatformRateLimit,
  platformErrorResponse,
  validateSameOrigin,
} from "@/lib/platform/admin-auth";
import {
  generateResetAuthorizationToken,
  hashRecoverySecret,
  RESET_TOKEN_EXPIRY_SECONDS,
} from "@/lib/platform/password-otp";
import { getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    validateSameOrigin(request);
    const ip = getClientIp(request);

    const body = (await request.json().catch(() => null)) as {
      email?: unknown;
      otp?: unknown;
    } | null;

    const email =
      typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const otp = typeof body?.otp === "string" ? body.otp.trim() : "";

    if (!email || !/^\d{6}$/.test(otp)) {
      return NextResponse.json(
        { error: "Enter your administrator email and the 6-digit verification code." },
        { status: 400 },
      );
    }

    const admin = supabaseAdmin();
    const requestId = randomUUID();

    const [ipLimit, emailLimit] = await Promise.all([
      checkPlatformRateLimit(`sa:pwd-reset:verify:ip:${ip}`, 15, 15 * 60),
      checkPlatformRateLimit(`sa:pwd-reset:verify:email:${email}`, 10, 15 * 60),
    ]);

    if (!ipLimit.allowed || !emailLimit.allowed) {
      await admin.from("platform_audit_logs").insert({
        action: "password_recovery.rate_limited",
        new_state: { stage: "verify_otp" },
        request_id: requestId,
      });
      return NextResponse.json(
        { error: "Too many verification attempts. Please try again later." },
        { status: 429 },
      );
    }

    const { data: adminMatches, error: lookupErr } = await admin.rpc(
      "lookup_verified_platform_admin_by_email",
      { p_email: email },
    );
    if (lookupErr) throw lookupErr;

    const matched = Array.isArray(adminMatches) ? adminMatches[0] : null;
    if (!matched || !matched.user_id) {
      await admin.from("platform_audit_logs").insert({
        action: "password_recovery.suspicious_request",
        new_state: { stage: "verify_otp", reason: "ineligible_or_unknown_email" },
        request_id: requestId,
      });
      return NextResponse.json(
        { error: "Invalid or expired verification code." },
        { status: 400 },
      );
    }

    const adminUserId = matched.user_id as string;
    const otpHash = hashRecoverySecret("otp", adminUserId, otp);
    const resetToken = generateResetAuthorizationToken();
    const resetTokenHash = hashRecoverySecret(
      "reset_token",
      adminUserId,
      resetToken,
    );
    const resetTokenExpiresAt = new Date(
      Date.now() + RESET_TOKEN_EXPIRY_SECONDS * 1000,
    ).toISOString();

    const { data: verifyRows, error: verifyErr } = await admin.rpc(
      "verify_platform_password_reset_otp",
      {
        p_admin_user_id: adminUserId,
        p_otp_hash: otpHash,
        p_reset_token_hash: resetTokenHash,
        p_reset_token_expires_at: resetTokenExpiresAt,
      },
    );
    if (verifyErr) throw verifyErr;

    const result = Array.isArray(verifyRows) ? verifyRows[0] : null;
    if (!result?.verified || !result.challenge_id) {
      const reason = (result?.reason as string) || "invalid_otp";
      await admin.from("platform_audit_logs").insert({
        target_user_id: adminUserId,
        action: "password_recovery.otp_failed",
        new_state: { reason },
        request_id: requestId,
      });
      return NextResponse.json(
        {
          error:
            reason === "max_attempts_exceeded"
              ? "Maximum verification attempts exceeded. Please request a new code."
              : "Invalid or expired verification code.",
        },
        { status: 400 },
      );
    }

    await admin.from("platform_audit_logs").insert({
      admin_user_id: adminUserId,
      target_user_id: adminUserId,
      action: "password_recovery.otp_verified",
      new_state: { challengeId: result.challenge_id },
      request_id: requestId,
    });

    return NextResponse.json({
      ok: true,
      challengeId: result.challenge_id,
      resetToken,
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
