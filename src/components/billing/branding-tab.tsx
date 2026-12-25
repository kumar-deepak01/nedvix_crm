"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type {
  ApprovedDocumentTemplate,
  BillingSettings,
  BrandingSnapshot,
  DocumentTemplateStyle,
  MonthlyProrationPolicy,
  PayrollCycleType,
} from "@/lib/billing/types";

export function BrandingTab({
  accountName,
  initialSettings,
  canEdit,
  onSaved,
}: {
  accountName: string;
  initialSettings: BillingSettings;
  initialBranding?: BrandingSnapshot;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const [useCrmBranding, setUseCrmBranding] = useState(
    initialSettings.use_crm_branding,
  );
  const [businessName, setBusinessName] = useState(
    initialSettings.business_name ?? accountName,
  );
  const [logoUrl, setLogoUrl] = useState(initialSettings.logo_url ?? "");
  const [signatureUrl, setSignatureUrl] = useState(
    initialSettings.authorized_signature_url ?? "",
  );
  const [stampUrl, setStampUrl] = useState(
    initialSettings.company_stamp_url ?? "",
  );
  const [uploadingKind, setUploadingKind] = useState<string | null>(null);
  const [address, setAddress] = useState(initialSettings.address ?? "");
  const [phone, setPhone] = useState(initialSettings.phone ?? "");
  const [email, setEmail] = useState(initialSettings.email ?? "");
  const [website, setWebsite] = useState(initialSettings.website ?? "");
  const [gstin, setGstin] = useState(initialSettings.gstin ?? "");
  const [pan, setPan] = useState(initialSettings.pan ?? "");
  const [invoicePrefix, setInvoicePrefix] = useState(
    initialSettings.invoice_prefix || "INV-",
  );
  const [slipPrefix, setSlipPrefix] = useState(
    initialSettings.salary_slip_prefix || "SAL-",
  );
  const [defaultCurrency, setDefaultCurrency] = useState(
    initialSettings.default_currency || "INR",
  );
  const [upiId, setUpiId] = useState(initialSettings.upi_id ?? "");
  const [footerMessage, setFooterMessage] = useState(
    initialSettings.footer_message ?? "",
  );
  const [accentColor, setAccentColor] = useState(
    initialSettings.accent_color || "#f97316",
  );
  const [templateStyle, setTemplateStyle] = useState<DocumentTemplateStyle>(
    initialSettings.template_style || "modern",
  );
  const [gstEnabled, setGstEnabled] = useState(initialSettings.gst_enabled);
  const [autoSendWhatsApp, setAutoSendWhatsApp] = useState(
    initialSettings.auto_send_salary_slip_whatsapp ?? false,
  );
  const [slipTemplateName, setSlipTemplateName] = useState(
    initialSettings.salary_slip_template_name ?? "",
  );
  const [templateSearch, setTemplateSearch] = useState("");
  const [approvedTemplates, setApprovedTemplates] = useState<
    ApprovedDocumentTemplate[]
  >([]);
  const [prorationPolicy, setProrationPolicy] = useState<MonthlyProrationPolicy>(
    initialSettings.monthly_proration_policy ?? "calendar_days",
  );
  const [payrollCycleType, setPayrollCycleType] = useState<PayrollCycleType>(
    initialSettings.payroll_cycle_type ?? "monthly",
  );
  const [payrollCycleAnchorDate, setPayrollCycleAnchorDate] = useState(
    initialSettings.payroll_cycle_anchor_date ?? "",
  );
  const [payrollPaymentDayOffset, setPayrollPaymentDayOffset] = useState(
    String(initialSettings.payroll_payment_day_offset ?? 0),
  );

  // Razorpay & RazorpayX state
  const [rzpActive, setRzpActive] = useState(false);
  const [rzpKeyId, setRzpKeyId] = useState("");
  const [rzpKeySecret, setRzpKeySecret] = useState("");
  const [rzpWebhookSecret, setRzpWebhookSecret] = useState("");
  const [rzpHasSecret, setRzpHasSecret] = useState(false);
  const [rzpHasWebhookSecret, setRzpHasWebhookSecret] = useState(false);
  const [rzpXEnabled, setRzpXEnabled] = useState(false);
  const [rzpXAccount, setRzpXAccount] = useState("");
  const [rzpXKeyId, setRzpXKeyId] = useState("");
  const [rzpXKeySecret, setRzpXKeySecret] = useState("");
  const [rzpXWebhookSecret, setRzpXWebhookSecret] = useState("");
  const [rzpXHasSecret, setRzpXHasSecret] = useState(false);
  const [savingRzp, setSavingRzp] = useState(false);

  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void fetch("/api/billing/templates", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.templates)) {
          setApprovedTemplates(d.templates as ApprovedDocumentTemplate[]);
        }
      })
      .catch(() => undefined);

    if (!canEdit) return;
    void fetch("/api/billing/razorpay/config", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (d?.config) {
          setRzpActive(Boolean(d.config.is_active));
          setRzpKeyId(d.config.key_id ?? "");
          setRzpHasSecret(Boolean(d.config.has_key_secret));
          setRzpHasWebhookSecret(Boolean(d.config.has_webhook_secret));
          setRzpXEnabled(Boolean(d.config.razorpayx_enabled));
          setRzpXAccount(d.config.razorpayx_account_number ?? "");
          setRzpXKeyId(d.config.razorpayx_key_id ?? "");
          setRzpXHasSecret(Boolean(d.config.has_razorpayx_key_secret));
        }
      })
      .catch(() => undefined);
  }, [canEdit]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/billing/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          use_crm_branding: useCrmBranding,
          business_name: businessName.trim() || null,
          logo_url: logoUrl.trim() || null,
          authorized_signature_url: signatureUrl.trim() || null,
          company_stamp_url: stampUrl.trim() || null,
          address: address.trim() || null,
          phone: phone.trim() || null,
          email: email.trim() || null,
          website: website.trim() || null,
          gstin: gstin.trim() || null,
          pan: pan.trim() || null,
          invoice_prefix: invoicePrefix.trim() || "INV-",
          salary_slip_prefix: slipPrefix.trim() || "SAL-",
          default_currency: defaultCurrency.toUpperCase(),
          upi_id: upiId.trim() || null,
          footer_message: footerMessage.trim() || null,
          accent_color: accentColor,
          template_style: templateStyle,
          gst_enabled: gstEnabled,
          auto_send_salary_slip_whatsapp: autoSendWhatsApp,
          salary_slip_template_name: slipTemplateName.trim() || null,
          monthly_proration_policy: prorationPolicy,
          payroll_cycle_type: payrollCycleType,
          payroll_cycle_anchor_date: payrollCycleAnchorDate.trim() || null,
          payroll_payment_day_offset: Math.max(
            0,
            Math.min(31, Number(payrollPaymentDayOffset) || 0),
          ),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to save branding");
      toast.success("Document branding saved.");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save branding");
    } finally {
      setSaving(false);
    }
  }

  async function handleAssetUpload(
    kind: "logo" | "signature" | "stamp",
    file: File | null,
  ) {
    if (!file || !canEdit) return;
    setUploadingKind(kind);
    try {
      const fd = new FormData();
      fd.append("kind", kind);
      fd.append("file", file);
      const res = await fetch("/api/billing/assets", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok || !json.url) {
        throw new Error(json.error || "Upload failed");
      }
      if (kind === "logo") setLogoUrl(json.url);
      if (kind === "signature") setSignatureUrl(json.url);
      if (kind === "stamp") setStampUrl(json.url);
      toast.success("Image uploaded. Click Save Branding Settings to apply.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploadingKind(null);
    }
  }

  return (
    <form
      onSubmit={handleSave}
      className="rounded-xl border border-border bg-card p-6 space-y-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h3 className="text-base font-semibold text-foreground">
            Document Branding &amp; Templates
          </h3>
          <p className="text-xs text-muted-foreground">
            Automatically defaults to your CRM organization name ({accountName}
            ). Changes apply to future documents only.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            checked={!useCrmBranding}
            disabled={!canEdit}
            onCheckedChange={(custom) => setUseCrmBranding(!custom)}
          />
          <span className="text-xs font-medium">Custom document branding</span>
        </div>
      </div>

      {/* Template Selector */}
      <div className="space-y-2">
        <Label className="text-xs font-semibold">Document Template</Label>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(["modern", "classic", "minimal"] as const).map((tpl) => (
            <button
              key={tpl}
              type="button"
              disabled={!canEdit}
              onClick={() => setTemplateStyle(tpl)}
              className={`rounded-lg border p-3 text-left transition-colors ${
                templateStyle === tpl
                  ? "border-primary bg-primary/5"
                  : "border-border hover:bg-muted/40"
              }`}
            >
              <div
                className="h-1.5 w-12 rounded-full mb-2"
                style={{
                  backgroundColor: tpl === "minimal" ? "#64748b" : accentColor,
                }}
              />
              <p className="text-sm font-semibold capitalize">{tpl}</p>
              <p className="text-[11px] text-muted-foreground">
                {tpl === "modern"
                  ? "Top accent bar with crisp badges"
                  : tpl === "classic"
                    ? "Formal boxed header layout"
                    : "Clean monochrome typography"}
              </p>
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <div className="space-y-1">
          <Label className="text-xs">Business Display Name</Label>
          <Input
            disabled={useCrmBranding || !canEdit}
            value={useCrmBranding ? accountName : businessName}
            onChange={(e) => setBusinessName(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Logo (Upload or HTTPS URL)</Label>
          <div className="flex gap-2">
            <Input
              disabled={!canEdit}
              placeholder="https://..."
              value={logoUrl}
              onChange={(e) => setLogoUrl(e.target.value)}
            />
            {canEdit && (
              <label className="inline-flex h-9 shrink-0 cursor-pointer items-center rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-muted">
                {uploadingKind === "logo" ? "..." : "Upload"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) =>
                    void handleAssetUpload("logo", e.target.files?.[0] ?? null)
                  }
                />
              </label>
            )}
          </div>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Authorized Signature (Upload or URL)</Label>
          <div className="flex gap-2">
            <Input
              disabled={!canEdit}
              placeholder="https://..."
              value={signatureUrl}
              onChange={(e) => setSignatureUrl(e.target.value)}
            />
            {canEdit && (
              <label className="inline-flex h-9 shrink-0 cursor-pointer items-center rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-muted">
                {uploadingKind === "signature" ? "..." : "Upload"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) =>
                    void handleAssetUpload(
                      "signature",
                      e.target.files?.[0] ?? null,
                    )
                  }
                />
              </label>
            )}
          </div>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Company Stamp (Upload or URL)</Label>
          <div className="flex gap-2">
            <Input
              disabled={!canEdit}
              placeholder="https://..."
              value={stampUrl}
              onChange={(e) => setStampUrl(e.target.value)}
            />
            {canEdit && (
              <label className="inline-flex h-9 shrink-0 cursor-pointer items-center rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-muted">
                {uploadingKind === "stamp" ? "..." : "Upload"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) =>
                    void handleAssetUpload("stamp", e.target.files?.[0] ?? null)
                  }
                />
              </label>
            )}
          </div>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Accent Color</Label>
          <div className="flex gap-2">
            <Input
              type="color"
              disabled={!canEdit}
              value={accentColor}
              onChange={(e) => setAccentColor(e.target.value)}
              className="h-9 w-14 p-1"
            />
            <Input
              disabled={!canEdit}
              value={accentColor}
              onChange={(e) => setAccentColor(e.target.value)}
            />
          </div>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label className="text-xs">Business Address</Label>
          <Input
            disabled={!canEdit}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Phone</Label>
          <Input
            disabled={!canEdit}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Email</Label>
          <Input
            disabled={!canEdit}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Website</Label>
          <Input
            disabled={!canEdit}
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Default Currency</Label>
          <Input
            disabled={!canEdit}
            maxLength={3}
            value={defaultCurrency}
            onChange={(e) => setDefaultCurrency(e.target.value.toUpperCase())}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Invoice Prefix</Label>
          <Input
            disabled={!canEdit}
            value={invoicePrefix}
            onChange={(e) => setInvoicePrefix(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Salary Slip Prefix</Label>
          <Input
            disabled={!canEdit}
            value={slipPrefix}
            onChange={(e) => setSlipPrefix(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">UPI ID (Optional)</Label>
          <Input
            disabled={!canEdit}
            value={upiId}
            onChange={(e) => setUpiId(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">GSTIN (Optional)</Label>
          <Input
            disabled={!canEdit}
            value={gstin}
            onChange={(e) => setGstin(e.target.value.toUpperCase())}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">PAN (Optional)</Label>
          <Input
            disabled={!canEdit}
            value={pan}
            onChange={(e) => setPan(e.target.value.toUpperCase())}
          />
        </div>
        <div className="space-y-1 flex items-end pb-1">
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={gstEnabled}
              onChange={(e) => setGstEnabled(e.target.checked)}
            />
            <span>Enable GST breakdown by default</span>
          </label>
        </div>
        <div className="space-y-1 sm:col-span-3">
          <Label className="text-xs">Footer Message</Label>
          <Input
            disabled={!canEdit}
            placeholder="Thank you for your business!"
            value={footerMessage}
            onChange={(e) => setFooterMessage(e.target.value)}
          />
        </div>
      </div>

      {canEdit && (
        <div className="flex justify-end">
          <Button type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save Branding & Payroll Settings"}
          </Button>
        </div>
      )}

      {/* Payroll & WhatsApp Automation */}
      <div className="border-t border-border pt-6 space-y-4">
        <div>
          <h4 className="text-sm font-semibold text-foreground">
            Payroll &amp; WhatsApp Automation
          </h4>
          <p className="text-xs text-muted-foreground">
            Configure monthly proration and automatic WhatsApp salary slip delivery.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <p className="text-xs font-semibold text-foreground">
                Automatically send salary slip on final save
              </p>
              <p className="text-[11px] text-muted-foreground">
                Sends PDF to verified employees with WhatsApp consent. Drafts are never sent.
              </p>
            </div>
            <Switch
              checked={autoSendWhatsApp}
              disabled={!canEdit}
              onCheckedChange={setAutoSendWhatsApp}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Monthly Proration Policy</Label>
            <select
              disabled={!canEdit}
              value={prorationPolicy}
              onChange={(e) =>
                setProrationPolicy(e.target.value as MonthlyProrationPolicy)
              }
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
            >
              <option value="calendar_days">Actual Calendar Days (28/29/30/31)</option>
              <option value="fixed_30">Fixed 30-Day Month</option>
              <option value="working_days">Configured Working Days</option>
            </select>
          </div>
          <div className="sm:col-span-2 rounded-lg border border-border bg-muted/20 p-3 space-y-3">
            <div>
              <h5 className="text-xs font-semibold text-foreground">
                Payroll Cycle Configuration
              </h5>
              <p className="text-[11px] text-muted-foreground">
                Prefills default salary generation periods. You can still generate Up-to-Date or Custom Date Range slips anytime.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Payroll Cycle</Label>
                <select
                  disabled={!canEdit}
                  value={payrollCycleType}
                  onChange={(e) =>
                    setPayrollCycleType(e.target.value as PayrollCycleType)
                  }
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="monthly">Monthly</option>
                  <option value="weekly">Weekly</option>
                  <option value="biweekly_15">Every 15 days</option>
                  <option value="every_10_days">Every 10 days</option>
                  <option value="flexible">Flexible / Manual</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Cycle Anchor Date (Optional)</Label>
                <Input
                  type="date"
                  disabled={!canEdit}
                  value={payrollCycleAnchorDate}
                  onChange={(e) => setPayrollCycleAnchorDate(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Payment Day Offset (Days)</Label>
                <Input
                  type="number"
                  min={0}
                  max={31}
                  disabled={!canEdit}
                  value={payrollPaymentDayOffset}
                  onChange={(e) => setPayrollPaymentDayOffset(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>
            </div>
          </div>
          <div className="space-y-2 sm:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label className="text-xs">
                Approved WhatsApp Document Template (Optional — recommended outside 24h window)
              </Label>
              <span className="text-[11px] text-muted-foreground">
                Synced from Settings → Message Templates
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Input
                disabled={!canEdit}
                placeholder="Search approved document templates..."
                value={templateSearch}
                onChange={(e) => setTemplateSearch(e.target.value)}
                className="h-9 text-xs"
              />
              <select
                disabled={!canEdit}
                value={slipTemplateName}
                onChange={(e) => setSlipTemplateName(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="">
                  Direct PDF (no template — 24h session window only)
                </option>
                {approvedTemplates
                  .filter(
                    (tpl) =>
                      !templateSearch.trim() ||
                      tpl.name
                        .toLowerCase()
                        .includes(templateSearch.trim().toLowerCase()),
                  )
                  .map((tpl) => (
                    <option key={tpl.id} value={tpl.name}>
                      {tpl.name} ({tpl.language}) · APPROVED
                    </option>
                  ))}
              </select>
            </div>
            {slipTemplateName && (() => {
              const selected = approvedTemplates.find(
                (t) => t.name === slipTemplateName,
              );
              if (!selected) return null;
              return (
                <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">
                      {selected.name}
                    </span>
                    <span className="rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-[10px] font-medium">
                      {selected.status}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {selected.language} · {selected.category}
                    </span>
                  </div>
                  <p className="text-muted-foreground whitespace-pre-line">
                    {selected.body_text}
                  </p>
                  {selected.footer_text && (
                    <p className="text-[11px] text-muted-foreground/80">
                      {selected.footer_text}
                    </p>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      </div>

      {/* Razorpay & RazorpayX Configuration */}
      {canEdit && (
        <div className="border-t border-border pt-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-foreground">
                Razorpay Payment Gateway &amp; RazorpayX Payouts
              </h4>
              <p className="text-xs text-muted-foreground">
                Encrypted per-organization credentials. Never shared across organizations.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={savingRzp}
              onClick={async () => {
                setSavingRzp(true);
                try {
                  const res = await fetch("/api/billing/razorpay/config", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      is_active: rzpActive,
                      key_id: rzpKeyId.trim() || null,
                      ...(rzpKeySecret.trim() ? { key_secret: rzpKeySecret.trim() } : {}),
                      ...(rzpWebhookSecret.trim()
                        ? { webhook_secret: rzpWebhookSecret.trim() }
                        : {}),
                      razorpayx_enabled: rzpXEnabled,
                      razorpayx_account_number: rzpXAccount.trim() || null,
                      razorpayx_key_id: rzpXKeyId.trim() || null,
                      ...(rzpXKeySecret.trim()
                        ? { razorpayx_key_secret: rzpXKeySecret.trim() }
                        : {}),
                      ...(rzpXWebhookSecret.trim()
                        ? { razorpayx_webhook_secret: rzpXWebhookSecret.trim() }
                        : {}),
                    }),
                  });
                  const json = await res.json();
                  if (!res.ok) throw new Error(json.error || "Failed to save Razorpay config");
                  toast.success("Razorpay credentials saved.");
                  setRzpKeySecret("");
                  setRzpWebhookSecret("");
                  setRzpXKeySecret("");
                  setRzpXWebhookSecret("");
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Failed to save credentials");
                } finally {
                  setSavingRzp(false);
                }
              }}
            >
              {savingRzp ? "Saving..." : "Save Razorpay Credentials"}
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-lg border border-border p-4">
            <div className="sm:col-span-3 flex items-center justify-between">
              <span className="text-xs font-semibold">Enable Razorpay Payment Links</span>
              <Switch checked={rzpActive} onCheckedChange={setRzpActive} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Razorpay Key ID</Label>
              <Input
                name="rzp_key_id_field"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                placeholder="rzp_live_..."
                value={rzpKeyId}
                onChange={(e) => setRzpKeyId(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">
                Key Secret {rzpHasSecret ? "(Saved)" : ""}
              </Label>
              <Input
                type="password"
                name="rzp_key_secret_field"
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                placeholder={rzpHasSecret ? "•••••••• (leave blank to keep)" : "Enter key secret"}
                value={rzpKeySecret}
                onChange={(e) => setRzpKeySecret(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">
                Webhook Secret {rzpHasWebhookSecret ? "(Saved)" : ""}
              </Label>
              <Input
                type="password"
                name="rzp_webhook_secret_field"
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                placeholder={rzpHasWebhookSecret ? "•••••••• (leave blank to keep)" : "Enter webhook secret"}
                value={rzpWebhookSecret}
                onChange={(e) => setRzpWebhookSecret(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-lg border border-border p-4">
            <div className="sm:col-span-2 lg:col-span-4 flex items-center justify-between">
              <span className="text-xs font-semibold">Enable Optional RazorpayX Salary Payouts</span>
              <Switch checked={rzpXEnabled} onCheckedChange={setRzpXEnabled} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">RazorpayX Account #</Label>
              <Input
                name="rzpx_account_num_field"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                placeholder="23232300..."
                value={rzpXAccount}
                onChange={(e) => setRzpXAccount(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">RazorpayX Key ID</Label>
              <Input
                name="rzpx_key_id_field"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                placeholder="rzp_live_..."
                value={rzpXKeyId}
                onChange={(e) => setRzpXKeyId(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">
                RazorpayX Secret {rzpXHasSecret ? "(Saved)" : ""}
              </Label>
              <Input
                type="password"
                name="rzpx_key_secret_field"
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                placeholder={rzpXHasSecret ? "••••••••" : "Enter secret"}
                value={rzpXKeySecret}
                onChange={(e) => setRzpXKeySecret(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">RazorpayX Webhook Secret</Label>
              <Input
                type="password"
                name="rzpx_webhook_secret_field"
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                placeholder="••••••••"
                value={rzpXWebhookSecret}
                onChange={(e) => setRzpXWebhookSecret(e.target.value)}
              />
            </div>
          </div>
        </div>
      )}
    </form>
  );
}
