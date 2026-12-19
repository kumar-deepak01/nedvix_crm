"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  useDroppable,
  useDraggable,
  closestCorners,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type { Deal, PipelineStage } from "@/types";
import { DealCard } from "./deal-card";
import { Button } from "@/components/ui/button";
import { ArrowUp, GripVertical, Plus } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { formatCurrency } from "@/lib/currency";
import { useTranslations } from "next-intl";

interface PipelineBoardProps {
  stages: PipelineStage[];
  deals: Deal[];
  onDealMoved: (dealId: string, newStageId: string) => void;
  onAddDeal: (stageId: string) => void;
  onEditDeal: (deal: Deal) => void;
}

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Pure, non-mutating newest-first sorter for a single Pipeline stage.
 * Orders by actual stage-entry timestamp (`stage_entered_at`) descending,
 * falling back to `created_at` when unavailable. Explicitly ignores
 * generic `updated_at` so unrelated edits never reorder leads.
 */
export function sortStageDealsNewestFirst(
  stageDeals: readonly Deal[],
  optimisticMovedAt?: ReadonlyMap<string, { stageId: string; atMs: number }>,
): Deal[] {
  return [...stageDeals].sort((a, b) => {
    const optA = optimisticMovedAt?.get(a.id);
    const optB = optimisticMovedAt?.get(b.id);
    const entryA =
      optA && optA.stageId === a.stage_id
        ? Math.max(optA.atMs, parseTimestampMs(a.stage_entered_at))
        : parseTimestampMs(a.stage_entered_at);
    const entryB =
      optB && optB.stageId === b.stage_id
        ? Math.max(optB.atMs, parseTimestampMs(b.stage_entered_at))
        : parseTimestampMs(b.stage_entered_at);

    const createdA = parseTimestampMs(a.created_at);
    const createdB = parseTimestampMs(b.created_at);

    const primaryA = entryA || createdA;
    const primaryB = entryB || createdB;
    if (primaryB !== primaryA) return primaryB - primaryA;

    if (createdB !== createdA) return createdB - createdA;
    return b.id.localeCompare(a.id);
  });
}

