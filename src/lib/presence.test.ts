import { describe, expect, it, vi } from "vitest";

import {
  OFFLINE_AFTER_MS,
  createPresenceHeartbeatController,
  derivePresence,
  formatLastSeen,
  presenceLabel,
  summarize,
} from "./presence";

// Fixed reference clock so every case is deterministic.
const NOW = new Date("2026-06-22T12:00:00.000Z").getTime();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("derivePresence", () => {
  it("returns the stored status for a fresh heartbeat", () => {
    expect(derivePresence("online", ago(1_000), NOW)).toBe("online");
    expect(derivePresence("away", ago(1_000), NOW)).toBe("away");
  });

  it("reads as offline when the heartbeat is stale", () => {
    expect(derivePresence("online", ago(OFFLINE_AFTER_MS + 1_000), NOW)).toBe(
      "offline",
    );
    // Stored 'away' goes stale to offline too (tab was closed while idle).
    expect(derivePresence("away", ago(OFFLINE_AFTER_MS + 1_000), NOW)).toBe(
      "offline",
    );
  });

  it("treats a missing row or timestamp as offline", () => {
    expect(derivePresence(undefined, null, NOW)).toBe("offline");
    expect(derivePresence("online", null, NOW)).toBe("offline");
    expect(derivePresence("online", "not-a-date", NOW)).toBe("offline");
  });

  it("stays online exactly at the threshold and flips just past it", () => {
    expect(derivePresence("online", ago(OFFLINE_AFTER_MS), NOW)).toBe("online");
    expect(derivePresence("online", ago(OFFLINE_AFTER_MS + 1), NOW)).toBe(
      "offline",
    );
  });
});

describe("formatLastSeen", () => {
  it("describes recent activity coarsely", () => {
    expect(formatLastSeen(ago(10_000), NOW)).toBe("just now");
    expect(formatLastSeen(ago(60_000), NOW)).toBe("1 minute ago");
    expect(formatLastSeen(ago(5 * 60_000), NOW)).toBe("5 minutes ago");
  });

  it("rolls up into hours and days", () => {
    expect(formatLastSeen(ago(60 * 60_000), NOW)).toBe("1 hour ago");
    expect(formatLastSeen(ago(2 * 60 * 60_000), NOW)).toBe("2 hours ago");
    expect(formatLastSeen(ago(24 * 60 * 60_000), NOW)).toBe("1 day ago");
    expect(formatLastSeen(ago(3 * 24 * 60 * 60_000), NOW)).toBe("3 days ago");
  });

  it("falls back gracefully on missing/invalid input", () => {
    expect(formatLastSeen(null, NOW)).toBe("a while ago");
    expect(formatLastSeen("nonsense", NOW)).toBe("a while ago");
  });
});

describe("presenceLabel", () => {
  it("labels each state for the tooltip", () => {
    expect(presenceLabel("online", ago(1_000), NOW)).toBe(
      "Online — active now",
    );
    expect(presenceLabel("away", ago(1_000), NOW)).toBe("Away — idle");
    expect(presenceLabel("offline", ago(2 * 60 * 60_000), NOW)).toBe(
      "Offline — last seen 2 hours ago",
    );
  });
});

describe("summarize", () => {
  it("counts each status", () => {
    expect(
      summarize(["online", "online", "online", "away", "offline"]),
    ).toEqual({ online: 3, away: 1, offline: 1 });
  });

  it("returns zeroes for an empty roster", () => {
    expect(summarize([])).toEqual({ online: 0, away: 0, offline: 0 });
  });
});

