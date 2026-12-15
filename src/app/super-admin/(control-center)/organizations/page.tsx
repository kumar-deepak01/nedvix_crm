"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Ban,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ReauthDialog } from "@/components/super-admin/reauth-dialog";
import { cn } from "@/lib/utils";

interface OrganizationRow {
  id: string;
  name: string;
  ownerUserId: string;
  ownerName: string | null;
  ownerEmail: string | null;
  memberCount: number;
  status: "active" | "suspended" | "archived";
  isExpired: boolean;
  daysRemaining: number | null;
  enabledModuleCount: number;
  totalModuleCount: number;
  suspendedAt: string | null;
  suspensionReason: string | null;
  archivedAt: string | null;
  archiveReason: string | null;
  businessCategory: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  businessAddress: string | null;
  website: string | null;
  internalNotes: string | null;
  planLabel: string | null;
  activatedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  lastActivityAt: string;
}

const STATUS_TABS = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "suspended", label: "Suspended" },
  { id: "expired", label: "Expired" },
  { id: "expiring_soon", label: "Expiring Soon" },
  { id: "archived", label: "Archived" },
] as const;

export default function SuperAdminOrganizationsPage() {
  const [orgs, setOrgs] = useState<OrganizationRow[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<string>("created_at");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [viewing, setViewing] = useState<OrganizationRow | null>(null);
  const [editing, setEditing] = useState<OrganizationRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [pendingRetry, setPendingRetry] = useState<(() => Promise<void>) | null>(null);

  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [editContactEmail, setEditContactEmail] = useState("");
  const [editContactPhone, setEditContactPhone] = useState("");
  const [editPlan, setEditPlan] = useState("");
  const [editNotes, setEditNotes] = useState("");

  // Lifecycle modal
  const [lifecycleModal, setLifecycleModal] = useState<{
    org: OrganizationRow;
    operation:
      | "suspend"
      | "reactivate"
      | "archive"
      | "restore"
      | "set_expiry"
      | "extend_expiry"
      | "clear_expiry";
    title: string;
    description: string;
  } | null>(null);
  const [reason, setReason] = useState("");
  const [expiryDateInput, setExpiryDateInput] = useState("");
  const [extendDaysInput, setExtendDaysInput] = useState("30");

  // Resent activation link display
  const [resentLink, setResentLink] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const param = new URLSearchParams(window.location.search).get("statusFilter");
      if (param) setStatusFilter(param);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        statusFilter,
        sortBy,
      });
      if (search.trim()) qs.set("search", search.trim());
      if (category) qs.set("category", category);

      const res = await fetch(`/api/super-admin/organizations?${qs.toString()}`, {
        cache: "no-store",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error || "Failed to load organizations.");
        setLoading(false);
        return;
      }
      setOrgs(body.organizations ?? []);
      setTotal(body.total ?? 0);
      setCategories(body.categories ?? []);
    } catch {
      setError("Network error while loading organizations.");
    } finally {
      setLoading(false);
    }
  }, [page, search, category, statusFilter, sortBy]);

  useEffect(() => {
    void load();
  }, [load]);

  const openEdit = (org: OrganizationRow) => {
    setEditing(org);
    setEditName(org.name);
    setEditCategory(org.businessCategory ?? "");
    setEditContactEmail(org.contactEmail ?? "");
    setEditContactPhone(org.contactPhone ?? "");
    setEditPlan(org.planLabel ?? "");
    setEditNotes(org.internalNotes ?? "");
  };

  const saveEdit = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      const res = await fetch(
        `/api/super-admin/organizations/${encodeURIComponent(editing.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: editName,
            businessCategory: editCategory,
            contactEmail: editContactEmail,
            contactPhone: editContactPhone,
            planLabel: editPlan,
            internalNotes: editNotes,
          }),
        },
      );
      const body = await res.json().catch(() => null);
      if (res.status === 403 && body?.code === "RECENT_AUTH_REQUIRED") {
        setPendingRetry(() => saveEdit);
        setReauthOpen(true);
        setSaving(false);
        return;
      }
      if (!res.ok) {
        toast.error(body?.error || "Failed to update organization.");
        setSaving(false);
        return;
      }
      toast.success("Organization updated.");
      setEditing(null);
      await load();
    } catch {
      toast.error("Network error while updating organization.");
    } finally {
      setSaving(false);
    }
  };

  const executeLifecycle = async () => {
    if (!lifecycleModal) return;
    setSaving(true);
    try {
      const res = await fetch(
        `/api/super-admin/organizations/${encodeURIComponent(lifecycleModal.org.id)}/lifecycle`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operation: lifecycleModal.operation,
            reason: reason.trim() || undefined,
            expiresAt:
              lifecycleModal.operation === "set_expiry" && expiryDateInput
                ? new Date(`${expiryDateInput}T23:59:59.000Z`).toISOString()
                : undefined,
            extendDays:
              lifecycleModal.operation === "extend_expiry"
                ? Number(extendDaysInput)
                : undefined,
          }),
        },
      );
      const body = await res.json().catch(() => null);
      if (res.status === 403 && body?.code === "RECENT_AUTH_REQUIRED") {
        setPendingRetry(() => executeLifecycle);
        setReauthOpen(true);
        setSaving(false);
        return;
      }
      if (!res.ok) {
        toast.error(body?.error || "Lifecycle action failed.");
        setSaving(false);
        return;
      }
      toast.success("Organization lifecycle updated.");
      setLifecycleModal(null);
      setReason("");
      await load();
    } catch {
      toast.error("Network error during lifecycle update.");
    } finally {
      setSaving(false);
    }
  };

  const resendActivation = async (org: OrganizationRow) => {
    setSaving(true);
    try {
      const res = await fetch(
        `/api/super-admin/organizations/${encodeURIComponent(org.id)}/lifecycle`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operation: "resend_activation" }),
        },
      );
      const body = await res.json().catch(() => null);
      if (res.status === 403 && body?.code === "RECENT_AUTH_REQUIRED") {
        setPendingRetry(() => () => resendActivation(org));
        setReauthOpen(true);
        setSaving(false);
        return;
      }
      if (!res.ok) {
        toast.error(body?.error || "Could not generate activation link.");
        setSaving(false);
        return;
      }
      setResentLink(body.activationUrl as string);
      toast.success("New owner activation link generated.");
    } catch {
      toast.error("Network error while resending activation link.");
    } finally {
      setSaving(false);
    }
  };

  const renderStatusBadge = (org: OrganizationRow) => {
    if (org.status === "archived") {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          <Archive className="h-3 w-3" /> Archived
        </span>
      );
    }
    if (org.status === "suspended") {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-700">
          <Ban className="h-3 w-3" /> Suspended
        </span>
      );
    }
    if (org.isExpired) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700">
          <CalendarClock className="h-3 w-3" /> Expired
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
        <CheckCircle2 className="h-3 w-3" /> Active
      </span>
    );
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">
            Organizations
          </h2>
          <p className="text-sm text-muted-foreground">
            Manage client organizations, expiry dates, feature entitlements, suspension, and archival ({total} matching).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button onClick={load} variant="outline" size="sm">
            <RefreshCw className="mr-2 h-4 w-4" />
            Refresh
          </Button>
          <Link href="/super-admin/create-account">
            <Button
              size="sm"
              className="bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              <Plus className="mr-2 h-4 w-4" />
              Create Account
            </Button>
          </Link>
        </div>
      </div>

      {/* Status Filter Tabs */}
      <div className="flex flex-wrap gap-2">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => {
              setPage(1);
              setStatusFilter(tab.id);
            }}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
              statusFilter === tab.id
                ? "border-primary bg-primary-soft text-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[240px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            placeholder="Search organization, owner, or email..."
            className="pl-9"
          />
        </div>

        <select
          value={category}
          onChange={(e) => {
            setPage(1);
            setCategory(e.target.value);
          }}
          className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
        >
          <option value="">All Categories</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
        >
          <option value="created_at">Newest First</option>
          <option value="last_activity">Recent Activity</option>
          <option value="expires_at">Soonest Expiry</option>
          <option value="name">Name (A–Z)</option>
        </select>
      </div>

      {loading ? (
        <div className="h-64 animate-pulse rounded-xl border border-border bg-card" />
      ) : error ? (
        <div className="rounded-xl border border-destructive/30 bg-card p-6">
          <div className="flex items-center gap-2 text-destructive">
            <AlertCircle className="h-5 w-5" />
            <span className="font-medium">{error}</span>
          </div>
        </div>
      ) : orgs.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-10 text-center">
          <Building2 className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-2 text-sm font-medium text-foreground">
            No organizations match the current filter
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-card-2 text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Organization</th>
                <th className="px-4 py-3">Owner</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Modules</th>
                <th className="px-4 py-3">Expiry</th>
                <th className="px-4 py-3">Members</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {orgs.map((org) => (
                <tr key={org.id} className="hover:bg-muted/30">
                  <td className="px-4 py-3">
                    <div className="font-medium text-foreground">{org.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {org.planLabel || org.businessCategory || "—"}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-foreground">{org.ownerName || "—"}</div>
                    <div className="text-xs text-muted-foreground">
                      {org.ownerEmail || "—"}
                    </div>
                  </td>
                  <td className="px-4 py-3">{renderStatusBadge(org)}</td>
                  <td className="px-4 py-3 text-xs font-medium text-foreground">
                    {org.enabledModuleCount}/{org.totalModuleCount}
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    {org.expiresAt ? (
                      <div>
                        <div>{new Date(org.expiresAt).toLocaleDateString()}</div>
                        <div className={org.isExpired ? "text-amber-700 font-medium" : ""}>
                          {org.daysRemaining !== null
                            ? org.daysRemaining > 0
                              ? `${org.daysRemaining}d left`
                              : "Expired"
                            : ""}
                        </div>
                      </div>
                    ) : (
                      "No expiry"
                    )}
                  </td>
                  <td className="px-4 py-3 font-medium text-foreground">
                    {org.memberCount}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setViewing(org)}
                      >
                        <Eye className="mr-1 h-3.5 w-3.5" />
                        Details
                      </Button>
                      <Link href={`/super-admin/features?accountId=${encodeURIComponent(org.id)}`}>
                        <Button variant="outline" size="sm">
                          <Lock className="mr-1 h-3.5 w-3.5" />
                          Features
                        </Button>
                      </Link>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openEdit(org)}
                      >
                        <Pencil className="mr-1 h-3.5 w-3.5" />
                        Edit
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            Page {page} of {totalPages}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {/* Organization Details & Lifecycle Controls Dialog */}
      <Dialog open={Boolean(viewing)} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {viewing?.name}
              {viewing && renderStatusBadge(viewing)}
            </DialogTitle>
            <DialogDescription>
              Organization metadata, expiry controls, and lifecycle actions.
            </DialogDescription>
          </DialogHeader>
          {viewing && (
            <div className="space-y-5">
              <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">Owner</dt>
                  <dd className="font-medium text-foreground">
                    {viewing.ownerName || "—"} ({viewing.ownerEmail || "—"})
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Members / Modules</dt>
                  <dd className="font-medium text-foreground">
                    {viewing.memberCount} members · {viewing.enabledModuleCount}/{viewing.totalModuleCount} modules
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Activation Date</dt>
                  <dd className="text-foreground">
                    {viewing.activatedAt
                      ? new Date(viewing.activatedAt).toLocaleDateString()
                      : "Immediate"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Expiry Date</dt>
                  <dd className="text-foreground">
                    {viewing.expiresAt
                      ? `${new Date(viewing.expiresAt).toLocaleDateString()} (${viewing.daysRemaining}d)`
                      : "No expiry"}
                  </dd>
                </div>
                {viewing.suspensionReason && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">Suspension Reason</dt>
                    <dd className="text-red-600">{viewing.suspensionReason}</dd>
                  </div>
                )}
                {viewing.archiveReason && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">Archive Reason</dt>
                    <dd className="text-muted-foreground">{viewing.archiveReason}</dd>
                  </div>
                )}
              </dl>

              <div className="border-t border-border pt-4">
                <p className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Lifecycle &amp; Expiry Controls
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setExpiryDateInput(
                        viewing.expiresAt ? viewing.expiresAt.slice(0, 10) : "",
                      );
                      setLifecycleModal({
                        org: viewing,
                        operation: "set_expiry",
                        title: `Set Expiry for ${viewing.name}`,
                        description: "Choose a custom UTC expiry date.",
                      });
                    }}
                  >
                    <CalendarClock className="mr-1.5 h-3.5 w-3.5" />
                    Set Expiry
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setExtendDaysInput("30");
                      setLifecycleModal({
                        org: viewing,
                        operation: "extend_expiry",
                        title: `Extend Expiry for ${viewing.name}`,
                        description:
                          "Add days from the current expiry (or today). Does not override manual suspension.",
                      });
                    }}
                  >
                    Extend Expiry
                  </Button>
                  {viewing.expiresAt && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setLifecycleModal({
                          org: viewing,
                          operation: "clear_expiry",
                          title: `Remove Expiry for ${viewing.name}?`,
                          description:
                            "This organization will have no automatic expiry date.",
                        })
                      }
                    >
                      Remove Expiry
                    </Button>
                  )}

                  {viewing.status === "active" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-destructive"
                      onClick={() =>
                        setLifecycleModal({
                          org: viewing,
                          operation: "suspend",
                          title: `Suspend ${viewing.name}?`,
                          description:
                            "Immediately blocks CRM access and pauses autonomous AI/Flows/Automations while preserving all data.",
                        })
                      }
                    >
                      <Ban className="mr-1.5 h-3.5 w-3.5" />
                      Suspend
                    </Button>
                  )}

                  {viewing.status === "suspended" && (
                    <Button
                      size="sm"
                      onClick={() =>
                        setLifecycleModal({
                          org: viewing,
                          operation: "reactivate",
                          title: `Reactivate ${viewing.name}?`,
                          description:
                            "Restores CRM access while preserving existing feature locks.",
                        })
                      }
                      className="bg-primary text-primary-foreground hover:bg-primary-hover"
                    >
                      Reactivate
                    </Button>
                  )}

                  {viewing.status !== "archived" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setLifecycleModal({
                          org: viewing,
                          operation: "archive",
                          title: `Archive ${viewing.name}?`,
                          description:
                            "Excludes organization from active lists and blocks user access while retaining all data.",
                        })
                      }
                    >
                      <Archive className="mr-1.5 h-3.5 w-3.5" />
                      Archive
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() =>
                        setLifecycleModal({
                          org: viewing,
                          operation: "restore",
                          title: `Restore ${viewing.name}?`,
                          description:
                            "Restores organization from archive (expiry rules still apply).",
                        })
                      }
                      className="bg-primary text-primary-foreground hover:bg-primary-hover"
                    >
                      <ArchiveRestore className="mr-1.5 h-3.5 w-3.5" />
                      Restore
                    </Button>
                  )}

                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => void resendActivation(viewing)}
                  >
                    <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                    Resend Owner Activation
                  </Button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Lifecycle Confirmation Dialog */}
      <Dialog
        open={Boolean(lifecycleModal)}
        onOpenChange={(o) => !o && setLifecycleModal(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{lifecycleModal?.title}</DialogTitle>
            <DialogDescription>{lifecycleModal?.description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {lifecycleModal?.operation === "set_expiry" && (
              <div className="space-y-1.5">
                <Label>Expiry Date</Label>
                <Input
                  type="date"
                  value={expiryDateInput}
                  onChange={(e) => setExpiryDateInput(e.target.value)}
                  required
                />
              </div>
            )}
            {lifecycleModal?.operation === "extend_expiry" && (
              <div className="space-y-1.5">
                <Label>Days to Extend</Label>
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  value={extendDaysInput}
                  onChange={(e) => setExtendDaysInput(e.target.value)}
                  required
                />
              </div>
            )}
            {(lifecycleModal?.operation === "suspend" ||
              lifecycleModal?.operation === "archive") && (
              <div className="space-y-1.5">
                <Label>Reason (logged in Audit Trail)</Label>
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Optional administrative reason..."
                />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setLifecycleModal(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={saving}
              onClick={() => void executeLifecycle()}
              className="bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              {saving ? "Applying..." : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Resent Activation Link Dialog */}
      <Dialog
        open={Boolean(resentLink)}
        onOpenChange={(o) => {
          if (!o) {
            setResentLink(null);
            setCopiedLink(false);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Owner Activation Link Generated</DialogTitle>
            <DialogDescription>
              Share this one-time link with the organization owner. Previous unused tokens were invalidated.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Input value={resentLink ?? ""} readOnly className="font-mono text-xs" />
            <Button
              type="button"
              onClick={async () => {
                if (!resentLink) return;
                await navigator.clipboard.writeText(resentLink);
                setCopiedLink(true);
              }}
              className="bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              {copiedLink ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit Organization Metadata Dialog */}
      <Dialog open={Boolean(editing)} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit Organization Details</DialogTitle>
            <DialogDescription>
              Update organization profile metadata. Changes are audit-logged.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveEdit();
            }}
            className="space-y-3"
          >
            <div className="space-y-1">
              <Label>Organization Name</Label>
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Category</Label>
                <Input
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>Plan Label</Label>
                <Input
                  value={editPlan}
                  onChange={(e) => setEditPlan(e.target.value)}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Contact Email</Label>
                <Input
                  value={editContactEmail}
                  onChange={(e) => setEditContactEmail(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label>Contact Phone</Label>
                <Input
                  value={editContactPhone}
                  onChange={(e) => setEditContactPhone(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Internal Notes</Label>
              <textarea
                rows={2}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditing(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={saving}
                className="bg-primary text-primary-foreground hover:bg-primary-hover"
              >
                {saving ? "Saving..." : "Save Changes"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ReauthDialog
        open={reauthOpen}
        onOpenChange={setReauthOpen}
        onSuccess={() => {
          if (pendingRetry) void pendingRetry();
        }}
      />
    </div>
  );
}
