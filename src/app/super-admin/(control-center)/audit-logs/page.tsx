"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, AlertCircle, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface AuditLogRow {
  id: string;
  action: string;
  actorUserId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  targetAccountId: string | null;
  targetUserId: string | null;
  targetEmail: string | null;
  previousState: Record<string, unknown> | null;
  newState: Record<string, unknown> | null;
  requestId: string | null;
  createdAt: string;
}

export default function SuperAdminAuditLogsPage() {
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState("");

  const load = useCallback(async (filter = "") => {
    setLoading(true);
    setError(null);
    try {
      const qs = filter.trim()
        ? `?action=${encodeURIComponent(filter.trim())}`
        : "";
      const res = await fetch(`/api/super-admin/audit-logs${qs}`, {
        cache: "no-store",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error || "Failed to load activity logs.");
        setLoading(false);
        return;
      }
      setLogs(body.logs ?? []);
    } catch {
      setError("Network error while loading activity logs.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">
            Activity Logs
          </h2>
          <p className="text-sm text-muted-foreground">
            Immutable audit trail of privileged platform administrator actions.
          </p>
        </div>
        <Button onClick={() => load(actionFilter)} variant="outline" size="sm">
          <RefreshCw className="mr-2 h-4 w-4" />
          Refresh
        </Button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void load(actionFilter);
        }}
        className="flex max-w-md items-center gap-2"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            placeholder="Filter by action (e.g. platform_admin)"
            className="pl-9"
          />
        </div>
        <Button type="submit" variant="outline" size="sm">
          Filter
        </Button>
      </form>

      {loading ? (
        <div className="h-56 animate-pulse rounded-xl border border-border bg-card" />
      ) : error ? (
        <div className="rounded-xl border border-destructive/30 bg-card p-6">
          <div className="flex items-center gap-2 text-destructive">
            <AlertCircle className="h-5 w-5" />
            <span className="font-medium">{error}</span>
          </div>
        </div>
      ) : logs.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-10 text-center">
          <Activity className="mx-auto h-8 w-8 text-muted-foreground" />
          <p className="mt-2 text-sm font-medium text-foreground">
            No audit log entries recorded yet
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-card-2 text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Administrator</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">State Change</th>
                <th className="px-4 py-3">Request ID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {logs.map((log) => (
                <tr key={log.id} className="align-top hover:bg-muted/30">
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                    {new Date(log.createdAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs font-semibold text-foreground">
                    {log.action}
                  </td>
                  <td className="px-4 py-3 text-xs text-foreground">
                    {log.actorEmail || log.actorName || log.actorUserId || "System"}
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    {log.targetEmail || log.targetUserId || log.targetAccountId || "—"}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-muted-foreground">
                    {log.previousState && (
                      <div>prev: {JSON.stringify(log.previousState)}</div>
                    )}
                    {log.newState && (
                      <div className="text-foreground">
                        next: {JSON.stringify(log.newState)}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-muted-foreground">
                    {log.requestId ? log.requestId.slice(0, 8) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
