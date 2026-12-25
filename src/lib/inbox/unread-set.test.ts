import { describe, expect, it } from "vitest";
import { applyUnreadChange, createUnreadTracker } from "./unread-set";

describe("applyUnreadChange", () => {
  it("adds a conversation that gains unread messages", () => {
    const ids = new Set<string>();
    applyUnreadChange(ids, { eventType: "INSERT", new: { id: "c1", unread_count: 2 } });
    expect([...ids]).toEqual(["c1"]);
  });

  it("removes a conversation once it is read", () => {
    const ids = new Set(["c1"]);
    applyUnreadChange(ids, { eventType: "UPDATE", new: { id: "c1", unread_count: 0 } });
    expect(ids.size).toBe(0);
  });

  it("removes a deleted conversation", () => {
    const ids = new Set(["c1", "c2"]);
    applyUnreadChange(ids, { eventType: "DELETE", old: { id: "c1" } });
    expect([...ids]).toEqual(["c2"]);
  });

  it("treats a null unread_count as read", () => {
    const ids = new Set(["c1"]);
    applyUnreadChange(ids, { eventType: "UPDATE", new: { id: "c1", unread_count: null } });
    expect(ids.size).toBe(0);
  });
});

describe("createUnreadTracker", () => {
  it("preserves INSERT, UPDATE (mark-as-read), and DELETE deltas received while initial snapshot is pending", () => {
    const tracker = createUnreadTracker();
    const gen = tracker.beginSync();

    // Live deltas arrive before snapshot resolves:
    // c2 becomes unread, c1 (in snapshot) is marked read
    expect(tracker.applyRealtime({ eventType: "INSERT", new: { id: "c2", unread_count: 1 } })).toBe(1);
    expect(tracker.applyRealtime({ eventType: "UPDATE", new: { id: "c1", unread_count: 0 } })).toBe(1);
    const result = tracker.commitSync(gen, ["c1", "c4"]);
    expect(result).toEqual({ size: 2, needsResync: false }); // c2 + c4; c1 stays read
    expect(tracker.has("c1")).toBe(false);
    expect(tracker.has("c2")).toBe(true);
    expect(tracker.has("c4")).toBe(true);
  });

  it("prevents deleted conversations from being restored by a stale reconnect snapshot", () => {
    const tracker = createUnreadTracker();
    const g1 = tracker.beginSync();
    expect(tracker.commitSync(g1, ["c1", "c2"])).toEqual({ size: 2, needsResync: false });

    // Reconnect resync starts while c1 is deleted locally and event arrives first
    const g2 = tracker.beginSync();
    expect(tracker.applyRealtime({ eventType: "DELETE", old: { id: "c1" } })).toBe(1);
    // Duplicate DELETE is idempotent
    expect(tracker.applyRealtime({ eventType: "DELETE", old: { id: "c1" } })).toBe(1);

    // Stale snapshot still includes c1 -> reconciled result must NOT restore c1
    expect(tracker.commitSync(g2, ["c1", "c2"])).toEqual({ size: 1, needsResync: false });
    expect(tracker.has("c1")).toBe(false);
    expect(tracker.has("c2")).toBe(true);
  });

  it("reconciles cross-session deletions when a fresh snapshot omits the deleted conversation", () => {
    const tracker = createUnreadTracker();
    const g1 = tracker.beginSync();
    expect(tracker.commitSync(g1, ["c1", "c2"])).toEqual({ size: 2, needsResync: false });

    // Another session deleted c1; next resync snapshot only contains c2
    const g2 = tracker.beginSync();
    expect(tracker.commitSync(g2, ["c2"])).toEqual({ size: 1, needsResync: false });
    expect(tracker.has("c1")).toBe(false);
    expect(tracker.has("c2")).toBe(true);
  });

  it("flags needsResync when buffered deltas exceed maxBufferedDeltas and clears flag on clean sync", () => {
    const tracker = createUnreadTracker(3);
    const g1 = tracker.beginSync();

    // 4 distinct IDs overflow buffer of 3
    tracker.applyRealtime({ eventType: "INSERT", new: { id: "c1", unread_count: 1 } });
    tracker.applyRealtime({ eventType: "INSERT", new: { id: "c2", unread_count: 1 } });
    tracker.applyRealtime({ eventType: "INSERT", new: { id: "c3", unread_count: 1 } });
    tracker.applyRealtime({ eventType: "INSERT", new: { id: "c4", unread_count: 1 } });

    const overflowResult = tracker.commitSync(g1, []);
    expect(overflowResult?.needsResync).toBe(true);

    // Follow-up clean sync clears needsResync
    const g2 = tracker.beginSync();
    const cleanResult = tracker.commitSync(g2, ["c1", "c2", "c3", "c4"]);
    expect(cleanResult).toEqual({ size: 4, needsResync: false });
  });

  it("drops stale snapshots after dispose (account switch or unmount)", () => {
    const tracker = createUnreadTracker();
    const gen = tracker.beginSync();
    tracker.dispose();

    expect(tracker.commitSync(gen, ["c1", "c2"])).toBeNull();
    expect(tracker.applyRealtime({ eventType: "INSERT", new: { id: "c3", unread_count: 1 } })).toBeNull();
    expect(tracker.size()).toBe(0);
  });
});