describe("createPresenceHeartbeatController", () => {
  it("prevents overlapping touch_presence calls when a slow request is in flight and recovers on completion", async () => {
    let resolveSlow!: (v: { error: null }) => void;
    let nowMs = 10_000;
    const sendBeat = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ error: null }>((res) => {
            resolveSlow = res;
          }),
      )
      .mockResolvedValue({ error: null });

    const ctrl = createPresenceHeartbeatController({
      getStatus: () => "online",
      sendBeat,
      now: () => nowMs,
    });

    const p1 = ctrl.beat();
    expect(ctrl.isInFlight()).toBe(true);
    expect(sendBeat).toHaveBeenCalledTimes(1);

    // 30s interval or focus arrives while slow beat is still pending
    nowMs += 30_000;
    await ctrl.beat();
    await ctrl.beat();
    expect(sendBeat).toHaveBeenCalledTimes(1);

    resolveSlow({ error: null });
    await p1;
    expect(ctrl.isInFlight()).toBe(false);

    // Subsequent beat after slow request finishes succeeds
    nowMs += 30_000;
    await ctrl.beat();
    expect(sendBeat).toHaveBeenCalledTimes(2);
  });

  it("releases the guard on RPC error or thrown exception without infinite retries, and recovers on next beat", async () => {
    let nowMs = 10_000;
    const onError = vi.fn();
    const sendBeat = vi
      .fn()
      .mockRejectedValueOnce(new Error("network timeout"))
      .mockResolvedValueOnce({ error: { message: "rpc failed" } })
      .mockResolvedValueOnce({ error: null });

    const ctrl = createPresenceHeartbeatController({
      getStatus: () => "away",
      sendBeat,
      onError,
      now: () => nowMs,
    });

    await ctrl.beat();
    expect(ctrl.isInFlight()).toBe(false);
    expect(onError).toHaveBeenCalledWith("network timeout");
    expect(sendBeat).toHaveBeenCalledTimes(1);

    nowMs += 30_000;
    await ctrl.beat();
    expect(ctrl.isInFlight()).toBe(false);
    expect(onError).toHaveBeenCalledWith("rpc failed");
    expect(sendBeat).toHaveBeenCalledTimes(2);

    nowMs += 30_000;
    await ctrl.beat();
    expect(ctrl.isInFlight()).toBe(false);
    expect(sendBeat).toHaveBeenCalledTimes(3);
  });

  it("coalesces repeated focus and visibility events within 1s and stops logging after dispose", async () => {
    let nowMs = 10_000;
    let rejectPending!: (err: Error) => void;
    const onError = vi.fn();
    const sendBeat = vi
      .fn()
      .mockResolvedValueOnce({ error: null })
      .mockImplementationOnce(
        () =>
          new Promise((_, rej) => {
            rejectPending = rej;
          }),
      );

    const ctrl = createPresenceHeartbeatController({
      getStatus: () => "online",
      sendBeat,
      onError,
      now: () => nowMs,
    });

    // visibilitychange + focus in same frame (< 1s)
    await ctrl.beat();
    nowMs += 200;
    await ctrl.beat();
    expect(sendBeat).toHaveBeenCalledTimes(1);

    // After 1s+, next beat starts and then component unmounts / account changes
    nowMs += 2_000;
    const p2 = ctrl.beat();
    ctrl.dispose();
    await ctrl.beat(); // ignored after dispose
    expect(sendBeat).toHaveBeenCalledTimes(2);

    rejectPending(new Error("late unmount error"));
    await p2;
    expect(onError).not.toHaveBeenCalled();
  });

  it("aborts a never-settling touch_presence RPC on timeout, cleans up timers, ignores late resolution, and recovers on next beat", async () => {
    vi.useFakeTimers();
    try {
      let nowMs = 10_000;
      let capturedSignal: AbortSignal | null = null;
      let resolveLate!: (v: { error: null }) => void;
      const onError = vi.fn();
      const sendBeat = vi
        .fn()
        .mockImplementationOnce((_status: string, signal: AbortSignal) => {
          capturedSignal = signal;
          // Never settles on its own
          return new Promise<{ error: null }>((res) => {
            resolveLate = res;
          });
        })
        .mockResolvedValueOnce({ error: null });

      const ctrl = createPresenceHeartbeatController({
        getStatus: () => "online",
        sendBeat,
        onError,
        now: () => nowMs,
        timeoutMs: 10_000,
      });

      const p1 = ctrl.beat();
      expect(ctrl.isInFlight()).toBe(true);
      expect(capturedSignal!.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(10_000);
      await p1;

      expect(capturedSignal!.aborted).toBe(true);
      expect(ctrl.isInFlight()).toBe(false);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);

      // Late resolution after abort must not break state or trigger errors
      resolveLate({ error: null });
      await Promise.resolve();

      // Next 30s heartbeat recovers cleanly
      nowMs += 30_000;
      await ctrl.beat();
      expect(sendBeat).toHaveBeenCalledTimes(2);
      expect(ctrl.isInFlight()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts in-flight touch_presence and clears timers on dispose (unmount / account switch)", async () => {
    vi.useFakeTimers();
    try {
      let capturedSignal: AbortSignal | null = null;
      const onError = vi.fn();
      const sendBeat = vi.fn((_status: string, signal: AbortSignal) => {
        capturedSignal = signal;
        return new Promise<{ error: null }>(() => {});
      });

      const ctrl = createPresenceHeartbeatController({
        getStatus: () => "online",
        sendBeat,
        onError,
        timeoutMs: 10_000,
      });

      const p1 = ctrl.beat();
      expect(capturedSignal!.aborted).toBe(false);
      ctrl.dispose();
      await p1;

      expect(capturedSignal!.aborted).toBe(true);
      expect(ctrl.isInFlight()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