export function PipelineBoard({
  stages,
  deals,
  onDealMoved,
  onAddDeal,
  onEditDeal,
}: PipelineBoardProps) {
  const { defaultCurrency } = useAuth();
  const [activeDealId, setActiveDealId] = useState<string | null>(null);
  // Tracks local drag-drop stage entry timestamps so a dropped deal
  // immediately renders at the top of the destination column without
  // mutating props or waiting for Realtime.
  const [optimisticMovedAt, setOptimisticMovedAt] = useState<
    Map<string, { stageId: string; atMs: number }>
  >(() => new Map());

  const sortedStages = useMemo(
    () => [...stages].sort((a, b) => a.position - b.position),
    [stages],
  );

  const dealsByStage = useMemo(() => {
    const map = new Map<string, Deal[]>();
    for (const stage of sortedStages) map.set(stage.id, []);
    for (const deal of deals) {
      const bucket = map.get(deal.stage_id);
      if (bucket) bucket.push(deal);
    }
    for (const [stageId, bucket] of map.entries()) {
      map.set(stageId, sortStageDealsNewestFirst(bucket, optimisticMovedAt));
    }
    return map;
  }, [sortedStages, deals, optimisticMovedAt]);

  const sensors = useSensors(
    // Desktop mouse drag anywhere on card (5px activation avoids click/drag conflict).
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // Touch drag restricted to the dedicated 6-dot grip handle via onTouchStart,
    // with delay + tolerance so intentional hold-drag never blocks native scrolling.
    useSensor(TouchSensor, {
      activationConstraint: { delay: 180, tolerance: 8 },
    }),
    // Keyboard drag support: focus a card, Space to pick up, arrows to move,
    // Space to drop, Escape to cancel.
    useSensor(KeyboardSensor),
  );

  const activeDeal = activeDealId
    ? deals.find((d) => d.id === activeDealId) ?? null
    : null;

  function handleDragStart(event: DragStartEvent) {
    setActiveDealId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveDealId(null);
    const { active, over } = event;
    if (!over) return;
    const dealId = String(active.id);
    const targetStageId = String(over.id);

    const deal = deals.find((d) => d.id === dealId);
    if (!deal || deal.stage_id === targetStageId) return;
    if (!sortedStages.some((s) => s.id === targetStageId)) return;

    setOptimisticMovedAt((prev) => {
      const next = new Map(prev);
      next.set(dealId, { stageId: targetStageId, atMs: Date.now() });
      return next;
    });
    onDealMoved(dealId, targetStageId);
  }

  function handleDragCancel() {
    setActiveDealId(null);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      autoScroll={{ threshold: { x: 0.2, y: 0.2 } }}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      {/* Dynamic viewport-constrained board height so every stage column
          has equal height and scrolls its own lead list independently
          without expanding the page or shifting sibling columns. */}
      <div
        className={`flex h-[calc(100dvh-14rem)] min-h-[20rem] flex-col lg:h-[calc(100dvh-13.5rem)] lg:min-h-[24rem] ${
          activeDealId ? "select-none" : ""
        }`}
      >
        {/* snap-x + snap-mandatory on mobile so swipes land the next
            stage cleanly at the viewport edge instead of mid-column.
            Disabled on lg+ where snapping would interfere with the
            natural layout. The board can still overflow horizontally on
            lg+ once a pipeline has many stages (columns keep a 260px
            min-width), so a thin scrollbar stays visible on desktop. */}
        <div className="pipeline-scroll flex min-h-0 flex-1 snap-x snap-mandatory items-stretch gap-3 overflow-x-auto overflow-y-hidden pb-3 lg:snap-none">
          {sortedStages.map((stage) => {
            const stageDeals = dealsByStage.get(stage.id) ?? [];
            const totalValue = stageDeals.reduce(
              (s, d) => s + Number(d.value || 0),
              0,
            );
            return (
              <StageColumn
                key={stage.id}
                stage={stage}
                deals={stageDeals}
                totalValue={totalValue}
                currency={defaultCurrency}
                onAddDeal={onAddDeal}
                onEditDeal={onEditDeal}
              />
            );
          })}
        </div>
      </div>

      <DragOverlay
        dropAnimation={{
          duration: 200,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
        }}
      >
        {activeDeal ? (
          <div className="opacity-90">
            <DealCard
              deal={activeDeal}
              stage={
                sortedStages.find((s) => s.id === activeDeal.stage_id) ?? null
              }
              onEdit={() => {}}
              isOverlay
            />
          </div>
        ) : null}
      </DragOverlay>

      <style jsx>{`
        .pipeline-scroll {
          scroll-behavior: smooth;
          -webkit-overflow-scrolling: touch;
        }
        /* On touch devices the peek/snap layout already signals there's
           more to swipe, so the scrollbar is hidden for a clean look.
           On desktop (mouse) the board can overflow with many stages
           and there is no peek hint, so keep a thin, themed scrollbar
           visible to make the overflow discoverable and usable. */
        @media (hover: none), (pointer: coarse) {
          .pipeline-scroll::-webkit-scrollbar {
            height: 0;
            display: none;
          }
          .pipeline-scroll {
            scrollbar-width: none;
          }
        }
        @media (hover: hover) and (pointer: fine) {
          .pipeline-scroll {
            scrollbar-width: thin;
            scrollbar-color: var(--border) transparent;
          }
          .pipeline-scroll::-webkit-scrollbar {
            height: 8px;
          }
          .pipeline-scroll::-webkit-scrollbar-track {
            background: transparent;
          }
          .pipeline-scroll::-webkit-scrollbar-thumb {
            background-color: var(--border);
            border-radius: 9999px;
          }
          .pipeline-scroll::-webkit-scrollbar-thumb:hover {
            background-color: var(--muted-foreground);
          }
        }
        .pipeline-col-scroll {
          scrollbar-width: thin;
          scrollbar-color: var(--border) transparent;
          -webkit-overflow-scrolling: touch;
        }
        .pipeline-col-scroll::-webkit-scrollbar {
          width: 6px;
        }
        .pipeline-col-scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .pipeline-col-scroll::-webkit-scrollbar-thumb {
          background-color: var(--border);
          border-radius: 9999px;
        }
        .pipeline-col-scroll::-webkit-scrollbar-thumb:hover {
          background-color: var(--muted-foreground);
        }
        /* Show the dedicated touch drag handle on mobile/tablet and
           hybrid touchscreen laptops (any-pointer: coarse), while keeping
           mouse-only desktop cards clean. */
        .pipeline-touch-handle {
          display: none;
        }
        @media (max-width: 1023px), (any-pointer: coarse) {
          .pipeline-touch-handle {
            display: inline-flex;
          }
        }
      `}</style>
    </DndContext>
  );
}

