"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface TotpFactor {
  id: string;
  friendly_name?: string;
  status: string;
}

export function MfaEnrollmentCard() {
  const [factors, setFactors] = useState<TotpFactor[]>([]);
  const [loading, setLoading] = useState(true);
  const [enrolling, setEnrolling] = useState<{
    factorId: string;
    qrCode: string;
    secret: string;
  } | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [busy, setBusy] = useState(false);

  const loadFactors = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await createClient().auth.mfa.listFactors();
      setFactors((data?.totp ?? []) as TotpFactor[]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFactors();
  }, [loadFactors]);

  const startEnroll = async () => {
    setBusy(true);
    try {
      const { data, error } = await createClient().auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "NEDVIXCRM Control Center",
      });
      if (error || !data) {
        toast.error(error?.message ?? "Failed to start MFA enrollment.");
        return;
      }
      setEnrolling({
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
      });
    } finally {
      setBusy(false);
    }
  };

  const confirmEnroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrolling) return;
    setBusy(true);
    try {
      const supabase = createClient();
      const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({
        factorId: enrolling.factorId,
      });
      if (chErr || !ch) {
        toast.error(chErr?.message ?? "Failed to challenge factor.");
        return;
      }
      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId: enrolling.factorId,
        challengeId: ch.id,
        code: verifyCode.trim(),
      });
      if (verErr) {
        toast.error(verErr.message);
        return;
      }
      toast.success("MFA enabled for your Control Center account.");
      setEnrolling(null);
      setVerifyCode("");
      await loadFactors();
    } finally {
      setBusy(false);
    }
  };

  const unenroll = async (factorId: string) => {
    setBusy(true);
    try {
      const { error } = await createClient().auth.mfa.unenroll({ factorId });
      if (error) {
        toast.error(error.message);
        return;
      }
      toast.success("MFA factor removed.");
      await loadFactors();
    } finally {
      setBusy(false);
    }
  };

  const verifiedFactors = factors.filter((f) => f.status === "verified");

  return (
    <div className="rounded-xl border border-border bg-card p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <KeyRound className="h-5 w-5 text-primary" />
          <div>
            <h3 className="text-base font-semibold text-foreground">
              Multi-Factor Authentication (TOTP)
            </h3>
            <p className="text-xs text-muted-foreground">
              Enroll an authenticator app to satisfy AAL2 requirements.
            </p>
          </div>
        </div>
        {!enrolling && verifiedFactors.length === 0 && !loading && (
          <Button
            size="sm"
            disabled={busy}
            onClick={startEnroll}
            className="bg-primary text-primary-foreground hover:bg-primary-hover"
          >
            Enroll Authenticator
          </Button>
        )}
      </div>

      {loading ? (
        <div className="h-12 animate-pulse rounded-lg bg-muted" />
      ) : verifiedFactors.length > 0 ? (
        <div className="space-y-2">
          {verifiedFactors.map((f) => (
            <div
              key={f.id}
              className="flex items-center justify-between rounded-lg border border-border bg-card-2 px-4 py-3 text-sm"
            >
              <span className="flex items-center gap-2 font-medium text-foreground">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                {f.friendly_name || "Authenticator App"} (Verified)
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => unenroll(f.id)}
              >
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                Remove
              </Button>
            </div>
          ))}
        </div>
      ) : enrolling ? (
        <form onSubmit={confirmEnroll} className="space-y-4 rounded-lg border border-border bg-card-2 p-4">
          <p className="text-xs text-muted-foreground">
            Scan this QR code with your authenticator app (or enter the secret manually), then enter the 6-digit verification code.
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={enrolling.qrCode}
            alt="TOTP QR Code"
            className="h-40 w-40 rounded-lg border border-border bg-white p-2"
          />
          <div className="font-mono text-xs text-muted-foreground">
            Secret: <span className="text-foreground">{enrolling.secret}</span>
          </div>
          <div className="max-w-xs space-y-1.5">
            <Label htmlFor="mfa-enroll-code">Verification Code</Label>
            <Input
              id="mfa-enroll-code"
              inputMode="numeric"
              placeholder="123456"
              value={verifyCode}
              onChange={(e) => setVerifyCode(e.target.value)}
              required
            />
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setEnrolling(null)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={busy}
              className="bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              {busy ? "Verifying..." : "Verify & Enable"}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">
          No TOTP authenticator is currently enrolled on your account.
        </p>
      )}
    </div>
  );
}
