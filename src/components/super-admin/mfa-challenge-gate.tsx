"use client";

import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function MfaChallengeGate() {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setVerifying(true);
    try {
      const supabase = createClient();
      const { data: factors, error: listErr } = await supabase.auth.mfa.listFactors();
      if (listErr) {
        setError(listErr.message);
        setVerifying(false);
        return;
      }

      const totp = factors.totp.find((f) => f.status === "verified");
      if (!totp) {
        setError("No verified TOTP factor found. Enroll MFA first.");
        setVerifying(false);
        return;
      }

      const { data: challenge, error: chErr } = await supabase.auth.mfa.challenge({
        factorId: totp.id,
      });
      if (chErr || !challenge) {
        setError(chErr?.message ?? "Failed to create MFA challenge.");
        setVerifying(false);
        return;
      }

      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId: totp.id,
        challengeId: challenge.id,
        code: code.trim(),
      });
      if (verErr) {
        setError(verErr.message);
        setVerifying(false);
        return;
      }

      window.location.reload();
    } catch {
      setError("Network error during MFA verification.");
      setVerifying(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-sm">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-primary-soft text-primary">
          <ShieldCheck className="h-6 w-6" />
        </div>
        <h1 className="text-center text-lg font-semibold text-foreground">
          MFA Verification Required
        </h1>
        <p className="mt-1 text-center text-sm text-muted-foreground">
          Enter the 6-digit code from your authenticator app to unlock the NEDVIXCRM Control Center.
        </p>

        <form onSubmit={handleVerify} className="mt-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="sa-mfa-code">Authenticator Code</Label>
            <Input
              id="sa-mfa-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
            />
          </div>
          <Button
            type="submit"
            disabled={verifying}
            className="w-full bg-primary text-primary-foreground hover:bg-primary-hover"
          >
            {verifying ? "Verifying..." : "Verify MFA"}
          </Button>
        </form>
      </div>
    </div>
  );
}
