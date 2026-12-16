"use client";

// ============================================================
// /reset-password — the form the password-reset email leads to.
//
// The emailed link lands on /auth/callback, which exchanges it for a
// session and 303s here. So on arrival the visitor either has a
// recovery session (show the form) or doesn't (the link was spent,
// expired, or opened in a browser without the PKCE verifier cookie —
// say so, with a way to request a new one).
//
// Supports both ordinary CRM users and platform administrators
// (who do not have a client profile/account and must return to
// /super-admin/login with mandatory MFA verification).
// ============================================================

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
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
import {
  CheckCircle,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  MailX,
} from "lucide-react";

type Status = "checking" | "ready" | "expired" | "done";

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordForm />
    </Suspense>
  );
}

function ResetPasswordForm() {
  const t = useTranslations("ResetPasswordPage");
  const searchParams = useSearchParams();
  const isSuperAdminSource = searchParams.get("source") === "super-admin";
  const linkError = searchParams.get("error");
  const supabase = createClient();

  const [status, setStatus] = useState<Status>(
    linkError ? "expired" : "checking",
  );
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(isSuperAdminSource);

  useEffect(() => {
    if (linkError) {
      return;
    }

    let cancelled = false;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (cancelled) return;
      if (
        (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN") &&
        session?.user
      ) {
        setStatus("ready");
      }
    });

    supabase.auth.getUser().then(({ data: { user } }) => {
      if (cancelled) return;
      if (user) {
        setStatus("ready");
      } else {
        // Give any hash/recovery listener a brief tick before marking expired
        setTimeout(() => {
          if (!cancelled) {
            setStatus((prev) => (prev === "checking" ? "expired" : prev));
          }
        }, 300);
      }
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [supabase, linkError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setError(t("passwordsMismatch"));
      return;
    }
    if (password.length < 6) {
      setError(t("passwordTooShort"));
      return;
    }

    setSaving(true);
    const { error: updErr } = await supabase.auth.updateUser({ password });

    if (updErr) {
      setSaving(false);
      setError(updErr.message);
      return;
    }

    // Detect if the authenticated recovery user is an active platform admin
    // (works even if ?source=super-admin was stripped by a custom template).
    let adminDetected = isSuperAdminSource;
    if (!adminDetected) {
      try {
        const res = await fetch("/api/super-admin/login-check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "verify" }),
        });
        if (res.ok) adminDetected = true;
      } catch {
        // Ignore network errors and use source hint
      }
    }

    setIsPlatformAdmin(adminDetected);
    setSaving(false);

    if (adminDetected) {
      // Clear the aal1 recovery session so the admin signs in cleanly with
      // their new password + mandatory MFA (aal2) at /super-admin/login.
      await supabase.auth.signOut().catch(() => {});
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- deliberate full reload after clearing recovery session
      window.location.href = "/super-admin/login?reset=success";
      return;
    }

    setStatus("done");
  };

  const forgotHref = isSuperAdminSource
    ? "/forgot-password?source=super-admin"
    : "/forgot-password";
  const loginHref = isSuperAdminSource ? "/super-admin/login" : "/login";

  if (status === "checking") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("checking")}
        </div>
      </div>
    );
  }

  if (status === "expired") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <Card className="w-full max-w-md border-border bg-card">
          <CardHeader className="items-center text-center">
            <BrandLogo size="lg" className="mb-2" />
            <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/10">
              <MailX className="h-6 w-6 text-amber-500" />
            </div>
            <CardTitle className="text-xl text-foreground">
              {t("expiredTitle")}
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              {t("expiredDesc")}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Link href={forgotHref}>
              <Button className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90">
                {t("requestNewLink")}
              </Button>
            </Link>
            <Link href={loginHref}>
              <Button
                variant="outline"
                className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {isSuperAdminSource ? "Back to Super Admin Login" : t("backToSignIn")}
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (status === "done") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <Card className="w-full max-w-md border-border bg-card">
          <CardHeader className="items-center text-center">
            <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
              <CheckCircle className="h-6 w-6 text-primary" />
            </div>
            <CardTitle className="text-xl text-foreground">
              {t("successTitle")}
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              {t("successDesc")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90"
              onClick={() => {
                window.location.href = isPlatformAdmin
                  ? "/super-admin/login?reset=success"
                  : "/dashboard";
              }}
            >
              {isPlatformAdmin ? "Continue to Super Admin Login" : t("continueToDashboard")}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <BrandLogo size="lg" className="mb-2" />
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <KeyRound className="h-6 w-6 text-primary" />
          </div>
          <CardTitle className="text-xl text-foreground">{t("title")}</CardTitle>
          <CardDescription className="text-muted-foreground">
            {t("desc")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            {error && (
              <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-500">
                {error}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Label htmlFor="password" className="text-muted-foreground">
                {t("passwordLabel")}
              </Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder={t("passwordPlaceholder")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="border-border bg-muted pr-10 text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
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

            <div className="flex flex-col gap-2">
              <Label htmlFor="confirmPassword" className="text-muted-foreground">
                {t("confirmPasswordLabel")}
              </Label>
              <div className="relative">
                <Input
                  id="confirmPassword"
                  type={showConfirmPassword ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder={t("confirmPasswordPlaceholder")}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  className="border-border bg-muted pr-10 text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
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

            <Button
              type="submit"
              disabled={saving}
              className="mt-2 h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {saving ? t("saving") : t("submit")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
