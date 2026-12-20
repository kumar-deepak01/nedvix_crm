"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  IntegrationProviderId,
  IntegrationStatus,
} from "@/lib/integrations/registry";
import {
  DEFAULT_VOICE_CALLING_UI_CONFIG,
  GOOGLE_SHEETS_CRM_FIELDS,
  HUB_WEBHOOK_EVENTS,
} from "@/lib/integrations/constants";

interface ActionLogRow {
  id: string;
  event_type: string;
  entity_id: string | null;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
}

interface VoiceCallRow {
  id: string;
  provider_name: string;
  phone_masked: string | null;
  status: string;
  attempt_number: number;
  created_at: string;
}

interface PaymentLinkRow {
  id: string;
  short_url: string;
  amount_minor: number;
  paid_amount_minor: number;
  currency: string;
  description: string;
  status: string;
  mode: string;
  created_at: string;
}

export function ProviderConfigPanel({
  provider,
  title,
  description,
  onStatusChange,
}: {
  provider: Exclude<IntegrationProviderId, "meta_ads">;
  title: string;
  description: string;
  onStatusChange?: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [oauthLoading, setOauthLoading] = useState(false);

  const [status, setStatus] = useState<IntegrationStatus>("not_connected");
  const [enabled, setEnabled] = useState(false);
  const [hasToken, setHasToken] = useState(false);
  const [hasSecondarySecret, setHasSecondarySecret] = useState(false);
  const [lastVerifiedAt, setLastVerifiedAt] = useState<string | null>(null);
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);

  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [secretInput, setSecretInput] = useState("");
  const [secondarySecretInput, setSecondarySecretInput] = useState("");
  const [logs, setLogs] = useState<ActionLogRow[]>([]);
  const [calls, setCalls] = useState<VoiceCallRow[]>([]);
  const [paymentLinks, setPaymentLinks] = useState<PaymentLinkRow[]>([]);

  const isGoogle =
    provider === "google_sheets" ||
    provider === "google_calendar" ||
    provider === "google_ads";

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/integrations/provider?provider=${encodeURIComponent(provider)}`,
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load provider");
      setStatus(json.integration.status);
      setEnabled(json.integration.event_sharing_enabled);
      setHasToken(json.integration.has_access_token);
      setHasSecondarySecret(json.integration.has_secondary_secret);
      setLastVerifiedAt(json.integration.last_verified_at);
      setLastSuccessAt(json.integration.last_successful_event_at);
      setLastError(json.integration.last_error);
      setConfig(
        provider === "ai_voice_calling"
          ? { ...DEFAULT_VOICE_CALLING_UI_CONFIG, ...(json.integration.config ?? {}) }
          : (json.integration.config ?? {}),
      );
      setLogs(json.logs ?? []);
      setCalls(json.calls ?? []);
      setPaymentLinks(json.paymentLinks ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, [provider]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleGoogleConnect() {
    setOauthLoading(true);
    try {
      const res = await fetch(
        `/api/integrations/google/oauth?provider=${encodeURIComponent(provider)}`,
      );
      const json = await res.json();
      if (!res.ok || !json.url) {
        throw new Error(json.error || "Failed to start Google OAuth");
      }
      window.location.href = json.url;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Google OAuth failed");
      setOauthLoading(false);
    }
  }

  async function handleSave(overrideEnabled?: boolean) {
    setSaving(true);
    try {
      const res = await fetch("/api/integrations/provider", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          config,
          event_sharing_enabled:
            overrideEnabled !== undefined ? overrideEnabled : enabled,
          ...(secretInput.trim() ? { access_token: secretInput.trim() } : {}),
          ...(secondarySecretInput.trim()
            ? { secondary_secret: secondarySecretInput.trim() }
            : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Save failed");
      setSecretInput("");
      setSecondarySecretInput("");
      toast.success(`${title} settings saved.`);
      await load();
      onStatusChange?.();
      if (provider === "ai_voice_calling") {
        window.dispatchEvent(new Event("nedvix:ai-calling-updated"));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function handleVerify() {
    setVerifying(true);
    try {
      const res = await fetch("/api/integrations/provider", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          action: "verify",
          ...config,
          ...(secretInput.trim() ? { access_token: secretInput.trim(), key_secret: secretInput.trim() } : {}),
          ...(secondarySecretInput.trim()
            ? { developer_token: secondarySecretInput.trim() }
            : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Connection test failed");
      }
      toast.success(`${title} connection verified.`);
      await load();
      onStatusChange?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Verification failed");
      await load();
    } finally {
      setVerifying(false);
    }
  }

  async function handleCreateSpreadsheet() {
    try {
      const res = await fetch("/api/integrations/provider", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "google_sheets",
          action: "create_sheet",
          title: "NEDVIXCRM Leads",
          sheetName: "Leads",
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Create failed");
      setConfig((prev) => ({
        ...prev,
        spreadsheet_id: json.spreadsheetId,
        sheet_name: json.sheetName,
      }));
      toast.success("Created new Google Spreadsheet.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Create failed");
    }
  }

  async function handleDisconnect() {
    try {
      const res = await fetch(
        `/api/integrations/provider?provider=${encodeURIComponent(provider)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error("Disconnect failed");
      toast.success(`${title} disconnected.`);
      await load();
      onStatusChange?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Disconnect failed");
    }
  }

  if (loading) {
    return (
      <div className="flex h-40 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Connection Overview & Health */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-border bg-card p-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-foreground">{title}</h3>
            <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium capitalize text-foreground">
              {status.replace("_", " ")}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{description}</p>
          <div className="flex flex-wrap gap-4 pt-1 text-[11px] text-muted-foreground">
            <span>
              Last verified:{" "}
              <strong className="text-foreground">
                {lastVerifiedAt ? new Date(lastVerifiedAt).toLocaleString() : "Never"}
              </strong>
            </span>
            <span>
              Last success:{" "}
              <strong className="text-foreground">
                {lastSuccessAt ? new Date(lastSuccessAt).toLocaleString() : "None yet"}
              </strong>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 px-3.5 py-2">
          <div className="text-right">
            <p className="text-xs font-medium text-foreground">Activation</p>
            <p className="text-[11px] text-muted-foreground">
              {enabled ? "Active" : "Disabled"}
            </p>
          </div>
          <Switch
            checked={enabled}
            disabled={saving || status !== "connected"}
            onCheckedChange={(checked) => {
              setEnabled(checked);
              void handleSave(checked);
            }}
            aria-label={`Toggle ${title}`}
          />
        </div>
      </div>

      {lastError && (
        <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-600 dark:text-red-400">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Action Required</p>
            <p>{lastError}</p>
          </div>
        </div>
      )}

      {/* Provider-Specific Connection & Configuration */}
      <div className="space-y-4 rounded-xl border border-border bg-card p-5">
        {isGoogle && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3.5">
            <div>
              <p className="text-xs font-semibold text-foreground">
                Google OAuth 2.0 Authorization
              </p>
              <p className="text-[11px] text-muted-foreground">
                {hasToken
                  ? "Google account connected (encrypted tokens stored server-side)."
                  : "Authorize NEDVIXCRM securely with Google PKCE OAuth."}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={oauthLoading}
              onClick={handleGoogleConnect}
            >
              {oauthLoading ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
              )}
              {hasToken ? "Reconnect Google" : "Connect Google"}
            </Button>
          </div>
        )}

        {provider === "google_sheets" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Spreadsheet ID</Label>
              <div className="flex gap-2">
                <Input
                  placeholder="Paste Google Spreadsheet ID"
                  value={String(config.spreadsheet_id ?? "")}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, spreadsheet_id: e.target.value }))
                  }
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCreateSpreadsheet}
                >
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  New
                </Button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Worksheet Name</Label>
              <Input
                placeholder="e.g. Leads"
                value={String(config.sheet_name ?? "Leads")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, sheet_name: e.target.value }))
                }
              />
            </div>
            <div className="sm:col-span-2 space-y-1.5">
              <Label>Supported CRM Fields (Incremental Row Sync)</Label>
              <p className="text-[11px] text-muted-foreground">
                Available fields: {GOOGLE_SHEETS_CRM_FIELDS.join(", ")}. Formula
                injection is blocked automatically; custom sheet formulas remain untouched.
              </p>
            </div>
          </div>
        )}

        {provider === "google_calendar" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Primary Calendar ID</Label>
              <Input
                placeholder="primary"
                value={String(config.calendar_id ?? "primary")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, calendar_id: e.target.value }))
                }
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <div>
                <p className="text-xs font-medium text-foreground">
                  Auto-generate Google Meet Link
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Attach Meet URLs to CRM appointments & WhatsApp reminders.
                </p>
              </div>
              <Switch
                checked={config.auto_meet_link === true}
                onCheckedChange={(v) =>
                  setConfig((p) => ({ ...p, auto_meet_link: v }))
                }
              />
            </div>
          </div>
        )}

        {provider === "google_ads" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Google Ads Customer ID (10 digits)</Label>
              <Input
                placeholder="e.g. 1234567890"
                value={String(config.customer_id ?? "")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, customer_id: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>Conversion Action ID</Label>
              <Input
                placeholder="e.g. 987654321"
                value={String(config.conversion_action_id ?? "")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, conversion_action_id: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>Manager (MCC) Customer ID (Optional)</Label>
              <Input
                placeholder="e.g. 1112223333"
                value={String(config.login_customer_id ?? "")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, login_customer_id: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>
                Developer Token {hasSecondarySecret ? "(Saved Encrypted)" : "*"}
              </Label>
              <Input
                type="password"
                placeholder="Enter Google Ads Developer Token"
                value={secondarySecretInput}
                onChange={(e) => setSecondarySecretInput(e.target.value)}
              />
            </div>
          </div>
        )}

        {provider === "razorpay" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Environment Mode</Label>
              <Select
                value={String(config.mode ?? "test")}
                onValueChange={(v) =>
                  setConfig((p) => ({ ...p, mode: v ?? "test" }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="test">Test Mode</SelectItem>
                  <SelectItem value="live">Live Mode</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Razorpay Key ID *</Label>
              <Input
                placeholder="rzp_test_... or rzp_live_..."
                value={String(config.key_id ?? "")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, key_id: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>
                Key Secret {hasToken ? "(Saved Encrypted)" : "*"}
              </Label>
              <Input
                type="password"
                placeholder="Paste Razorpay Key Secret"
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>
                Webhook Secret {hasSecondarySecret ? "(Saved Encrypted)" : "*"}
              </Label>
              <Input
                type="password"
                placeholder="Paste Razorpay Webhook Secret"
                value={secondarySecretInput}
                onChange={(e) => setSecondarySecretInput(e.target.value)}
              />
            </div>
          </div>
        )}

        {(provider === "custom_webhooks" || provider === "make") && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label>
                {provider === "make"
                  ? "Make Webhook URL (SSRF-Protected)"
                  : "Destination Webhook URL (SSRF-Protected)"}
              </Label>
              <Input
                placeholder="https://hook.eu2.make.com/..."
                value={String(config.destination_url ?? "")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, destination_url: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>
                Signing Secret {hasToken ? "(Saved Encrypted)" : "(Optional HMAC-SHA256)"}
              </Label>
              <Input
                type="password"
                placeholder="Used to sign outbound and verify inbound webhooks"
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2 space-y-1.5">
              <Label>Subscribed Events</Label>
              <div className="flex flex-wrap gap-1.5">
                {HUB_WEBHOOK_EVENTS.map((ev) => {
                  const list = Array.isArray(config.events)
                    ? (config.events as string[])
                    : [];
                  const active = list.includes(ev);
                  return (
                    <button
                      key={ev}
                      type="button"
                      onClick={() =>
                        setConfig((p) => ({
                          ...p,
                          events: active
                            ? list.filter((x) => x !== ev)
                            : [...list, ev],
                        }))
                      }
                      className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                        active
                          ? "border-primary bg-primary/15 text-primary"
                          : "border-border bg-muted/40 text-muted-foreground"
                      }`}
                    >
                      {ev}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {provider === "ai_voice_calling" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Connection Method</Label>
              <Select
                value={String(config.connection_method ?? "custom_api")}
                onValueChange={(v) =>
                  setConfig((p) => ({
                    ...p,
                    connection_method: v ?? "custom_api",
                  }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="custom_api">Custom REST API</SelectItem>
                  <SelectItem value="custom_webhook">Custom Webhook</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Provider Name</Label>
              <Input
                placeholder="e.g. NEDVIX Voice AI / Custom"
                value={String(config.provider_name ?? "")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, provider_name: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Call Initiation API URL (SSRF-Protected) *</Label>
              <Input
                placeholder="https://voice.yourdomain.com/v1/calls"
                value={String(config.call_api_url ?? "")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, call_api_url: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>
                API Key / Bearer Token {hasToken ? "(Saved Encrypted)" : ""}
              </Label>
              <Input
                type="password"
                placeholder="Bearer token or API key"
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>
                Callback Signing Secret {hasSecondarySecret ? "(Saved Encrypted)" : ""}
              </Label>
              <Input
                type="password"
                placeholder="HMAC secret for /api/integrations/voice/callback"
                value={secondarySecretInput}
                onChange={(e) => setSecondarySecretInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Agent ID</Label>
              <Input
                placeholder="External Voice Agent ID"
                value={String(config.agent_id ?? "")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, agent_id: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>Authorized Caller Number (Optional)</Label>
              <Input
                placeholder="+91..."
                value={String(config.caller_number ?? "")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, caller_number: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>Default Language</Label>
              <Input
                placeholder="en / hi"
                value={String(config.default_language ?? "en")}
                onChange={(e) =>
                  setConfig((p) => ({ ...p, default_language: e.target.value }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>Call After Receiving New Enquiry</Label>
              <Select
                value={String(
                  ((config.rules as Record<string, unknown> | undefined)
                    ?.delay_minutes as number | undefined) ?? 5,
                )}
                onValueChange={(v) => {
                  const mins = Number(v);
                  setConfig((p) => ({
                    ...p,
                    rules: {
                      ...((p.rules as Record<string, unknown> | undefined) ?? {}),
                      delay_minutes: Number.isFinite(mins) ? mins : 5,
                    },
                  }));
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">Immediately</SelectItem>
                  <SelectItem value="1">1 minute</SelectItem>
                  <SelectItem value="2">2 minutes</SelectItem>
                  <SelectItem value="5">5 minutes (Default)</SelectItem>
                  <SelectItem value="10">10 minutes</SelectItem>
                  <SelectItem value="15">15 minutes</SelectItem>
                  <SelectItem value="30">30 minutes</SelectItem>
                  <SelectItem value="60">1 hour</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Custom Delay (Minutes)</Label>
              <Input
                type="number"
                min={0}
                max={1440}
                value={Number(
                  ((config.rules as Record<string, unknown> | undefined)
                    ?.delay_minutes as number | undefined) ?? 5,
                )}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    rules: {
                      ...((p.rules as Record<string, unknown> | undefined) ?? {}),
                      delay_minutes: Math.max(0, Math.min(1440, Number(e.target.value || 0))),
                    },
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>Calling Hours Start</Label>
              <Input
                type="time"
                value={String(
                  ((config.rules as Record<string, unknown> | undefined)
                    ?.start_time as string | undefined) ?? "09:00",
                )}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    rules: {
                      ...((p.rules as Record<string, unknown> | undefined) ?? {}),
                      start_time: e.target.value,
                    },
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label>Calling Hours End</Label>
              <Input
                type="time"
                value={String(
                  ((config.rules as Record<string, unknown> | undefined)
                    ?.end_time as string | undefined) ?? "19:00",
                )}
                onChange={(e) =>
                  setConfig((p) => ({
                    ...p,
                    rules: {
                      ...((p.rules as Record<string, unknown> | undefined) ?? {}),
                      end_time: e.target.value,
                    },
                  }))
                }
              />
            </div>
            <div className="sm:col-span-2 grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-2">
              {(
                [
                  ["stop_on_appointment", "Skip if demo already booked"],
                  ["stop_on_human_takeover", "Skip if human counsellor takes over"],
                  ["skip_if_not_interested", "Skip if customer is not interested"],
                  ["require_calling_consent", "Require verifiable calling consent"],
                  ["allow_repeat_after_cooldown", "Allow repeat enquiries after cooldown"],
                ] as const
              ).map(([ruleKey, label]) => {
                const rulesObj = (config.rules as Record<string, unknown> | undefined) ?? {};
                const defaultChecked = ruleKey !== "allow_repeat_after_cooldown";
                const checked =
                  typeof rulesObj[ruleKey] === "boolean"
                    ? (rulesObj[ruleKey] as boolean)
                    : defaultChecked;
                return (
                  <label key={ruleKey} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          rules: {
                            ...((p.rules as Record<string, unknown> | undefined) ?? {}),
                            [ruleKey]: e.target.checked,
                          },
                        }))
                      }
                    />
                    <span>{label}</span>
                  </label>
                );
              })}
            </div>
            <div className="sm:col-span-2 space-y-1.5">
              <Label>Safe Request JSON Template (Allowlisted CRM Variables)</Label>
              <Textarea
                rows={4}
                className="font-mono text-xs"
                value={JSON.stringify(
                  config.request_template ??
                    DEFAULT_VOICE_CALLING_UI_CONFIG.request_template,
                  null,
                  2,
                )}
                onChange={(e) => {
                  try {
                    const parsed = JSON.parse(e.target.value);
                    setConfig((p) => ({ ...p, request_template: parsed }));
                  } catch {
                    // Wait for valid JSON
                  }
                }}
              />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={verifying || saving}
              onClick={handleVerify}
            >
              {verifying ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="mr-1.5 h-4 w-4" />
              )}
              Test Connection
            </Button>
            <Button
              type="button"
              disabled={saving || verifying}
              onClick={() => handleSave()}
            >
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Save Settings
            </Button>
          </div>

          <div className="flex items-center gap-2">
            {hasToken && (
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5" />
                Encrypted
              </span>
            )}
            {status !== "not_connected" && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleDisconnect}
                className="text-red-500 hover:bg-red-500/10"
              >
                <Trash2 className="mr-1 h-3.5 w-3.5" />
                Disconnect
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Activity Logs / Call History / Payment Links */}
      <div className="space-y-3 rounded-xl border border-border bg-card p-5">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-semibold text-foreground">
            {provider === "ai_voice_calling"
              ? "AI Call History"
              : provider === "razorpay"
                ? "Payment Links & Verified Transactions"
                : "Recent Activity Logs"}
          </h4>
          <Button type="button" variant="outline" size="sm" onClick={load}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>

        {provider === "ai_voice_calling" ? (
          calls.length === 0 ? (
            <p className="text-xs text-muted-foreground">No AI voice calls recorded yet.</p>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border text-xs">
              {calls.map((c) => (
                <div key={c.id} className="flex items-center justify-between px-3 py-2">
                  <div>
                    <span className="font-medium text-foreground">
                      {c.phone_masked ?? "Masked"}
                    </span>
                    <span className="ml-2 text-muted-foreground">
                      {c.provider_name} • Attempt #{c.attempt_number}
                    </span>
                  </div>
                  <span className="rounded-full border border-border px-2 py-0.5 text-[10px] capitalize">
                    {c.status.replace("_", " ")}
                  </span>
                </div>
              ))}
            </div>
          )
        ) : provider === "razorpay" ? (
          paymentLinks.length === 0 ? (
            <p className="text-xs text-muted-foreground">No payment links created yet.</p>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border text-xs">
              {paymentLinks.map((pl) => (
                <div key={pl.id} className="flex items-center justify-between px-3 py-2">
                  <div>
                    <span className="font-medium text-foreground">
                      {pl.currency} {(pl.amount_minor / 100).toFixed(2)}
                    </span>
                    <span className="ml-2 text-muted-foreground">{pl.description}</span>
                  </div>
                  <span className="rounded-full border border-border px-2 py-0.5 text-[10px] capitalize">
                    {pl.status.replace("_", " ")}
                  </span>
                </div>
              ))}
            </div>
          )
        ) : logs.length === 0 ? (
          <p className="text-xs text-muted-foreground">No activity recorded yet.</p>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border text-xs">
            {logs.map((l) => (
              <div key={l.id} className="flex items-center justify-between px-3 py-2">
                <div>
                  <span className="font-medium text-foreground">{l.event_type}</span>
                  <span className="ml-2 text-muted-foreground">
                    {new Date(l.created_at).toLocaleString()}
                  </span>
                  {l.last_error && (
                    <p className="text-[10px] text-red-500">{l.last_error}</p>
                  )}
                </div>
                <span className="rounded-full border border-border px-2 py-0.5 text-[10px] capitalize">
                  {l.status.replace("_", " ")}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
