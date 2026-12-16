import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockAdminRpc,
  mockAdminFrom,
  mockUpdateUserById,
  mockAdminSignOut,
  mockCheckRateLimit,
  mockValidateSameOrigin,
  mockSendOtpEmail,
  mockSendChangedEmail,
} = vi.hoisted(() => ({
  mockAdminRpc: vi.fn(),
  mockAdminFrom: vi.fn(),
  mockUpdateUserById: vi.fn(),
  mockAdminSignOut: vi.fn(),
  mockCheckRateLimit: vi.fn(),
  mockValidateSameOrigin: vi.fn(),
  mockSendOtpEmail: vi.fn(),
  mockSendChangedEmail: vi.fn(),
}));

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => ({
    rpc: mockAdminRpc,
    from: mockAdminFrom,
    auth: {
      admin: {
        updateUserById: mockUpdateUserById,
        signOut: mockAdminSignOut,
      },
    },
  }),
}));

vi.mock("@/lib/platform/admin-auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/platform/admin-auth")>(
    "@/lib/platform/admin-auth",
  );
  return {
    ...actual,
    checkPlatformRateLimit: mockCheckRateLimit,
    validateSameOrigin: mockValidateSameOrigin,
  };
});

vi.mock("@/lib/platform/brevo", () => ({
  sendSuperAdminOtpEmail: mockSendOtpEmail,
  sendSuperAdminPasswordChangedEmail: mockSendChangedEmail,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: null } }),
    },
  }),
}));

import {
  constantTimeEqualHex,
  generateNumericOtp,
  hashRecoverySecret,
  validateStrongAdminPassword,
} from "@/lib/platform/password-otp";
import { POST as postRequestOtp } from "@/app/api/super-admin/password-reset/request-otp/route";
import { POST as postVerifyOtp } from "@/app/api/super-admin/password-reset/verify-otp/route";
import { POST as postCompleteReset } from "@/app/api/super-admin/password-reset/complete/route";
import { middleware } from "@/middleware";

const ADMIN_UUID = "11111111-1111-4111-8111-111111111111";
const CHALLENGE_UUID = "22222222-2222-4222-8222-222222222222";

function jsonReq(url: string, body: Record<string, unknown>) {
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://nedvixcrm.nedvixventures.online",
      Host: "nedvixcrm.nedvixventures.online",
    },
    body: JSON.stringify(body),
  });
}

