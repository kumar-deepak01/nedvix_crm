"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Crown,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  UserCheck,
  UserX,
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
import type { PlatformRole } from "@/lib/platform/admin-auth";

interface AdminRow {
  userId: string;
  fullName: string | null;
  email: string | null;
  emailVerified: boolean;
  role: PlatformRole;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export default function PlatformAdminsPage() {
  const [admins, setAdmins] = useState<AdminRow[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string>("");
  const [currentUserRole, setCurrentUserRole] = useState<PlatformRole>("admin");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  // Add dialog
  const [addOpen, setAddOpen] = useState(false);
  const [addIdentifier, setAddIdentifier] = useState("");
  const [addRole, setAddRole] = useState<PlatformRole>("admin");
  const [submitting, setSubmitting] = useState(false);

  // Confirm mutation dialog
  const [pendingAction, setPendingAction] = useState<{
    target: AdminRow;
    operation: "update_role" | "deactivate" | "reactivate";
    nextRole?: PlatformRole;
    title: string;
    description: string;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/super-admin/admins", { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error || "Failed to load platform administrators.");
        setLoading(false);
        return;
      }
      setAdmins(body.admins ?? []);
      setCurrentUserId(body.currentUserId ?? "");
      setCurrentUserRole(body.currentUserRole ?? "admin");
    } catch {
      setError("Network error while loading platform administrators.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return admins;
    return admins.filter(
      (a) =>
        (a.fullName ?? "").toLowerCase().includes(q) ||
        (a.email ?? "").toLowerCase().includes(q) ||
        a.role.toLowerCase().includes(q),
    );
  }, [admins, search]);

  const isOwner = currentUserRole === "owner";

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = addIdentifier.trim();
    if (!val) return;
    setSubmitting(true);
    try {
      const isUuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          val,
        );
      const res = await fetch("/api/super-admin/admins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          isUuid ? { userId: val, role: addRole } : { email: val, role: addRole },
        ),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(body?.error || "Could not add platform administrator.");
        return;
      }
      toast.success("Platform administrator added.");
      setAddOpen(false);
      setAddIdentifier("");
      setAddRole("admin");
      await load();
    } catch {
      toast.error("Network error while adding administrator.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmMutation = async () => {
    if (!pendingAction) return;
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/super-admin/admins/${encodeURIComponent(pendingAction.target.userId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operation: pendingAction.operation,
            role: pendingAction.nextRole,
          }),
        },
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(body?.error || "Action failed.");
        return;
      }
      toast.success("Platform administrator updated.");
      setPendingAction(null);
      await load();
    } catch {
      toast.error("Network error while updating administrator.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">
            Platform Administrators
          </h2>
          <p className="text-sm text-muted-foreground">
            Manage verified company administrators with access to the NEDVIXCRM Control Center.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button onClick={load} variant="outline" size="sm">
            <RefreshCw className="mr-2 h-4 w-4" />
            Refresh
          </Button>
          {isOwner && (
            <Button
              onClick={() => setAddOpen(true)}
              size="sm"
              className="bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              <Plus className="mr-2 h-4 w-4" />
              Add Administrator
            </Button>
          )}
        </div>
      </div>

      {!isOwner && (
        <div className="rounded-lg border border-border bg-card-2 px-4 py-3 text-xs text-muted-foreground">
          You have <strong className="text-foreground">admin</strong> read access. Only active platform <strong className="text-foreground">owners</strong> can add, modify, or deactivate platform administrators.
        </div>
      )}

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name, email, or role..."
          className="pl-9"
        />
      </div>

      {loading ? (
        <div className="h-56 animate-pulse rounded-xl border border-border bg-card" />
      ) : error ? (
        <div className="rounded-xl border border-destructive/30 bg-card p-6">
          <div className="flex items-center gap-2 text-destructive">
            <AlertCircle className="h-5 w-5" />
            <span className="font-medium">{error}</span>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-10 text-center">
          <UserCheck className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-2 text-sm font-medium text-foreground">
            No administrators match your filter
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-card-2 text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Administrator</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3">Last Updated</th>
                {isOwner && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {filtered.map((row) => {
                const isSelf = row.userId === currentUserId;
                return (
                  <tr key={row.userId} className="hover:bg-muted/30">
                    <td className="px-4 py-3">
                      <div className="font-medium text-foreground">
                        {row.fullName || "Unnamed User"}
                        {isSelf && (
                          <span className="ml-2 rounded bg-primary-soft px-1.5 py-0.5 text-[10px] font-semibold text-foreground">
                            You
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {row.email || row.userId}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-semibold capitalize text-foreground">
                        {row.role === "owner" ? (
                          <Crown className="h-3 w-3 text-primary" />
                        ) : (
                          <Shield className="h-3 w-3 text-primary" />
                        )}
                        {row.role}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {row.isActive ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                          <ShieldCheck className="h-3 w-3" /> Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                          <UserX className="h-3 w-3" /> Inactive
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      {new Date(row.createdAt).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      {new Date(row.updatedAt).toLocaleDateString()}
                    </td>
                    {isOwner && (
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setPendingAction({
                                target: row,
                                operation: "update_role",
                                nextRole: row.role === "owner" ? "admin" : "owner",
                                title: `Change role for ${row.email || row.userId}?`,
                                description: `Change platform role from "${row.role}" to "${row.role === "owner" ? "admin" : "owner"}". Demoting the final active owner is blocked.`,
                              })
                            }
                          >
                            Make {row.role === "owner" ? "Admin" : "Owner"}
                          </Button>
                          {row.isActive ? (
                            <Button
                              variant="outline"
                              size="sm"
                              className="text-destructive hover:text-destructive"
                              onClick={() =>
                                setPendingAction({
                                  target: row,
                                  operation: "deactivate",
                                  title: `Deactivate ${row.email || row.userId}?`,
                                  description:
                                    "They will immediately lose Control Center access. Deactivating the final active owner is blocked.",
                                })
                              }
                            >
                              Deactivate
                            </Button>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setPendingAction({
                                  target: row,
                                  operation: "reactivate",
                                  title: `Reactivate ${row.email || row.userId}?`,
                                  description:
                                    "They will regain Control Center access with their existing platform role.",
                                })
                              }
                            >
                              Reactivate
                            </Button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Add Administrator Dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Platform Administrator</DialogTitle>
            <DialogDescription>
              Grant Control Center access to an existing, email-verified Supabase Auth user.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleAdd} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="sa-admin-id">Verified Email Address or User UUID</Label>
              <Input
                id="sa-admin-id"
                value={addIdentifier}
                onChange={(e) => setAddIdentifier(e.target.value)}
                placeholder="admin@nedvixventures.online or UUID"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="sa-admin-role">Platform Role</Label>
              <select
                id="sa-admin-role"
                value={addRole}
                onChange={(e) => setAddRole(e.target.value as PlatformRole)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="admin">admin — Standard platform administrator</option>
                <option value="owner">owner — Full platform owner</option>
              </select>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setAddOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                className="bg-primary text-primary-foreground hover:bg-primary-hover"
              >
                {submitting ? "Adding..." : "Grant Access"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Confirm Mutation Dialog */}
      <Dialog
        open={Boolean(pendingAction)}
        onOpenChange={(open) => !open && setPendingAction(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{pendingAction?.title}</DialogTitle>
            <DialogDescription>{pendingAction?.description}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingAction(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={submitting}
              onClick={handleConfirmMutation}
              className="bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              {submitting ? "Applying..." : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
