"use client";

import { useState } from "react";
import Link from "next/link";
import { Building2, Check, CheckCircle2, Copy, KeyRound, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReauthDialog } from "@/components/super-admin/reauth-dialog";
import { CRM_MODULES, type CrmModuleId } from "@/lib/platform/modules";

export default function SuperAdminCreateAccountPage() {
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    typeof crypto !== "undefined" ? crypto.randomUUID() : String(Date.now()),
  );

  // Organization Info
  const [name, setName] = useState("");
  const [businessCategory, setBusinessCategory] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [website, setWebsite] = useState("");
  const [businessAddress, setBusinessAddress] = useState("");
  const [internalNotes, setInternalNotes] = useState("");

  // Owner Info
  const [ownerFullName, setOwnerFullName] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPhone, setOwnerPhone] = useState("");

  // Account Configuration
  const [planLabel, setPlanLabel] = useState("");
  const [activatedAt, setActivatedAt] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [expiresAt, setExpiresAt] = useState("");
  const [lockedModules, setLockedModules] = useState<CrmModuleId[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [result, setResult] = useState<{
    accountId: string;
    activationUrl: string;
    expiresAt: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const submitForm = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/super-admin/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          businessCategory,
          contactEmail,
          contactPhone,
          website,
          businessAddress,
          internalNotes,
          ownerFullName,
          ownerEmail,
          ownerPhone,
          planLabel,
          activatedAt,
          expiresAt: expiresAt || null,
          idempotencyKey,
          lockedModules,
        }),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 403 && body?.code === "RECENT_AUTH_REQUIRED") {
        setReauthOpen(true);
        setSubmitting(false);
        return;
      }
      if (!res.ok) {
        setError(body?.error || "Failed to create organization account.");
        setSubmitting(false);
        return;
      }
      setResult({
        accountId: body.accountId,
        activationUrl: body.activationUrl,
        expiresAt: body.expiresAt,
      });
      toast.success("Organization provisioned. Share the owner activation link.");
    } catch {
      setError("Network error while creating organization.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitForm();
  };

  const copyActivationUrl = async () => {
    if (!result?.activationUrl) return;
    await navigator.clipboard.writeText(result.activationUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const resetForAnother = () => {
    setResult(null);
    setName("");
    setBusinessCategory("");
    setContactEmail("");
    setContactPhone("");
    setWebsite("");
    setBusinessAddress("");
    setInternalNotes("");
    setOwnerFullName("");
    setOwnerEmail("");
    setOwnerPhone("");
    setPlanLabel("");
    setExpiresAt("");
    setIdempotencyKey(crypto.randomUUID());
  };

  if (result) {
    return (
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="rounded-xl border border-border bg-card p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-foreground">
                Organization Provisioned
              </h2>
              <p className="text-sm text-muted-foreground">
                Share this one-time activation link with <strong className="text-foreground">{ownerEmail}</strong> so they can set their password.
              </p>
            </div>
          </div>

          <div className="mt-6 space-y-2">
            <Label>Owner Activation Link (expires in 7 days)</Label>
            <div className="flex items-center gap-2">
              <Input value={result.activationUrl} readOnly className="font-mono text-xs" />
              <Button
                type="button"
                onClick={copyActivationUrl}
                className="shrink-0 bg-primary text-primary-foreground hover:bg-primary-hover"
              >
                {copied ? (
                  <>
                    <Check className="mr-1.5 h-4 w-4" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="mr-1.5 h-4 w-4" /> Copy
                  </>
                )}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              For security, this raw activation link is shown only once and is not stored in plaintext.
            </p>
          </div>

          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/super-admin/organizations">
              <Button variant="outline">View Organizations</Button>
            </Link>
            <Button
              type="button"
              onClick={resetForAnother}
              className="bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              Create Another Organization
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">
            Create Organization Account
          </h2>
          <p className="text-sm text-muted-foreground">
            Provision a new NEDVIXCRM client organization and generate a secure owner activation link.
          </p>
        </div>
        <Link href="/super-admin/organizations">
          <Button variant="outline" size="sm">
            Back to Organizations
          </Button>
        </Link>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {error && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        )}

        {/* Section 1: Organization Information */}
        <section className="rounded-xl border border-border bg-card p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Building2 className="h-4 w-4 text-primary" />
            Organization Information
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="org-name">Organization Name *</Label>
              <Input
                id="org-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Acme Coaching Institute"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-category">Business Category *</Label>
              <Input
                id="org-category"
                value={businessCategory}
                onChange={(e) => setBusinessCategory(e.target.value)}
                placeholder="Education / Clinic / Real Estate"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-email">Contact Email *</Label>
              <Input
                id="org-email"
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="contact@acme.com"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-phone">Phone Number *</Label>
              <Input
                id="org-phone"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="+91 9876543210"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-website">Website (optional)</Label>
              <Input
                id="org-website"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://acme.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-address">Business Address (optional)</Label>
              <Input
                id="org-address"
                value={businessAddress}
                onChange={(e) => setBusinessAddress(e.target.value)}
                placeholder="Navi Mumbai, Maharashtra"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="org-notes">Internal Notes (optional)</Label>
            <textarea
              id="org-notes"
              rows={2}
              value={internalNotes}
              onChange={(e) => setInternalNotes(e.target.value)}
              placeholder="Internal onboarding notes (not visible to client)..."
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground"
            />
          </div>
        </section>

        {/* Section 2: Owner Information */}
        <section className="rounded-xl border border-border bg-card p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <UserCheck className="h-4 w-4 text-primary" />
            Organization Owner Information
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="owner-name">Full Name *</Label>
              <Input
                id="owner-name"
                value={ownerFullName}
                onChange={(e) => setOwnerFullName(e.target.value)}
                placeholder="Rahul Sharma"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="owner-email">Owner Email *</Label>
              <Input
                id="owner-email"
                type="email"
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
                placeholder="rahul@acme.com"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="owner-phone">Owner Phone (optional)</Label>
              <Input
                id="owner-phone"
                value={ownerPhone}
                onChange={(e) => setOwnerPhone(e.target.value)}
                placeholder="+91 9876543210"
              />
            </div>
          </div>
        </section>

        {/* Section 3: Account Configuration */}
        <section className="rounded-xl border border-border bg-card p-6 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <KeyRound className="h-4 w-4 text-primary" />
            Account Configuration
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="plan-label">Internal Plan Label (optional)</Label>
              <Input
                id="plan-label"
                value={planLabel}
                onChange={(e) => setPlanLabel(e.target.value)}
                placeholder="Growth / Enterprise"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="activated-at">Activation Date</Label>
              <Input
                id="activated-at"
                type="date"
                value={activatedAt}
                onChange={(e) => setActivatedAt(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="expires-at">Expiry Date (optional)</Label>
              <Input
                id="expires-at"
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-2 pt-2">
            <Label>Initial Enabled Modules</Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {CRM_MODULES.map((mod) => {
                const enabled = !lockedModules.includes(mod.id);
                return (
                  <label
                    key={mod.id}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-card-2 px-3 py-2 text-xs text-foreground"
                  >
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={() =>
                        setLockedModules((prev) =>
                          prev.includes(mod.id)
                            ? prev.filter((m) => m !== mod.id)
                            : [...prev, mod.id],
                        )
                      }
                      className="accent-primary"
                    />
                    <span>{mod.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Suspension and expiry enforcement will be enabled in Phase SA4.
          </p>
        </section>

        <div className="flex justify-end gap-3">
          <Button
            type="submit"
            disabled={submitting}
            className="bg-primary text-primary-foreground hover:bg-primary-hover"
          >
            {submitting ? "Provisioning..." : "Create Organization & Activation Link"}
          </Button>
        </div>
      </form>

      <ReauthDialog
        open={reauthOpen}
        onOpenChange={setReauthOpen}
        onSuccess={() => void submitForm()}
      />
    </div>
  );
}
