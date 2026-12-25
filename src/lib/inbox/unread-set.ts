export type UnreadChange =
  | { eventType: "DELETE"; old: { id?: string } }
  | { eventType: "INSERT" | "UPDATE"; new: { id: string; unread_count?: number | null } };

export function applyUnreadChange(unreadIds: Set<string>, change: UnreadChange): void {
  if (change.eventType === "DELETE") {
    if (change.old.id) unreadIds.delete(change.old.id);
    return;
  }
  if ((change.new.unread_count ?? 0) > 0) unreadIds.add(change.new.id);
  else unreadIds.delete(change.new.id);
}

export const MAX_BUFFERED_DELTAS = 1000;

export interface UnreadSyncCommitResult {
  size: number;
  needsResync: boolean;
}

export interface UnreadTracker {
  beginSync: () => number;
  commitSync: (
    generation: number,
    snapshotIds: readonly string[],
  ) => UnreadSyncCommitResult | null;
  failSync: (generation: number) => void;
  applyRealtime: (change: UnreadChange) => number | null;
  has: (id: string) => boolean;
  size: () => number;
  dispose: () => void;
}

/**
 * Coordinates async unread-ID snapshots with live Realtime deltas.
 * Deltas arriving while a snapshot query is in flight are applied
 * immediately for zero-delay UI updates AND buffered by conversation ID
 * so `commitSync` reconciles them on top of the snapshot without losing
 * inserts, mark-as-read updates, or same-tab deletes.
 * If more than `MAX_BUFFERED_DELTAS` distinct IDs arrive mid-sync,
 * `needsResync` is flagged so the caller can schedule a follow-up sync
 * rather than committing an incomplete delta buffer.
 */
export function createUnreadTracker(
  maxBufferedDeltas = MAX_BUFFERED_DELTAS,
): UnreadTracker {
  const unreadIds = new Set<string>();
  const bufferedDeltas = new Map<string, UnreadChange>();
  let syncing = false;
  let overflowed = false;
  let generation = 0;
  let disposed = false;

  const bufferDelta = (id: string, change: UnreadChange) => {
    if (!bufferedDeltas.has(id) && bufferedDeltas.size >= maxBufferedDeltas) {
      overflowed = true;
      const oldest = bufferedDeltas.keys().next().value;
      if (oldest !== undefined) bufferedDeltas.delete(oldest);
    }
    // Re-insert so Map iteration order reflects most recent per-ID update
    bufferedDeltas.delete(id);
    bufferedDeltas.set(id, change);
  };

  return {
    beginSync: () => {
      if (disposed) return -1;
      syncing = true;
      overflowed = false;
      generation += 1;
      bufferedDeltas.clear();
      return generation;
    },
    commitSync: (gen, snapshotIds) => {
      if (disposed || gen !== generation) return null;
      unreadIds.clear();
      for (const id of snapshotIds) unreadIds.add(id);
      for (const delta of bufferedDeltas.values()) {
        applyUnreadChange(unreadIds, delta);
      }
      const needsResync = overflowed;
      overflowed = false;
      bufferedDeltas.clear();
      syncing = false;
      return { size: unreadIds.size, needsResync };
    },
    failSync: (gen) => {
      if (disposed || gen !== generation) return;
      overflowed = false;
      bufferedDeltas.clear();
      syncing = false;
    },
    applyRealtime: (change) => {
      if (disposed) return null;
      const id = change.eventType === "DELETE" ? change.old.id : change.new.id;
      if (!id) return null;

      if (syncing) {
        bufferDelta(id, change);
      }
      applyUnreadChange(unreadIds, change);
      return unreadIds.size;
    },
    has: (id) => unreadIds.has(id),
    size: () => unreadIds.size,
    dispose: () => {
      disposed = true;
      syncing = false;
      overflowed = false;
      generation += 1;
      bufferedDeltas.clear();
      unreadIds.clear();
    },
  };
}
