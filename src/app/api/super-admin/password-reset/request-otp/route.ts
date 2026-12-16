import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  checkPlatformRateLimit,
  platformErrorResponse,
  validateSameOrigin,
} from "@/lib/platform/admin-auth";
import { sendSuperAdminOtpEmail } from "@/lib/platform/brevo";
import {
  generateNumericOtp,
  hashRecoverySecret,
  OTP_EXPIRY_SECONDS,
  OTP_MAX_REQUESTS_PER_15M,
  OTP_RESEND_COOLDOWN_SECONDS,
} from "@/lib/platform/password-otp";
import { getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const GENERIC_SUCCESS_MESSAGE =
  "If an eligible administrator account exists, a 6-digit verification code has been sent.";

export async function POST(request: Request) {
  try {
    validateSameOrigin(request);
    const ip = getClientIp(request);

    const body = (await request.json().catch(() => null)) as {
      email?: unknown;
    } | null;

    const email =
      typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { error: "Please enter a valid administrator email address." },
        { status: 400 },
      );
    }

    const admin = supabaseAdmin();
    const requestId = randomUUID();

    // 1. Persistent IP rate limit (10 requests per 15 minutes)
    const ipLimit = await checkPlatformRateLimit(
      `sa:pwd-reset:req:ip:${ip}`,
      10,
      15 * 60,
    );
    if (!ipLimit.allowed) {
      await admin.from("platform_audit_logs").insert({
        action: "password_recovery.rate_limited",
        new_state: { stage: "request_otp", scope: "ip" },
        request_id: requestId,
      });
      return NextResponse.json(
        { error: "Too many recovery requests. Please wait 15 minutes and try again." },
        { status: 429 },
      );
    }

    // 2. Persistent account/email rate limit (max 3 requests per 15 minutes)
    const emailLimit = await checkPlatformRateLimit(
      `sa:pwd-reset:req:email:${email}`,
      OTP_MAX_REQUESTS_PER_15M,
      15 * 60,
    );
    if (!emailLimit.allowed) {
      await admin.from("platform_audit_logs").insert({
        action: "password_recovery.rate_limited",
        new_state: { stage: "request_otp", scope: "account" },
        request_id: requestId,
      });
      return NextResponse.json(
        { error: "Maximum OTP requests reached for this account. Please wait 15 minutes." },
        { status: 429 },
      );
    }

    // 3. 60-second resend cooldown
    const cooldown = await checkPlatformRateLimit(
      `sa:pwd-reset:cooldown:${email}`,
      1,
      OTP_RESEND_COOLDOWN_SECONDS,
    );
    if (!cooldown.allowed) {
      return NextResponse.json(
        {
          error: "Please wait 60 seconds before requesting another verification code.",
          cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
        },
        { status: 429 },
      );
    }

    // 4. Verify active platform administrator with verified email (server-side only)
    const { data: adminMatches, error: lookupErr } = await admin.rpc(
      "lookup_verified_platform_admin_by_email",
      { p_email: email },
    );
    if (lookupErr) throw lookupErr;

    const matched = Array.isArray(adminMatches) ? adminMatches[0] : null;
    if (!matched || !matched.user_id || !matched.email) {
      await admin.from("platform_audit_logs").insert({
        action: "password_recovery.suspicious_request",
        new_state: { stage: "request_otp", reason: "ineligible_or_unknown_email" },
        request_id: requestId,
      });
      return NextResponse.json({
        ok: true,
        cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
        message: GENERIC_SUCCESS_MESSAGE,
      });
    }

    const adminUserId = matched.user_id as string;
    const verifiedEmail = matched.email as string;
    const displayName = (matched.display_name as string) || "Platform Administrator";

    // 5. Generate cryptographically secure 6-digit OTP and store HMAC hash
    const otp = generateNumericOtp();
    const otpHash = hashRecoverySecret("otp", adminUserId, otp);
    const expiresAt = new Date(
      Date.now() + OTP_EXPIRY_SECONDS * 1000,
    ).toISOString();

    const { error: createErr } = await admin.rpc(
      "create_platform_password_reset_challenge",
      {
        p_admin_user_id: adminUserId,
        p_otp_hash: otpHash,
        p_expires_at: expiresAt,
        p_request_ip: ip,
      },
    );
    if (createErr) throw createErr;

    // 6. Send OTP strictly to the verified registered email via Brevo
    const mailResult = await sendSuperAdminOtpEmail({
      toEmail: verifiedEmail,
      displayName,
      otp,
    });

    if (!mailResult.ok) {
      console.error("[super-admin/password-reset] Brevo delivery failed:", mailResult.error);
      await admin.from("platform_audit_logs").insert({
        target_user_id: adminUserId,
        action: "password_recovery.email_failed",
        new_state: { stage: "request_otp" },
        request_id: requestId,
      });
      return NextResponse.json(
        { error: "Unable to deliver verification code right now. Please try again shortly." },
        { status: 502 },
      );
    }

    await admin.from("platform_audit_logs").insert({
      admin_user_id: adminUserId,
      target_user_id: adminUserId,
      action: "password_recovery.otp_requested",
      new_state: { expiresInSeconds: OTP_EXPIRY_SECONDS },
      request_id: requestId,
    });

    return NextResponse.json({
      ok: true,
      cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      message: GENERIC_SUCCESS_MESSAGE,
    });
  } catch (err) {
    return platformErrorResponse(err);
  }
}
