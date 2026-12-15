"use client";

import type { Deal, PipelineStage } from "@/types";
import { LeadTemperatureBadge, LeadScoreBadge } from "./lead-temperature-badge";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/currency";
import { useAuth } from "@/hooks/use-auth";
import { ArrowUpDown, Eye, MessageSquare, Pencil, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

interface PipelineListViewProps {
  deals: Deal[];
  stages: PipelineStage[];
  totalCount: number;
  page: number;
  pageSize: number;
  sortBy: string;
  sortDir: "asc" | "desc";
  onSortChange: (col: string) => void;
  onPageChange: (page: number) => void;
  onSelectDeal: (deal: Deal) => void;
  onEditDeal: (deal: Deal) => void;
  canWrite: boolean;
}

function formatDateTime(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function PipelineListView({
  deals,
  stages,
  totalCount,
  page,
  pageSize,
  sortBy,
  sortDir,
  onSortChange,
  onPageChange,
  onSelectDeal,
  onEditDeal,
  canWrite,
}: PipelineListViewProps) {
  const { defaultCurrency } = useAuth();
  const stageMap = new Map(stages.map((s) => [s.id, s]));
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const renderSortBtn = (col: string, label: string) => (
    <button
      type="button"
      onClick={() => onSortChange(col)}
      className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
    >
      {label}
      <ArrowUpDown
        className={`size-3 ${sortBy === col ? "text-primary" : "opacity-50"}`}
        aria-label={sortBy === col ? `Sorted ${sortDir}` : undefined}
      />
    </button>
  );

  if (deals.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-card p-10 text-center">
        <p className="text-sm font-medium text-foreground">No leads match the selected filters</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Try switching to &ldquo;All Active Leads&rdquo; or broadening the date range.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-3.5 py-2.5">{renderSortBtn("title", "Lead / Deal")}</th>
              <th className="px-3.5 py-2.5">Phone</th>
              <th className="px-3.5 py-2.5">Temperature</th>
              <th className="px-3.5 py-2.5">{renderSortBtn("lead_score", "Score")}</th>
              <th className="px-3.5 py-2.5">Stage</th>
              <th className="px-3.5 py-2.5">{renderSortBtn("value", "Value")}</th>
              <th className="px-3.5 py-2.5">{renderSortBtn("created_at", "Created")}</th>
              <th className="px-3.5 py-2.5">{renderSortBtn("last_customer_activity_at", "Last Activity")}</th>
              <th className="px-3.5 py-2.5">Agent</th>
              <th className="px-3.5 py-2.5">Source</th>
              <th className="px-3.5 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {deals.map((deal) => {
              const stage = stageMap.get(deal.stage_id);
              return (
                <tr
                  key={deal.id}
                  onClick={() => onSelectDeal(deal)}
                  className="cursor-pointer transition-colors hover:bg-muted/40"
                >
                  <td className="px-3.5 py-2.5">
                    <div className="font-medium text-foreground">
                      {deal.contact?.name || deal.title}
                    </div>
                    {deal.contact?.name && (
                      <div className="text-xs text-muted-foreground truncate max-w-[200px]">
                        {deal.title}
                      </div>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 text-xs text-muted-foreground tabular-nums">
                    {deal.contact?.phone || "—"}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <LeadTemperatureBadge temperature={deal.lead_temperature} />
                  </td>
                  <td className="px-3.5 py-2.5">
                    <LeadScoreBadge score={deal.lead_score} />
                  </td>
                  <td className="px-3.5 py-2.5">
                    {stage ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <span
                          className="size-2 rounded-full shrink-0"
                          style={{ backgroundColor: stage.color }}
                        />
                        {stage.name}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 text-xs font-medium tabular-nums text-foreground">
                    {formatCurrency(Number(deal.value || 0), deal.currency || defaultCurrency)}
                  </td>
                  <td className="px-3.5 py-2.5 text-xs text-muted-foreground whitespace-nowrap">
                    {formatDateTime(deal.created_at)}
                  </td>
                  <td className="px-3.5 py-2.5 text-xs text-muted-foreground whitespace-nowrap">
                    {formatDateTime(deal.last_customer_activity_at)}
                  </td>
                  <td className="px-3.5 py-2.5 text-xs text-muted-foreground">
                    {deal.assignee?.full_name || "Unassigned"}
                  </td>
                  <td className="px-3.5 py-2.5 text-xs capitalize text-muted-foreground">
                    {deal.source || "manual"}
                  </td>
                  <td
                    className="px-3.5 py-2.5 text-right whitespace-nowrap"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="inline-flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        onClick={() => onSelectDeal(deal)}
                        title="Lead Insights"
                      >
                        <Eye className="size-3.5" />
                      </Button>
                      {deal.conversation_id && (
                        <Link
                          href={`/inbox?c=${encodeURIComponent(deal.conversation_id)}`}
                          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                          title="Open conversation"
                        >
                          <MessageSquare className="size-3.5" />
                        </Link>
                      )}
                      {canWrite && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          onClick={() => onEditDeal(deal)}
                          title="Edit deal"
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, totalCount)} of{" "}
          {totalCount} leads
        </span>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            className="h-7 px-2"
          >
            <ChevronLeft className="size-3.5" />
            Prev
          </Button>
          <span className="px-2 tabular-nums">
            Page {page} of {totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
            className="h-7 px-2"
          >
            Next
            <ChevronRight className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
