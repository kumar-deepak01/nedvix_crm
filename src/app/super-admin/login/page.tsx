"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, Eye, EyeOff, KeyRound, Lock, ShieldCheck } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { BrandLogo } from "@/components/brand-logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function SuperAdminLoginPage() {
  return (
    <Suspense fallback={null}>
      <SuperAdminLoginForm />
    </Suspense>
  );
}

function SuperAdminLoginForm() {
  const searchParams = useSearchParams();
  const resetSuccess = searchParams.get("reset") === "success";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [step, setStep] = useState<"credentials" | "mfa" | "mfa_enroll">("credentials");
  const [enrollFactor, setEnrollFactor] = useState<{
    factorId: string;
    qrCode: string;
    secret: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const startInlineMfaEnrollment = async () => {
    const supabase = createClient();
    const { data: existing } = await supabase.auth.mfa.listFactors();
    const unverified = (existing?.totp ?? []).find((f) => f.status !== "verified");
    if (unverified) {
      await supabase.auth.mfa.unenroll({ factorId: unverified.id }).catch(() => {});
    }

    const { data, error: enrollErr } = await supabase.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "NEDVIXCRM Control Center",
    });
    if (enrollErr || !data) {
      setError(enrollErr?.message ?? "Failed to start MFA enrollment.");
      setLoading(false);
      return;
    }

    setEnrollFactor({
      factorId: data.id,
      qrCode: data.totp.qr_code,
      secret: data.totp.secret,
    });
    setTotpCode("");
    setStep("mfa_enroll");
    setLoading(false);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const preRes = await fetch("/api/super-admin/login-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "precheck", email }),
      });
      if (!preRes.ok) {
        const preBody = await preRes.json().catch(() => null);
        setError(preBody?.error || "Too many login attempts. Try again shortly.");
        setLoading(false);
        return;
      }

      const supabase = createClient();
      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (signInErr) {
        setError(signInErr.message);
        setLoading(false);
        return;
      }

      const verifyRes = await fetch("/api/super-admin/login-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify", email }),
      });
      const verifyBody = await verifyRes.json().catch(() => null);

      if (!verifyRes.ok) {
        setError(
          verifyBody?.error ||
            "Access denied. Active platform administrator privileges required.",
        );
        setLoading(false);
        return;
      }

      if (verifyBody?.mfaRequired) {
        if (!verifyBody?.hasMfaFactor) {
          await startInlineMfaEnrollment();
          return;
        }
        setStep("mfa");
        setLoading(false);
        return;
      }

      window.location.href = "/super-admin";
    } catch {
      setError("Network error while signing in.");
      setLoading(false);
    }
  };

  const handleMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const supabase = createClient();
      let factorId = enrollFactor?.factorId;
      if (step === "mfa") {
        const { data: factors, error: listErr } = await supabase.auth.mfa.listFactors();
        if (listErr) {
          setError(listErr.message);
          setLoading(false);
          return;
        }
        const totp = factors.totp.find((f) => f.status === "verified");
        if (!totp) {
          setError("No verified TOTP factor found.");
          setLoading(false);
          return;
        }
        factorId = totp.id;
      }

      if (!factorId) {
        setError("MFA factor is not initialized.");
        setLoading(false);
        return;
      }

      const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({
        factorId,
      });
      if (chErr || !ch) {
        setError(chErr?.message ?? "Failed to initiate MFA challenge.");
        setLoading(false);
        return;
      }
      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId,
        challengeId: ch.id,
        code: totpCode.trim(),
      });
      if (verErr) {
        setError(verErr.message);
        setLoading(false);
        return;
      }
      window.location.href = "/super-admin";
    } catch {
      setError("Network error during MFA verification.");
      setLoading(false);
    }
  };

  return (
    <div
      data-mode="light"
      data-theme="amber"
      className="flex min-h-screen flex-col items-center justify-center bg-background px-4 py-8 text-foreground"
    >
      <Card className="w-full max-w-md border-border bg-card shadow-sm">
        <CardHeader className="items-center text-center">
          <BrandLogo size="lg" className="mb-2" />
          <div className="inline-flex items-center gap-1.5 rounded-full bg-primary-soft px-3 py-1 text-xs font-semibold text-foreground">
            <Lock className="h-3.5 w-3.5 text-primary" />
            NEDVIXCRM Control Center
          </div>
          <CardTitle className="mt-2 text-xl font-bold text-foreground">
            {step === "mfa"
              ? "Two-Factor Verification"
              : step === "mfa_enroll"
                ? "Enroll Authenticator MFA"
                : "Super Admin Login"}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {step === "mfa"
              ? "Enter the 6-digit code from your authenticator app."
              : step === "mfa_enroll"
                ? "Scan the QR code in Google Authenticator, Authy, or 1Password to secure your owner account."
                : "Authorized administrators only."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {step === "credentials" ? (
            <form onSubmit={handleLogin} className="flex flex-col gap-4">
              {resetSuccess && !error && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Password updated. Sign in with your new password and authenticator code.</span>
                </div>
              )}
              {error && (
                <div className="rounded-lg border border-red-500/30 bg-red-50 px-4 py-3 text-sm text-red-600">
                  {error}
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="sa-login-email">Administrator Email</Label>
                <Input
                  id="sa-login-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="owner@nedvixventures.online"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="sa-login-password">Password</Label>
                  <Link
                    href="/forgot-password?source=super-admin"
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    Forgot password?
                  </Link>
                </div>
                <div className="relative">
                  <Input
                    id="sa-login-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground hover:text-foreground"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <Button
                type="submit"
                disabled={loading}
                className="mt-2 h-10 w-full bg-primary font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                {loading ? "Signing in..." : "Sign In"}
              </Button>

              <p className="text-center text-[11px] text-muted-foreground">
                Protected by Supabase verified authentication, mandatory MFA, and audit logging.
              </p>
            </form>
          ) : (
            <form onSubmit={handleMfaVerify} className="flex flex-col gap-4">
              {error && (
                <div className="rounded-lg border border-red-500/30 bg-red-50 px-4 py-3 text-sm text-red-600">
                  {error}
                </div>
              )}

              {step === "mfa_enroll" && enrollFactor && (
                <div className="space-y-3 rounded-lg border border-border bg-card-2 p-4 text-center">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={enrollFactor.qrCode}
                    alt="Authenticator QR Code"
                    className="mx-auto h-40 w-40 rounded-lg border border-border bg-white p-2"
                  />
                  <div className="space-y-1">
                    <p className="flex items-center justify-center gap-1.5 text-xs font-medium text-foreground">
                      <KeyRound className="h-3.5 w-3.5 text-primary" />
                      Manual Setup Secret
                    </p>
                    <p className="break-all font-mono text-[11px] text-muted-foreground">
                      {enrollFactor.secret}
                    </p>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="sa-login-totp">Authenticator Code</Label>
                <Input
                  id="sa-login-totp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                  required
                />
              </div>

              <Button
                type="submit"
                disabled={loading}
                className="h-10 w-full bg-primary font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                <ShieldCheck className="mr-2 h-4 w-4" />
                {loading
                  ? "Verifying..."
                  : step === "mfa_enroll"
                    ? "Activate MFA & Continue"
                    : "Verify & Continue"}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
