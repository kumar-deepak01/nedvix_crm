"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, KeyRound, Loader2 } from "lucide-react";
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

export default function ActivateOwnerPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = use(params);
  const [status, setStatus] = useState<"loading" | "ready" | "error" | "done">(
    "loading",
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [orgName, setOrgName] = useState<string>("");
  const [ownerName, setOwnerName] = useState<string>("");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/activate-owner/${encodeURIComponent(token)}`, {
      cache: "no-store",
    })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(body?.error || "Invalid or expired activation link.");
          setStatus("error");
          return;
        }
        setOrgName(body.organizationName ?? "NEDVIXCRM Organization");
        setOwnerName(body.ownerFullName ?? "");
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError("Unable to verify activation link.");
          setStatus("error");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (password !== confirmPassword) {
      setSubmitError("Passwords do not match.");
      return;
    }
    if (password.length < 6) {
      setSubmitError("Password must be at least 6 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/activate-owner/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setSubmitError(body?.error || "Activation failed.");
        setSubmitting(false);
        return;
      }
      setStatus("done");
    } catch {
      setSubmitError("Network error during activation.");
    } finally {
      setSubmitting(false);
    }
  };

  if (status === "loading") {
    return (
      <Card className="w-full max-w-md border-border bg-card">
        <CardContent className="flex flex-col items-center gap-3 py-12">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">
            Verifying activation link...
          </p>
        </CardContent>
      </Card>
    );
  }

  if (status === "error") {
    return (
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-600">
            <AlertCircle className="h-6 w-6" />
          </div>
          <CardTitle className="text-xl text-foreground">
            Activation Unavailable
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {loadError}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/login">
            <Button variant="outline" className="w-full">
              Go to Sign In
            </Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  if (status === "done") {
    return (
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600">
            <CheckCircle2 className="h-6 w-6" />
          </div>
          <CardTitle className="text-xl text-foreground">
            Account Activated
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            Your password is set for <strong>{orgName}</strong>. You can now sign in to NEDVIXCRM.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/login">
            <Button className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary-hover">
              Sign in to NEDVIXCRM
            </Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-md border-border bg-card">
      <CardHeader className="items-center text-center">
        <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary-soft text-primary">
          <KeyRound className="h-6 w-6" />
        </div>
        <CardTitle className="text-xl text-foreground">
          Activate {orgName}
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          {ownerName
            ? `Welcome, ${ownerName}. Verify your owner email and set your password.`
            : "Verify your owner email and set your password to activate your CRM."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {submitError && (
            <div className="rounded-lg border border-red-500/30 bg-red-50 px-4 py-3 text-sm text-red-600">
              {submitError}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="act-email">Owner Email Address</Label>
            <Input
              id="act-email"
              type="email"
              placeholder="owner@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="act-password">New Password</Label>
            <Input
              id="act-password"
              type="password"
              placeholder="At least 6 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="act-confirm">Confirm Password</Label>
            <Input
              id="act-confirm"
              type="password"
              placeholder="Repeat password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
            />
          </div>

          <Button
            type="submit"
            disabled={submitting}
            className="mt-2 h-10 w-full bg-primary text-primary-foreground hover:bg-primary-hover"
          >
            {submitting ? "Activating..." : "Activate Account"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
