import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@/types";
import { mergeFetchedPage } from "./optimistic-messages";
import {
  createInboxPollingController,
  INBOX_POLL_INTERVAL_MS,
} from "./polling-fallback";

function makeMsg(overrides: Partial<Message> & { id: string }): Message {
  return {
    conversation_id: "conv-1",
    sender_type: "customer",
    sender_id: undefined,
    content_type: "text",
    content_text: "hello",
    media_url: undefined,
    status: "delivered",
    created_at: "2026-12-25T10:00:00.000Z",
    ...overrides,
  };
}

describe("Inbox 5s visible-tab polling fallback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("polls every 5s only while visible, fetches once on visibility return, and clears timers on dispose", () => {
    let visible = true;
    const onPoll = vi.fn();
    const controller = createInboxPollingController({
      onPoll,
      isVisible: () => visible,
    });

    expect(INBOX_POLL_INTERVAL_MS).toBe(5_000);
    controller.start();
    expect(controller.isTimerActive()).toBe(true);
    expect(onPoll).toHaveBeenCalledTimes(0);

    // Every 5 seconds while visible
    vi.advanceTimersByTime(5_000);
    expect(onPoll).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(onPoll).toHaveBeenCalledTimes(3);

    // Tab hidden -> timer stops immediately, no polls while hidden
    visible = false;
    controller.handleVisibilityChange(false);
    expect(controller.isTimerActive()).toBe(false);
    vi.advanceTimersByTime(20_000);
    expect(onPoll).toHaveBeenCalledTimes(3);

    // Tab becomes visible again -> fetches once immediately and resumes 5s timer
    visible = true;
    controller.handleVisibilityChange(true);
    expect(onPoll).toHaveBeenCalledTimes(4);
    expect(controller.isTimerActive()).toBe(true);

    vi.advanceTimersByTime(5_000);
    expect(onPoll).toHaveBeenCalledTimes(5);

    // Dispose on unmount -> clears timer and ignores further visibility events
    controller.dispose();
    expect(controller.isTimerActive()).toBe(false);
    controller.handleVisibilityChange(false);
    controller.handleVisibilityChange(true);
    vi.advanceTimersByTime(15_000);
    expect(onPoll).toHaveBeenCalledTimes(5);
  });

  it("merges fetched messages by id with no duplicates and preserves reference when unchanged", () => {
    const m1 = makeMsg({ id: "m-1", created_at: "2026-12-25T10:00:00.000Z" });
    const m2 = makeMsg({ id: "m-2", created_at: "2026-12-25T10:01:00.000Z" });
    const prev = [m1, m2];

    // Identical poll response -> exact same reference (prevents flicker / scroll jump)
    const unchanged = mergeFetchedPage(
      prev,
      [
        makeMsg({ id: "m-1", created_at: "2026-12-25T10:00:00.000Z" }),
        makeMsg({ id: "m-2", created_at: "2026-12-25T10:01:00.000Z" }),
      ],
      "conv-1",
    );
    expect(unchanged).toBe(prev);

    // New message arrives + overlap with m1/m2 -> deduplicated by id
    const m3 = makeMsg({
      id: "m-3",
      content_text: "new reply",
      created_at: "2026-12-25T10:02:00.000Z",
    });
    const merged = mergeFetchedPage(prev, [m1, m2, m3], "conv-1");
    expect(merged.map((m) => m.id)).toEqual(["m-1", "m-2", "m-3"]);
  });

  it("guards against loading flicker, overlapping requests, stale responses, and scroll jumps", () => {
    const threadSrc = readFileSync(
      resolve(process.cwd(), "src/components/inbox/message-thread.tsx"),
      "utf8",
    );
    const listSrc = readFileSync(
      resolve(process.cwd(), "src/components/inbox/conversation-list.tsx"),
      "utf8",
    );

    expect(threadSrc).toContain("if (!isConversationSwitch && inFlightMessagesRef.current)");
    expect(threadSrc).toContain("if (isConversationSwitch) {");
    expect(threadSrc).toContain("if (cancelled || seq !== messagesFetchSeqRef.current) return;");
    expect(threadSrc).toContain("if (isNearBottomRef.current) {");

    expect(listSrc).toContain("if (!isAccountChange && inFlightRef.current)");
    expect(listSrc).toContain("if (isAccountChange) {");
    expect(listSrc).toContain("if (cancelled || seq !== requestSeqRef.current) return;");
  });
});
