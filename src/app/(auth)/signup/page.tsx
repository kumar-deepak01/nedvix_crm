"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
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
import { AlertCircle, CheckCircle, Lock, MessageCircle, UsersRound } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";

const DEMO_WHATSAPP_URL =
  "https://wa.me/917294048814?text=" +
  encodeURIComponent(
    "Hello NEDVIXCRM Team, I would like to book a demo of your Fully Automated CRM for my business. Please share more details and available demo timings. Thank you!",
  );

export default function SignupPage() {
  return (
    <Suspense fallback={null}>
      <SignupPageInner />
    </Suspense>
  );
}

function SignupPageInner() {
  const searchParams = useSearchParams();
  const inviteToken = searchParams.get("invite");
  const t = useTranslations("SignupPage");

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  const [inviteStatus, setInviteStatus] = useState<
    "none" | "checking" | "valid" | "invalid"
  >(inviteToken ? "checking" : "none");
  const [inviteAccountName, setInviteAccountName] = useState<string | null>(null);

  useEffect(() => {
    if (!inviteToken) {
      setInviteStatus("none");
      return;
    }
    let cancelled = false;
    setInviteStatus("checking");
    fetch(`/api/invitations/${encodeURIComponent(inviteToken)}/peek`, {
      cache: "no-store",
    })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (res.ok && body?.account_name) {
          setInviteAccountName(body.account_name as string);
          setInviteStatus("valid");
        } else {
          setInviteStatus("invalid");
        }
      })
      .catch(() => {
        if (!cancelled) setInviteStatus("invalid");
      });
    return () => {
      cancelled = true;
    };
  }, [inviteToken]);

  // Public self-registration is disabled: only valid team invitations may register.
  if (!inviteToken || inviteStatus === "none") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <Card className="w-full max-w-md border-border bg-card">
          <CardHeader className="items-center text-center">
            <BrandLogo size="lg" className="mb-2" />
            <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-primary-soft text-primary">
              <Lock className="h-5 w-5" />
            </div>
            <CardTitle className="text-xl text-foreground">
              Invitation-Only Access
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              Public self-registration is disabled. New NEDVIXCRM organizations are provisioned directly by the NEDVIXCRM team.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <a
              href={DEMO_WHATSAPP_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Button className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90">
                <MessageCircle className="mr-2 h-4 w-4" />
                Book Fully Automated CRM Demo
              </Button>
            </a>
            <Link href="/login">
              <Button
                variant="outline"
                className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {t("backToSignIn")}
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (inviteStatus === "invalid") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <Card className="w-full max-w-md border-border bg-card">
          <CardHeader className="items-center text-center">
            <BrandLogo size="lg" className="mb-2" />
            <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-red-50 text-red-600">
              <AlertCircle className="h-5 w-5" />
            </div>
            <CardTitle className="text-xl text-foreground">
              Invalid or Expired Invitation
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              This invitation link is invalid, expired, or has already been used. Request a new invitation from your organization administrator.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link href="/login">
              <Button
                variant="outline"
                className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {t("backToSignIn")}
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const handleInvitedSignup = async (e: React.FormEvent) => {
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

    setLoading(true);
    try {
      const res = await fetch(
        `/api/invitations/${encodeURIComponent(inviteToken)}/signup`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fullName, email, password }),
        },
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error || "Could not complete invitation registration.");
        setLoading(false);
        return;
      }

      if (body?.requiresEmailVerification) {
        setSuccess(true);
        return;
      }

      // Sign in immediately if verification was already completed.
      const supabase = createClient();
      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (!signInErr) {
        window.location.href = "/dashboard";
        return;
      }

      setSuccess(true);
    } catch {
      setError("Network error while creating your invited account.");
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <Card className="w-full max-w-md border-border bg-card">
          <CardHeader className="items-center text-center">
            <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
              <CheckCircle className="h-6 w-6 text-primary" />
            </div>
            <CardTitle className="text-xl text-foreground">
              Account Created
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              You have joined {inviteAccountName || "your team"}. Sign in to open the CRM.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link href="/login">
              <Button className="w-full bg-primary text-primary-foreground hover:bg-primary/90">
                {t("signIn")}
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <UsersRound className="h-6 w-6 text-primary" />
          </div>
          <CardTitle className="text-xl text-foreground">
            {t("titleJoin")}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {inviteAccountName
              ? `Create your account to join ${inviteAccountName}.`
              : t("descJoin")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleInvitedSignup} className="flex flex-col gap-4">
            {error && (
              <div className="rounded-lg border border-red-500/30 bg-red-50 px-4 py-3 text-sm text-red-600">
                {error}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Label htmlFor="fullName" className="text-muted-foreground">
                {t("fullNameLabel")}
              </Label>
              <Input
                id="fullName"
                type="text"
                placeholder={t("fullNamePlaceholder")}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="email" className="text-muted-foreground">
                {t("emailLabel")}
              </Label>
              <Input
                id="email"
                type="email"
                placeholder={t("emailPlaceholder")}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="password" className="text-muted-foreground">
                {t("passwordLabel")}
              </Label>
              <Input
                id="password"
                type="password"
                placeholder={t("passwordPlaceholder")}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="confirmPassword" className="text-muted-foreground">
                {t("confirmPasswordLabel")}
              </Label>
              <Input
                id="confirmPassword"
                type="password"
                placeholder={t("confirmPasswordPlaceholder")}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <Button
              type="submit"
              disabled={loading || inviteStatus === "checking"}
              className="mt-2 h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {loading ? t("creating") : t("submit")}
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            {t("haveAccount")}{" "}
            <Link
              href={`/login?invite=${encodeURIComponent(inviteToken)}`}
              className="text-primary hover:text-primary/80"
            >
              {t("signIn")}
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