function StageColumn({
  stage,
  deals,
  totalValue,
  currency,
  onAddDeal,
  onEditDeal,
}: {
  stage: PipelineStage;
  deals: Deal[];
  totalValue: number;
  currency: string;
  onAddDeal: (stageId: string) => void;
  onEditDeal: (deal: Deal) => void;
}) {
  const t = useTranslations("Pipelines.board");
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isScrolledDownRef = useRef(false);
  const prevDealIdsRef = useRef<Set<string> | null>(null);
  const [newLeadsCount, setNewLeadsCount] = useState(0);

  const setCombinedRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollContainerRef.current = node;
      setNodeRef(node);
    },
    [setNodeRef],
  );

  // Detect newly arrived leads in this column without force-scrolling
  // an agent who is scrolled down reviewing older leads.
  useEffect(() => {
    const currentIds = new Set(deals.map((d) => d.id));
    if (prevDealIdsRef.current === null) {
      prevDealIdsRef.current = currentIds;
      return;
    }

    let added = 0;
    for (const id of currentIds) {
      if (!prevDealIdsRef.current.has(id)) {
        added += 1;
      }
    }
    prevDealIdsRef.current = currentIds;

    if (added > 0 && isScrolledDownRef.current) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNewLeadsCount((c) => c + added);
    }
  }, [deals]);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const scrolledDown = el.scrollTop > 40;
    isScrolledDownRef.current = scrolledDown;
    if (el.scrollTop <= 16) {
      setNewLeadsCount((c) => (c > 0 ? 0 : c));
    }
  }, []);

  const scrollToTop = useCallback(() => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    setNewLeadsCount(0);
    isScrolledDownRef.current = false;
  }, []);

  return (
    // On mobile each column is `w-[85vw]` (with a reasonable min/max)
    // so the next column's edge peeks in — a "there's more here" hint.
    // snap-start lands each column cleanly when swiping. On lg+ we
    // restore the flex-1 share-the-row behavior. The droppable ref is
    // on the inner scrollable region below — intentionally NOT here, so
    // a drag over the column header doesn't highlight the whole column.
    <div className="flex h-full min-h-0 w-[85vw] min-w-[260px] max-w-[320px] shrink-0 snap-start flex-col rounded-xl border border-border bg-card/60 p-4 lg:w-auto lg:max-w-none lg:flex-1 lg:basis-[260px] lg:shrink lg:snap-none">
      {/* 3px colored top border — sits above the column's padding */}
      <div
        className="-mx-4 -mt-4 h-[3px] shrink-0 rounded-t-xl"
        style={{ backgroundColor: stage.color }}
      />
      <div className="flex shrink-0 items-center justify-between pt-3">
        <h3 className="truncate text-sm font-semibold text-foreground">
          {stage.name}
        </h3>
        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          {deals.length}
        </span>
      </div>
      <p className="shrink-0 text-xs text-muted-foreground">
        {formatCurrency(totalValue, currency)}
      </p>

      {newLeadsCount > 0 && (
        <button
          type="button"
          onClick={scrollToTop}
          className="mt-2 inline-flex shrink-0 items-center justify-center gap-1 self-center rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
        >
          <ArrowUp className="h-3 w-3" />
          New leads ({newLeadsCount})
        </button>
      )}

      <div
        ref={setCombinedRef}
        onScroll={handleScroll}
        className={`pipeline-col-scroll mt-3 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-y-contain rounded-lg pr-1 transition-all ${
          isOver
            ? "bg-primary/5 outline outline-2 outline-dashed outline-primary outline-offset-2"
            : ""
        }`}
      >
        {deals.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-lg border-2 border-dashed border-border py-10 text-xs text-muted-foreground">
            {t("dropDealHere")}
          </div>
        ) : (
          deals.map((deal) => (
            <DraggableDealCard
              key={deal.id}
              deal={deal}
              stage={stage}
              onEdit={onEditDeal}
            />
          ))
        )}
      </div>

      <Button
        variant="ghost"
        size="sm"
        onClick={() => onAddDeal(stage.id)}
        className="mt-3 w-full shrink-0 justify-start border border-dashed border-border bg-transparent text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground"
      >
        <Plus className="mr-1 h-3 w-3" />
        {t("addDeal")}
      </Button>
    </div>
  );
}

function DraggableDealCard({
  deal,
  stage,
  onEdit,
}: {
  deal: Deal;
  stage: PipelineStage;
  onEdit: (deal: Deal) => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: deal.id,
  });

  const handleEdit = useCallback(
    (d: Deal) => {
      if (isDragging) return;
      onEdit(d);
    },
    [isDragging, onEdit],
  );

  return (
    <div
      ref={setNodeRef}
      {...attributes}
      onMouseDown={
        listeners?.onMouseDown as
          | React.MouseEventHandler<HTMLDivElement>
          | undefined
      }
      onKeyDown={
        listeners?.onKeyDown as
          | React.KeyboardEventHandler<HTMLDivElement>
          | undefined
      }
      className={`relative shrink-0 ${isDragging ? "select-none" : ""}`}
      style={{ opacity: isDragging ? 0.3 : 1 }}
    >
      <DealCard deal={deal} stage={stage} onEdit={handleEdit} />
      <button
        type="button"
        aria-label={`Drag ${deal.title}`}
        title="Hold and drag to move stage"
        onTouchStart={
          listeners?.onTouchStart as
            | React.TouchEventHandler<HTMLButtonElement>
            | undefined
        }
        onClick={(e) => e.stopPropagation()}
        style={{ touchAction: "none" }}
        className="pipeline-touch-handle absolute right-1.5 top-1/2 z-10 h-10 w-10 -translate-y-1/2 cursor-grab select-none items-center justify-center rounded-lg border border-border/60 bg-card/85 text-muted-foreground shadow-sm backdrop-blur-sm active:cursor-grabbing active:bg-muted"
      >
        <GripVertical className="h-4 w-4" />
      </button>
    </div>
  );
}
