import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export const OTP_EXPIRY_SECONDS = 5 * 60; // 5 minutes
export const RESET_TOKEN_EXPIRY_SECONDS = 10 * 60; // 10 minutes
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_MAX_REQUESTS_PER_15M = 3;
export const OTP_MAX_ATTEMPTS = 5;

export function getOtpSecret(): string {
  const secret = process.env.SUPER_ADMIN_OTP_SECRET?.trim();
  if (!secret) {
    throw new Error("SUPER_ADMIN_OTP_SECRET is not configured on the server.");
  }
  return secret;
}

/**
 * Generates a cryptographically secure 6-digit numeric OTP using node:crypto randomInt.
 */
export function generateNumericOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/**
 * Generates a cryptographically secure single-use reset authorization token.
 */
export function generateResetAuthorizationToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Computes an HMAC-SHA256 hex digest bound to a specific purpose and administrator UUID.
 */
export function hashRecoverySecret(
  purpose: "otp" | "reset_token",
  adminUserId: string,
  value: string,
): string {
  return createHmac("sha256", getOtpSecret())
    .update(`${purpose}:${adminUserId}:${value}`)
    .digest("hex");
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export interface PasswordStrengthResult {
  valid: boolean;
  score: 0 | 1 | 2 | 3 | 4;
  errors: string[];
}

export function validateStrongAdminPassword(
  password: string,
): PasswordStrengthResult {
  const errors: string[] = [];
  if (password.length < 12) {
    errors.push("Password must be at least 12 characters long.");
  }
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSpecial = /[^A-Za-z0-9]/.test(password);

  if (!hasLower) errors.push("Include at least one lowercase letter.");
  if (!hasUpper) errors.push("Include at least one uppercase letter.");
  if (!hasDigit) errors.push("Include at least one number.");
  if (!hasSpecial) errors.push("Include at least one special character.");

  const categories = [hasLower, hasUpper, hasDigit, hasSpecial].filter(Boolean).length;
  let score: PasswordStrengthResult["score"] = 0;
  if (password.length >= 12 && categories === 4) score = 4;
  else if (password.length >= 12 && categories >= 3) score = 3;
  else if (password.length >= 8 && categories >= 2) score = 2;
  else if (password.length > 0) score = 1;

  return {
    valid: errors.length === 0,
    score,
    errors,
  };
}