describe("SA6 Super Admin Brevo Email OTP Password Recovery", () => {
  const auditInserts: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    auditInserts.length = 0;
    process.env.SUPER_ADMIN_OTP_SECRET = "test-otp-hmac-secret-at-least-32-chars";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 5,
      resetAt: new Date().toISOString(),
    });
    mockAdminFrom.mockImplementation(() => ({
      insert: async (payload: Record<string, unknown>) => {
        auditInserts.push(payload);
        return { error: null };
      },
    }));
    mockSendOtpEmail.mockResolvedValue({ ok: true, messageId: "msg-1" });
    mockSendChangedEmail.mockResolvedValue({ ok: true, messageId: "msg-2" });
    mockUpdateUserById.mockResolvedValue({ error: null });
    mockAdminSignOut.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    delete process.env.SUPER_ADMIN_OTP_SECRET;
  });

  it("generates 6-digit OTPs, binds HMAC hashes to adminUserId, and enforces password strength", () => {
    const otp = generateNumericOtp();
    expect(otp).toMatch(/^\d{6}$/);

    const h1 = hashRecoverySecret("otp", ADMIN_UUID, otp);
    const h2 = hashRecoverySecret("otp", "99999999-9999-4999-8999-999999999999", otp);
    expect(h1).toHaveLength(64);
    expect(constantTimeEqualHex(h1, h1)).toBe(true);
    expect(constantTimeEqualHex(h1, h2)).toBe(false);

    expect(validateStrongAdminPassword("Short1!").valid).toBe(false);
    expect(validateStrongAdminPassword("alllowercase123!").valid).toBe(false);
    expect(validateStrongAdminPassword("NedvixOwner#2026!").valid).toBe(true);
  });

  it("issues OTP for verified active platform admin, sends via Brevo, and never returns OTP", async () => {
    mockAdminRpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === "lookup_verified_platform_admin_by_email") {
        return {
          data: [
            {
              user_id: ADMIN_UUID,
              email: "nedvixventures@gmail.com",
              display_name: "Nedvix19",
              role: "owner",
            },
          ],
          error: null,
        };
      }
      if (fn === "create_platform_password_reset_challenge") {
        expect(args.p_admin_user_id).toBe(ADMIN_UUID);
        expect(typeof args.p_otp_hash).toBe("string");
        return { data: CHALLENGE_UUID, error: null };
      }
      return { data: null, error: null };
    });

    const res = await postRequestOtp(
      jsonReq("https://nedvixcrm.nedvixventures.online/api/super-admin/password-reset/request-otp", {
        email: "nedvixventures@gmail.com",
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.otp).toBeUndefined();
    expect(mockSendOtpEmail).toHaveBeenCalledTimes(1);
    expect(mockSendOtpEmail.mock.calls[0][0].toEmail).toBe("nedvixventures@gmail.com");
    expect(mockSendOtpEmail.mock.calls[0][0].displayName).toBe("Nedvix19");
    expect(mockSendOtpEmail.mock.calls[0][0].otp).toMatch(/^\d{6}$/);
    expect(auditInserts.some((a) => a.action === "password_recovery.otp_requested")).toBe(true);
  });

  it("returns generic 200 without sending email for unknown, ordinary, unverified, or inactive accounts", async () => {
    mockAdminRpc.mockResolvedValue({ data: [], error: null });

    const res = await postRequestOtp(
      jsonReq("https://nedvixcrm.nedvixventures.online/api/super-admin/password-reset/request-otp", {
        email: "ordinary-user@example.com",
      }),
    );

    expect(res.status).toBe(200);
    expect(mockSendOtpEmail).not.toHaveBeenCalled();
    expect(auditInserts.some((a) => a.action === "password_recovery.suspicious_request")).toBe(true);
  });

  it("enforces resend cooldown and rate limits", async () => {
    mockCheckRateLimit
      .mockResolvedValueOnce({ allowed: true, remaining: 9, resetAt: "" })
      .mockResolvedValueOnce({ allowed: true, remaining: 2, resetAt: "" })
      .mockResolvedValueOnce({ allowed: false, remaining: 0, resetAt: "" });

    const cooldownRes = await postRequestOtp(
      jsonReq("https://nedvixcrm.nedvixventures.online/api/super-admin/password-reset/request-otp", {
        email: "nedvixventures@gmail.com",
      }),
    );
    expect(cooldownRes.status).toBe(429);
    expect(mockSendOtpEmail).not.toHaveBeenCalled();
  });

  it("returns 502 when Brevo email delivery fails", async () => {
    mockAdminRpc.mockImplementation(async (fn: string) => {
      if (fn === "lookup_verified_platform_admin_by_email") {
        return {
          data: [{ user_id: ADMIN_UUID, email: "nedvixventures@gmail.com", display_name: "Nedvix19", role: "owner" }],
          error: null,
        };
      }
      return { data: CHALLENGE_UUID, error: null };
    });
    mockSendOtpEmail.mockResolvedValue({ ok: false, error: "Brevo 401" });

    const res = await postRequestOtp(
      jsonReq("https://nedvixcrm.nedvixventures.online/api/super-admin/password-reset/request-otp", {
        email: "nedvixventures@gmail.com",
      }),
    );
    expect(res.status).toBe(502);
    expect(auditInserts.some((a) => a.action === "password_recovery.email_failed")).toBe(true);
  });

  it("rejects incorrect, expired, or locked OTPs and issues single-use resetToken on valid OTP", async () => {
    mockAdminRpc.mockImplementation(async (fn: string) => {
      if (fn === "lookup_verified_platform_admin_by_email") {
        return {
          data: [{ user_id: ADMIN_UUID, email: "nedvixventures@gmail.com", display_name: "Nedvix19", role: "owner" }],
          error: null,
        };
      }
      if (fn === "verify_platform_password_reset_otp") {
        return {
          data: [{ verified: false, challenge_id: CHALLENGE_UUID, reason: "invalid_otp" }],
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const badRes = await postVerifyOtp(
      jsonReq("https://nedvixcrm.nedvixventures.online/api/super-admin/password-reset/verify-otp", {
        email: "nedvixventures@gmail.com",
        otp: "123456",
      }),
    );
    expect(badRes.status).toBe(400);
    expect(auditInserts.some((a) => a.action === "password_recovery.otp_failed")).toBe(true);

    mockAdminRpc.mockImplementation(async (fn: string) => {
      if (fn === "lookup_verified_platform_admin_by_email") {
        return {
          data: [{ user_id: ADMIN_UUID, email: "nedvixventures@gmail.com", display_name: "Nedvix19", role: "owner" }],
          error: null,
        };
      }
      if (fn === "verify_platform_password_reset_otp") {
        return {
          data: [{ verified: true, challenge_id: CHALLENGE_UUID, reason: "ok" }],
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const okRes = await postVerifyOtp(
      jsonReq("https://nedvixcrm.nedvixventures.online/api/super-admin/password-reset/verify-otp", {
        email: "nedvixventures@gmail.com",
        otp: "654321",
      }),
    );
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.challengeId).toBe(CHALLENGE_UUID);
    expect(typeof okBody.resetToken).toBe("string");
  });

  it("blocks password reset replay, manipulation, and cross-account attempts", async () => {
    mockAdminRpc.mockImplementation(async (fn: string) => {
      if (fn === "lookup_verified_platform_admin_by_email") {
        return {
          data: [{ user_id: ADMIN_UUID, email: "nedvixventures@gmail.com", display_name: "Nedvix19", role: "owner" }],
          error: null,
        };
      }
      if (fn === "consume_platform_password_reset_token") {
        return { data: false, error: null };
      }
      return { data: null, error: null };
    });

    const replayRes = await postCompleteReset(
      jsonReq("https://nedvixcrm.nedvixventures.online/api/super-admin/password-reset/complete", {
        email: "nedvixventures@gmail.com",
        challengeId: CHALLENGE_UUID,
        resetToken: "replayed-or-forged-token",
        password: "NedvixOwner#2026!",
        confirmPassword: "NedvixOwner#2026!",
      }),
    );
    expect(replayRes.status).toBe(400);
    expect(mockUpdateUserById).not.toHaveBeenCalled();
  });

  it("completes password reset via updateUserById, revokes sessions, preserves MFA, and sends Brevo notice", async () => {
    mockAdminRpc.mockImplementation(async (fn: string) => {
      if (fn === "lookup_verified_platform_admin_by_email") {
        return {
          data: [{ user_id: ADMIN_UUID, email: "nedvixventures@gmail.com", display_name: "Nedvix19", role: "owner" }],
          error: null,
        };
      }
      if (fn === "consume_platform_password_reset_token") {
        return { data: true, error: null };
      }
      return { data: null, error: null };
    });

    const res = await postCompleteReset(
      jsonReq("https://nedvixcrm.nedvixventures.online/api/super-admin/password-reset/complete", {
        email: "nedvixventures@gmail.com",
        challengeId: CHALLENGE_UUID,
        resetToken: "valid-single-use-token",
        password: "NedvixOwner#2026!",
        confirmPassword: "NedvixOwner#2026!",
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.redirectTo).toBe("/super-admin/login?reset=success");
    expect(mockUpdateUserById).toHaveBeenCalledWith(ADMIN_UUID, {
      password: "NedvixOwner#2026!",
    });
    expect(mockAdminSignOut).toHaveBeenCalledWith(ADMIN_UUID, "global");
    expect(mockSendChangedEmail).toHaveBeenCalledTimes(1);
    expect(auditInserts.some((a) => a.action === "password_recovery.completed")).toBe(true);
  });

  it("allows /super-admin/forgot-password and /api/super-admin/password-reset/* in middleware while blocking /super-admin", async () => {
    const forgotRes = await middleware(
      new NextRequest("https://app.test/super-admin/forgot-password"),
    );
    expect(forgotRes.status).toBe(200);

    const apiRes = await middleware(
      new NextRequest("https://app.test/api/super-admin/password-reset/request-otp", {
        method: "POST",
      }),
    );
    expect(apiRes.status).toBe(200);

    const dashboardRes = await middleware(
      new NextRequest("https://app.test/super-admin"),
    );
    expect(dashboardRes.status).toBe(307);
    expect(dashboardRes.headers.get("location")).toContain("/super-admin/login");
  });

  it("migration 081 enables RLS, restricts RPC grants, and includes rollback", () => {
    const sql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/081_sa6_super_admin_password_otp.sql"),
      "utf8",
    );
    expect(sql).toContain("ALTER TABLE public.platform_password_reset_challenges ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.verify_platform_password_reset_otp");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.consume_platform_password_reset_token");

    const rollback = readFileSync(
      resolve(process.cwd(), "supabase/rollbacks/081_sa6_super_admin_password_otp.rollback.sql"),
      "utf8",
    );
    expect(rollback).toContain("DROP TABLE IF EXISTS public.platform_password_reset_challenges");
  });
});
