"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Lock,
  RefreshCw,
  Save,
  Search,
  Unlock,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ReauthDialog } from "@/components/super-admin/reauth-dialog";
import {
  CRM_MODULES,
  OPTIONAL_MODULE_IDS,
  type CrmModuleId,
} from "@/lib/platform/modules";
import { cn } from "@/lib/utils";

interface OrgOption {
  id: string;
  name: string;
  business_category: string | null;
  plan_label: string | null;
}

interface HistoryRow {
  id: string;
  action: string;
  actorEmail: string | null;
  previousState: { locked_modules?: string[] } | null;
  newState: { locked_modules?: string[] } | null;
  createdAt: string;
}

export default function SuperAdminFeaturesPage() {
  const [orgs, setOrgs] = useState<OrgOption[]>([]);
  const [orgSearch, setOrgSearch] = useState("");
  const [selectedOrgId, setSelectedOrgId] = useState<string>("");

  const [savedLocked, setSavedLocked] = useState<CrmModuleId[]>([]);
  const [draftLocked, setDraftLocked] = useState<CrmModuleId[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [updatedByEmail, setUpdatedByEmail] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);

  const load = useCallback(async (targetId?: string) => {
    setLoading(true);
    try {
      const qs = targetId ? `?accountId=${encodeURIComponent(targetId)}` : "";
      const res = await fetch(`/api/super-admin/features${qs}`, {
        cache: "no-store",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(body?.error || "Failed to load feature entitlements.");
        setLoading(false);
        return;
      }
      setOrgs(body.organizations ?? []);
      const resolvedId = body.selectedAccountId ?? "";
      setSelectedOrgId(resolvedId);
      const locked = (body.lockedModules ?? []) as CrmModuleId[];
      setSavedLocked(locked);
      setDraftLocked(locked);
      setUpdatedAt(body.updatedAt ?? null);
      setUpdatedByEmail(body.updatedByEmail ?? null);
      setHistory(body.history ?? []);
    } catch {
      toast.error("Network error while loading feature access.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initialId =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("accountId") ?? undefined
        : undefined;
    void load(initialId);
  }, [load]);

  const filteredOrgs = useMemo(() => {
    const q = orgSearch.trim().toLowerCase();
    if (!q) return orgs;
    return orgs.filter(
      (o) =>
        o.name.toLowerCase().includes(q) ||
        (o.business_category ?? "").toLowerCase().includes(q),
    );
  }, [orgs, orgSearch]);

  const selectedOrg = orgs.find((o) => o.id === selectedOrgId) ?? null;

  const hasUnsavedChanges = useMemo(() => {
    if (savedLocked.length !== draftLocked.length) return true;
    const a = [...savedLocked].sort().join(",");
    const b = [...draftLocked].sort().join(",");
    return a !== b;
  }, [savedLocked, draftLocked]);

  const toggleModule = (id: CrmModuleId) => {
    setDraftLocked((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id],
    );
  };

  const handleSave = async () => {
    if (!selectedOrgId) return;
    setSaving(true);
    try {
      const res = await fetch("/api/super-admin/features", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: selectedOrgId,
          lockedModules: draftLocked,
          action: "entitlement.bulk_updated",
        }),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 403 && body?.code === "RECENT_AUTH_REQUIRED") {
        setReauthOpen(true);
        setSaving(false);
        return;
      }
      if (!res.ok) {
        toast.error(body?.error || "Failed to save feature entitlements.");
        setSaving(false);
        return;
      }
      toast.success("Feature entitlements saved and synced.");
      await load(selectedOrgId);
    } catch {
      toast.error("Network error while saving feature entitlements.");
    } finally {
      setSaving(false);
    }
  };

  const totalCount = CRM_MODULES.length;
  const lockedCount = draftLocked.length;
  const enabledCount = totalCount - lockedCount;

  const activeWarnings = CRM_MODULES.filter(
    (m) => m.dependencyWarning && draftLocked.includes(m.id),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">
            Feature Access &amp; Module Licensing
          </h2>
          <p className="text-sm text-muted-foreground">
            Lock or unlock CRM modules per organization with immediate server and sidebar enforcement.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load(selectedOrgId)}
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            Refresh
          </Button>
          <Button
            size="sm"
            disabled={!hasUnsavedChanges || saving || !selectedOrgId}
            onClick={handleSave}
            className="bg-primary text-primary-foreground hover:bg-primary-hover"
          >
            <Save className="mr-2 h-4 w-4" />
            {saving ? "Saving..." : "Save Changes"}
          </Button>
        </div>
      </div>

      {/* Organization Selector */}
      <div className="grid grid-cols-1 gap-4 rounded-xl border border-border bg-card p-4 lg:grid-cols-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={orgSearch}
            onChange={(e) => setOrgSearch(e.target.value)}
            placeholder="Search organization..."
            className="pl-9"
          />
        </div>
        <select
          value={selectedOrgId}
          onChange={(e) => void load(e.target.value)}
          className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground lg:col-span-2"
        >
          {filteredOrgs.map((org) => (
            <option key={org.id} value={org.id}>
              {org.name}
              {org.business_category ? ` (${org.business_category})` : ""}
              {org.plan_label ? ` — ${org.plan_label}` : ""}
            </option>
          ))}
        </select>
      </div>

      {hasUnsavedChanges && (
        <div className="flex items-center justify-between rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-foreground">
          <span>You have unsaved feature access changes for {selectedOrg?.name}.</span>
          <button
            type="button"
            onClick={() => setDraftLocked(savedLocked)}
            className="text-primary underline"
          >
            Discard
          </button>
        </div>
      )}

      {/* Summary Bar */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="text-xs text-muted-foreground">Organization</div>
          <div className="mt-1 truncate text-base font-semibold text-foreground">
            {selectedOrg?.name || "—"}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="text-xs text-muted-foreground">Total Modules</div>
          <div className="mt-1 text-2xl font-bold text-foreground">{totalCount}</div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="text-xs text-muted-foreground">Enabled</div>
          <div className="mt-1 text-2xl font-bold text-emerald-600">{enabledCount}</div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="text-xs text-muted-foreground">Locked</div>
          <div className="mt-1 text-2xl font-bold text-amber-600">{lockedCount}</div>
        </div>
      </div>

      {/* Bulk Controls & Metadata */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDraftLocked([])}
          >
            <Unlock className="mr-1.5 h-3.5 w-3.5" />
            Unlock All
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDraftLocked([...OPTIONAL_MODULE_IDS])}
          >
            <Lock className="mr-1.5 h-3.5 w-3.5" />
            Lock All Optional Features
          </Button>
        </div>
        <div className="text-xs text-muted-foreground">
          {updatedAt
            ? `Last modified ${new Date(updatedAt).toLocaleString()}${updatedByEmail ? ` by ${updatedByEmail}` : ""}`
            : "Default: all modules unlocked"}
        </div>
      </div>

      {/* Dependency Warnings */}
      {activeWarnings.length > 0 && (
        <div className="space-y-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-foreground">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4 text-primary" />
            Shared Dependency Notes
          </div>
          {activeWarnings.map((w) => (
            <p key={w.id} className="text-muted-foreground">
              • <strong className="text-foreground">{w.label}:</strong> {w.dependencyWarning}
            </p>
          ))}
        </div>
      )}

      {/* Module Grid */}
      {loading ? (
        <div className="h-64 animate-pulse rounded-xl border border-border bg-card" />
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {CRM_MODULES.map((mod) => {
            const isLocked = draftLocked.includes(mod.id);
            return (
              <div
                key={mod.id}
                className={cn(
                  "flex items-start justify-between gap-4 rounded-xl border bg-card p-4 transition-colors",
                  isLocked ? "border-amber-500/40 bg-card-2" : "border-border",
                )}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-foreground">
                      {mod.label}
                    </span>
                    {!mod.optional && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        Core
                      </span>
                    )}
                    {isLocked ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                        <Lock className="h-3 w-3" /> Locked
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" /> Unlocked
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {mod.sharedDependencies[0]}
                  </p>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant={isLocked ? "default" : "outline"}
                  onClick={() => toggleModule(mod.id)}
                  className={
                    isLocked
                      ? "shrink-0 bg-primary text-primary-foreground hover:bg-primary-hover"
                      : "shrink-0"
                  }
                >
                  {isLocked ? "Unlock" : "Lock"}
                </Button>
              </div>
            );
          })}
        </div>
      )}

      {/* Feature Access History */}
      <section className="rounded-xl border border-border bg-card p-5">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <History className="h-4 w-4 text-primary" />
          Feature Access History
        </h3>
        {history.length === 0 ? (
          <p className="mt-4 text-xs text-muted-foreground">
            No entitlement changes recorded for this organization yet.
          </p>
        ) : (
          <div className="mt-3 divide-y divide-border text-xs">
            {history.map((h) => (
              <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <span className="font-mono font-semibold text-foreground">
                    {h.action}
                  </span>{" "}
                  <span className="text-muted-foreground">
                    by {h.actorEmail || "Admin"}
                  </span>
                  <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    Locked: {JSON.stringify(h.newState?.locked_modules ?? [])}
                  </div>
                </div>
                <span className="text-muted-foreground">
                  {new Date(h.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <ReauthDialog
        open={reauthOpen}
        onOpenChange={setReauthOpen}
        onSuccess={() => void handleSave()}
      />
    </div>
  );
}
