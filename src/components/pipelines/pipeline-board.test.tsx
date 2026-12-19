import React from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Deal, PipelineStage } from "@/types";
import {
  PipelineBoard,
  sortStageDealsNewestFirst,
} from "./pipeline-board";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ defaultCurrency: "INR" }),
}));

vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>();
  return {
    ...actual,
    useTranslations: () => (key: string) => key,
  };
});

vi.mock("./deal-card", () => ({
  DealCard: ({ deal }: { deal: Deal }) => (
    <div data-deal-id={deal.id}>{deal.title}</div>
  ),
}));

const STAGES: PipelineStage[] = [
  {
    id: "stage-new",
    pipeline_id: "pipe-1",
    name: "New Enquiry",
    position: 0,
    color: "#3b82f6",
    is_won: false,
    is_lost: false,
    created_at: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "stage-qualified",
    pipeline_id: "pipe-1",
    name: "Qualified",
    position: 1,
    color: "#10b981",
    is_won: false,
    is_lost: false,
    created_at: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "stage-empty",
    pipeline_id: "pipe-1",
    name: "Closed Won",
    position: 2,
    color: "#f59e0b",
    is_won: true,
    is_lost: false,
    created_at: "2026-01-01T00:00:00.000Z",
  },
];

function makeDeal(
  idx: number,
  overrides: Partial<Deal> = {},
): Deal {
  const createdIso = new Date(
    Date.UTC(2026, 0, 1, 0, 0, idx),
  ).toISOString();
  return {
    id: `deal-${String(idx).padStart(4, "0")}`,
    user_id: "user-1",
    contact_id: `contact-${idx}`,
    pipeline_id: "pipe-1",
    stage_id: "stage-new",
    title: `Lead ${idx}`,
    value: 1000,
    notes: undefined,
    expected_close_date: undefined,
    closed_at: undefined,
    created_at: createdIso,
    updated_at: createdIso,
    stage_entered_at: createdIso,
    ...overrides,
  };
}

describe("sortStageDealsNewestFirst", () => {
  it("orders by stage_entered_at descending and falls back to created_at without mutating input", () => {
    const olderCreatedButNewlyMoved = makeDeal(1, {
      created_at: "2026-01-01T10:00:00.000Z",
      stage_entered_at: "2026-01-05T12:00:00.000Z",
      updated_at: "2026-01-05T12:00:00.000Z",
    });
    const editedOlderLead = makeDeal(2, {
      created_at: "2026-01-02T10:00:00.000Z",
      stage_entered_at: "2026-01-02T10:00:00.000Z",
      // Generic updated_at is newest, must NOT promote this lead
      updated_at: "2026-01-10T00:00:00.000Z",
    });
    const fallbackCreatedOnly = makeDeal(3, {
      created_at: "2026-01-04T10:00:00.000Z",
      stage_entered_at: null,
      updated_at: "2026-01-04T10:00:00.000Z",
    });

    const original = [editedOlderLead, fallbackCreatedOnly, olderCreatedButNewlyMoved];
    const snapshot = original.map((d) => d.id);

    const sorted = sortStageDealsNewestFirst(original);
    expect(sorted.map((d) => d.id)).toEqual([
      olderCreatedButNewlyMoved.id,
      fallbackCreatedOnly.id,
      editedOlderLead.id,
    ]);
    // Input array must remain untouched
    expect(original.map((d) => d.id)).toEqual(snapshot);
  });

  it("places optimistically dragged deals at the top of the destination stage", () => {
    const existingTop = makeDeal(10, {
      stage_id: "stage-qualified",
      stage_entered_at: "2026-01-05T12:00:00.000Z",
    });
    const justMoved = makeDeal(11, {
      stage_id: "stage-qualified",
      stage_entered_at: "2026-01-01T08:00:00.000Z",
    });
    const optimistic = new Map([
      [
        justMoved.id,
        {
          stageId: "stage-qualified",
          atMs: Date.parse("2026-01-06T00:00:00.000Z"),
        },
      ],
    ]);

    const sorted = sortStageDealsNewestFirst(
      [existingTop, justMoved],
      optimistic,
    );
    expect(sorted.map((d) => d.id)).toEqual([justMoved.id, existingTop.id]);
  });
});

describe("PipelineBoard independent column scrolling & scale", () => {
  it.each([1, 20, 100, 500])(
    "renders empty columns alongside %i sample leads with viewport constraint and independent column scroll",
    (count) => {
      const deals = Array.from({ length: count }, (_, i) =>
        makeDeal(i + 1, {
          stage_id: i % 5 === 0 ? "stage-qualified" : "stage-new",
        }),
      );

      const html = renderToString(
        <PipelineBoard
          stages={STAGES}
          deals={deals}
          onDealMoved={vi.fn()}
          onAddDeal={vi.fn()}
          onEditDeal={vi.fn()}
        />,
      );

      // Dynamic viewport constraint and independent column scroll classes
      expect(html).toContain("h-[calc(100dvh-14rem)]");
      expect(html).toContain("lg:h-[calc(100dvh-13.5rem)]");
      expect(html).toContain("pipeline-scroll");
      expect(html).toContain("pipeline-col-scroll");
      expect(html).toContain("overflow-y-auto");
      expect(html).toContain("overscroll-y-contain");
      expect(html).toContain("min-h-0");
      expect(html).toContain("dropDealHere");
      // Dedicated touch drag handle with touch-action:none restricted to handle
      expect(html).toContain("pipeline-touch-handle");
      expect(html).toContain('aria-label="Drag Lead 1"');
      expect(html).toContain('style="touch-action:none"');

      // Newest deal in dataset appears before deal-0001
      const newestId = `deal-${String(count).padStart(4, "0")}`;
      expect(html).toContain(`data-deal-id="${newestId}"`);
      if (count > 1) {
        expect(html.indexOf(`data-deal-id="${newestId}"`)).toBeLessThan(
          html.indexOf('data-deal-id="deal-0001"'),
        );
      }
    },
  );
});
