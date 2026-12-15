"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, AlertCircle, CheckCircle2, RefreshCw, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReauthDialog } from "./reauth-dialog";
import type {
  MeasurementFrequency,
  PlatformMonitoringConfig,
} from "@/lib/platform/resource-monitoring";

export function MonitoringConfigCard({
  onMeasured,
}: {
  onMeasured?: () => void;
}) {
  const [config, setConfig] = useState<PlatformMonitoringConfig | null>(null);
  const [migrationPending, setMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [reauthAction, setReauthAction] = useState<null | "save" | "measure">(null);

  const [frequency, setFrequency] = useState<MeasurementFrequency>("daily");
  const [retentionDays, setRetentionDays] = useState("90");
  const [warningPct, setWarningPct] = useState("70");
  const [elevatedPct, setElevatedPct] = useState("85");
  const [criticalPct, setCriticalPct] = useState("95");
  const [batchSize, setBatchSize] = useState("10");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/super-admin/monitoring-config", {
        cache: "no-store",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error || "Failed to load monitoring configuration.");
        return;
      }
      setMigrationPending(Boolean(body?.migrationPending));
      const c = body?.config as PlatformMonitoringConfig | undefined;
      if (c) {
        setConfig(c);
        setFrequency(c.measurementFrequency);
        setRetentionDays(String(c.retentionDays));
        setWarningPct(String(c.warningThresholdPct));
        setElevatedPct(String(c.elevatedThresholdPct));
        setCriticalPct(String(c.criticalThresholdPct));
        setBatchSize(String(c.batchSize));
      }
    } catch {
      setError("Network error while loading monitoring configuration.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const executeSave = async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch("/api/super-admin/monitoring-config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          measurementFrequency: frequency,
          retentionDays: Number(retentionDays),
          warningThresholdPct: Number(warningPct),
          elevatedThresholdPct: Number(elevatedPct),
          criticalThresholdPct: Number(criticalPct),
          batchSize: Number(batchSize),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        if (body?.code === "REAUTH_REQUIRED") {
          setReauthAction("save");
          return;
        }
        setError(body?.error || "Failed to save monitoring configuration.");
        return;
      }
      setSuccess("Monitoring configuration updated.");
      await load();
    } catch {
      setError("Network error while saving monitoring configuration.");
    } finally {
      setSaving(false);
    }
  };

  const executeMeasure = async () => {
    setMeasuring(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch("/api/super-admin/usage/measure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        if (body?.code === "REAUTH_REQUIRED") {
          setReauthAction("measure");
          return;
        }
        setError(body?.error || "Failed to run resource measurement.");
        return;
      }
      const r = body?.result;
      setSuccess(
        `Measured ${r?.succeededAccounts ?? 0} of ${r?.processedAccounts ?? 0} organizations.`,
      );
      await load();
      onMeasured?.();
    } catch {
      setError("Network error while running measurement.");
    } finally {
      setMeasuring(false);
    }
  };

  return (
    <div className="rounded-xl border border-border bg-card p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Settings2 className="h-5 w-5 text-primary" />
          <div>
            <h3 className="text-base font-semibold text-foreground">
              Resource Monitoring &amp; Snapshot Configuration
            </h3>
            <p className="text-xs text-muted-foreground">
              Configure snapshot frequency, retention, capacity thresholds, and optional infrastructure APIs.
            </p>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={loading || measuring || migrationPending}
          onClick={() => void executeMeasure()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${measuring ? "animate-spin" : ""}`} />
          {measuring ? "Measuring..." : "Run Measurement Now"}
        </Button>
      </div>

      {migrationPending && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-foreground">
          Migration <code className="font-mono">080_sa5_resource_monitoring.sql</code> has not been applied yet. Apply it in Supabase before saving monitoring configuration or running snapshots.
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {config && (
        <>
          <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-border bg-card-2 p-3">
              <dt className="text-muted-foreground">Supabase Management API</dt>
              <dd className="mt-1 font-semibold text-foreground">
                {config.supabaseMonitoringConfigured ? "Configured (server env)" : "Not configured"}
              </dd>
            </div>
            <div className="rounded-lg border border-border bg-card-2 p-3">
              <dt className="text-muted-foreground">Vercel Project API</dt>
              <dd className="mt-1 font-semibold text-foreground">
                {config.vercelMonitoringConfigured ? "Configured (server env)" : "Not configured"}
              </dd>
            </div>
            <div className="rounded-lg border border-border bg-card-2 p-3">
              <dt className="text-muted-foreground">Last Successful Measurement</dt>
              <dd className="mt-1 font-semibold text-foreground">
                {config.lastSuccessAt
                  ? new Date(config.lastSuccessAt).toLocaleString()
                  : "Not yet measured"}
              </dd>
            </div>
            <div className="rounded-lg border border-border bg-card-2 p-3">
              <dt className="text-muted-foreground">Last Failure</dt>
              <dd className="mt-1 font-semibold text-foreground">
                {config.lastFailureAt
                  ? new Date(config.lastFailureAt).toLocaleString()
                  : "None recorded"}
              </dd>
            </div>
          </dl>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="sa-freq">Measurement Frequency</Label>
              <select
                id="sa-freq"
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as MeasurementFrequency)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground"
              >
                <option value="daily">Daily (Recommended)</option>
                <option value="hourly_12">Every 12 hours</option>
                <option value="hourly_6">Every 6 hours</option>
                <option value="manual">Manual only</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sa-retention">Snapshot Retention (days)</Label>
              <Input
                id="sa-retention"
                type="number"
                min={7}
                max={365}
                value={retentionDays}
                onChange={(e) => setRetentionDays(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sa-batch">Organization Batch Size</Label>
              <Input
                id="sa-batch"
                type="number"
                min={1}
                max={100}
                value={batchSize}
                onChange={(e) => setBatchSize(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="sa-warn">Warning Threshold (%)</Label>
              <Input
                id="sa-warn"
                type="number"
                min={1}
                max={98}
                value={warningPct}
                onChange={(e) => setWarningPct(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sa-elev">Elevated Threshold (%)</Label>
              <Input
                id="sa-elev"
                type="number"
                min={2}
                max={99}
                value={elevatedPct}
                onChange={(e) => setElevatedPct(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sa-crit">Critical Threshold (%)</Label>
              <Input
                id="sa-crit"
                type="number"
                min={3}
                max={100}
                value={criticalPct}
                onChange={(e) => setCriticalPct(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Activity className="h-3.5 w-3.5 text-primary" />
              <span>
                Cron endpoint: <code className="font-mono">GET /api/super-admin/usage/cron</code> (requires{" "}
                <code className="font-mono">AUTOMATION_CRON_SECRET</code> or{" "}
                <code className="font-mono">CRON_SECRET</code>)
              </span>
            </div>
            <Button
              size="sm"
              disabled={saving || migrationPending}
              onClick={() => void executeSave()}
            >
              {saving ? "Saving..." : "Save Configuration"}
            </Button>
          </div>
        </>
      )}

      <ReauthDialog
        open={reauthAction !== null}
        onOpenChange={(open) => {
          if (!open) setReauthAction(null);
        }}
        onSuccess={() => {
          const act = reauthAction;
          setReauthAction(null);
          if (act === "save") void executeSave();
          if (act === "measure") void executeMeasure();
        }}
      />
    </div>
  );
}
