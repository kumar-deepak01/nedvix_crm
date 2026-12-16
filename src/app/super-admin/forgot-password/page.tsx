"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
} from "lucide-react";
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

type Step = "request" | "verify" | "reset" | "done";

function evaluatePasswordStrength(password: string) {
  const checks = [
    { label: "At least 12 characters", met: password.length >= 12 },
    { label: "Lowercase letter", met: /[a-z]/.test(password) },
    { label: "Uppercase letter", met: /[A-Z]/.test(password) },
    { label: "Number", met: /\d/.test(password) },
    { label: "Special character", met: /[^A-Za-z0-9]/.test(password) },
  ];
  const metCount = checks.filter((c) => c.met).length;
  return {
    checks,
    metCount,
    valid: checks.every((c) => c.met),
  };
}

export default function SuperAdminForgotPasswordPage() {
  const [step, setStep] = useState<Step>("request");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [challengeId, setChallengeId] = useState("");
  const [resetToken, setResetToken] = useState("");

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const strength = evaluatePasswordStrength(password);

  const handleRequestOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const res = await fetch("/api/super-admin/password-reset/request-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        if (typeof body?.cooldownSeconds === "number") {
          setCooldown(body.cooldownSeconds);
        }
        setError(body?.error || "Unable to send verification code.");
        return;
      }
      setCooldown(Number(body?.cooldownSeconds ?? 60));
      setInfo(
        body?.message ||
          "If an eligible administrator account exists, a 6-digit verification code has been sent.",
      );
      setStep("verify");
    } catch {
      setError("Network error while requesting verification code.");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    if (!/^\d{6}$/.test(otp.trim())) {
      setError("Enter the 6-digit verification code sent to your email.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/super-admin/password-reset/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          otp: otp.trim(),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error || "Invalid or expired verification code.");
        return;
      }
      setChallengeId(String(body?.challengeId ?? ""));
      setResetToken(String(body?.resetToken ?? ""));
      setStep("reset");
    } catch {
      setError("Network error while verifying code.");
    } finally {
      setLoading(false);
    }
  };

  const handleCompleteReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    if (!strength.valid) {
      setError("Password must meet all security requirements below.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/super-admin/password-reset/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          challengeId,
          resetToken,
          password,
          confirmPassword,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error || "Failed to reset password.");
        return;
      }
      setStep("done");
      setTimeout(() => {
        window.location.href = "/super-admin/login?reset=success";
      }, 1200);
    } catch {
      setError("Network error while updating password.");
    } finally {
      setLoading(false);
    }
  };

  const stepIndex =
    step === "request" ? 1 : step === "verify" ? 2 : step === "reset" ? 3 : 3;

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
            {step === "request" && "Super Admin Password Recovery"}
            {step === "verify" && "Enter Verification Code"}
            {step === "reset" && "Set New Password"}
            {step === "done" && "Password Reset Complete"}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {step === "request" &&
              "Request a 6-digit verification code sent to your registered administrator email."}
            {step === "verify" &&
              "Enter the 6-digit code sent via Brevo. Codes expire in 5 minutes."}
            {step === "reset" &&
              "Create a strong new password. Mandatory MFA remains active."}
            {step === "done" &&
              "Redirecting you to Super Admin Login..."}
          </CardDescription>

          {step !== "done" && (
            <div className="mt-3 flex w-full items-center gap-2">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className={`h-1.5 flex-1 rounded-full transition-colors ${
                    n <= stepIndex ? "bg-primary" : "bg-muted"
                  }`}
                />
              ))}
            </div>
          )}
        </CardHeader>

        <CardContent>
          {error && (
            <div className="mb-4 rounded-lg border border-red-500/30 bg-red-50 px-4 py-3 text-sm text-red-600">
              {error}
            </div>
          )}

          {info && step === "verify" && (
            <div className="mb-4 rounded-lg border border-amber-500/30 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              {info}
            </div>
          )}

          {step === "request" && (
            <form onSubmit={handleRequestOtp} className="flex flex-col gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="sa-recovery-email">Registered Administrator Email</Label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="sa-recovery-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@nedvixventures.online"
                    className="pl-9"
                    required
                  />
                </div>
              </div>

              <Button
                type="submit"
                disabled={loading}
                className="h-10 w-full bg-primary font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                {loading ? "Sending Code..." : "Send Verification Code"}
              </Button>
            </form>
          )}

          {step === "verify" && (
            <form onSubmit={handleVerifyOtp} className="flex flex-col gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="sa-recovery-otp">6-Digit Verification Code</Label>
                <Input
                  id="sa-recovery-otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="000000"
                  className="text-center font-mono text-lg tracking-[0.35em]"
                  required
                />
              </div>

              <Button
                type="submit"
                disabled={loading || otp.length !== 6}
                className="h-10 w-full bg-primary font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                <ShieldCheck className="mr-2 h-4 w-4" />
                {loading ? "Verifying..." : "Verify OTP"}
              </Button>

              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <button
                  type="button"
                  onClick={() => {
                    setOtp("");
                    setError(null);
                    setStep("request");
                  }}
                  className="hover:text-foreground hover:underline"
                >
                  Change email
                </button>
                <button
                  type="button"
                  disabled={loading || cooldown > 0}
                  onClick={() => void handleRequestOtp()}
                  className="font-medium text-primary disabled:text-muted-foreground hover:underline"
                >
                  {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}
                </button>
              </div>
            </form>
          )}

          {step === "reset" && (
            <form onSubmit={handleCompleteReset} className="flex flex-col gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="sa-new-password">New Password</Label>
                <div className="relative">
                  <Input
                    id="sa-new-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 12 characters"
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((p) => !p)}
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

              <div className="space-y-1.5">
                <Label htmlFor="sa-confirm-password">Confirm Password</Label>
                <div className="relative">
                  <Input
                    id="sa-confirm-password"
                    type={showConfirmPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter new password"
                    className="pr-10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((p) => !p)}
                    aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground hover:text-foreground"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              {/* Password Strength Indicator */}
              <div className="rounded-lg border border-border bg-card-2 p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">Password Strength</span>
                  <span className="font-semibold text-primary">
                    {strength.metCount}/5 requirements
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${(strength.metCount / 5) * 100}%` }}
                  />
                </div>
                <ul className="grid grid-cols-1 gap-1 text-[11px] sm:grid-cols-2">
                  {strength.checks.map((c) => (
                    <li
                      key={c.label}
                      className={
                        c.met ? "text-emerald-700 font-medium" : "text-muted-foreground"
                      }
                    >
                      {c.met ? "✓" : "•"} {c.label}
                    </li>
                  ))}
                </ul>
              </div>

              <Button
                type="submit"
                disabled={loading || !strength.valid || password !== confirmPassword}
                className="h-10 w-full bg-primary font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                <KeyRound className="mr-2 h-4 w-4" />
                {loading ? "Updating Password..." : "Reset Password"}
              </Button>
            </form>
          )}

          {step === "done" && (
            <div className="flex flex-col items-center gap-4 py-2 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <p className="text-sm text-muted-foreground">
                Your Super Admin password has been updated. Sign in with your new password and authenticator code.
              </p>
              <Link href="/super-admin/login?reset=success" className="w-full">
                <Button className="h-10 w-full bg-primary font-semibold text-primary-foreground hover:bg-primary-hover">
                  Continue to Super Admin Login
                </Button>
              </Link>
            </div>
          )}

          <Link
            href="/super-admin/login"
            className="mt-6 flex items-center justify-center gap-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Super Admin Login
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
