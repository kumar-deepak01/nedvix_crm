"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { PAGE_SIZE, type PageResult } from "@/lib/supabase/paged-query";
import { createUnreadTracker, type UnreadChange } from "@/lib/inbox/unread-set";

export const CONVERSATION_DELETED_EVENT = "wacrm:conversation-deleted";
export const UNREAD_RESYNC_EVENT = "wacrm:unread-resync";
export const FOCUS_RESYNC_COOLDOWN_MS = 30_000;
export const ACTIVE_RESYNC_INTERVAL_MS = 5 * 60_000;
const MAX_CONSECUTIVE_OVERFLOW_RESYNCS = 2;

export function notifyConversationDeleted(conversationId: string): void {
  if (typeof window === "undefined" || !conversationId) return;
  window.dispatchEvent(
    new CustomEvent(CONVERSATION_DELETED_EVENT, {
      detail: { id: conversationId },
    }),
  );
}

export function notifyUnreadResync(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(UNREAD_RESYNC_EVENT));
}

/**
 * Deterministic ID-ordered keyset pagination for unread conversation IDs.
 * Avoids OFFSET boundary skips and repeated `count: "exact"` scans.
 * Note: multi-page reads across separate HTTP requests are not a single
 * DB snapshot; concurrent updates are reconciled by `createUnreadTracker`.
 */
export async function loadUnreadConversationIds(
  fetchPage: (
    afterId: string | null,
    limit: number,
  ) => PromiseLike<PageResult<{ id: string }>>,
  pageSize = PAGE_SIZE,
): Promise<string[]> {
  const seen = new Set<string>();
  let afterId: string | null = null;
  for (;;) {
    const { data, error } = await fetchPage(afterId, pageSize);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) return [...seen];
    for (const row of data) seen.add(row.id);
    const nextAfterId = data[data.length - 1].id;
    if (nextAfterId === afterId) {
      return [...seen];
    }
    afterId = nextAfterId;
  }
}

/**
 * Count of conversations with at least one unread inbound message for
 * the current account. Used by the sidebar to surface an unread badge
 * on the Inbox nav entry when the user is elsewhere in the app.
 */
export function useTotalUnread(options?: {
  enabled?: boolean;
  accountId?: string | null;
}): number {
  const enabled = options?.enabled !== false;
  const accountId = options?.accountId ?? null;
  const [total, setTotal] = useState(0);

  useEffect(() => {
    // Do not open unfiltered Realtime subscriptions before accountId resolves.
    if (!enabled || !accountId) {
      return;
    }

    const supabase = createClient();
    const tracker = createUnreadTracker();
    let cancelled = false;
    let syncInFlight = false;
    let pendingSync = false;
    let lastSyncAt = 0;
    let consecutiveOverflowResyncs = 0;

    const syncUnread = async () => {
      if (cancelled) return;
      if (syncInFlight) {
        pendingSync = true;
        return;
      }
      syncInFlight = true;
      lastSyncAt = Date.now();
      const gen = tracker.beginSync();
      try {
        const ids = await loadUnreadConversationIds((afterId, limit) => {
          let query = supabase
            .from("conversations")
            .select("id")
            .gt("unread_count", 0)
            .order("id", { ascending: true })
            .limit(limit);
          if (afterId !== null) {
            query = query.gt("id", afterId);
          }
          return query;
        });
        if (cancelled) return;
        const result = tracker.commitSync(gen, ids);
        if (result !== null) {
          setTotal(result.size);
          if (
            result.needsResync &&
            consecutiveOverflowResyncs < MAX_CONSECUTIVE_OVERFLOW_RESYNCS
          ) {
            consecutiveOverflowResyncs += 1;
            pendingSync = true;
          } else {
            consecutiveOverflowResyncs = 0;
          }
        }
      } catch {
        tracker.failSync(gen);
      } finally {
        syncInFlight = false;
        if (!cancelled && pendingSync) {
          pendingSync = false;
          void syncUnread();
        }
      }
    };

    const handleChange = (payload: unknown) => {
      if (cancelled) return;
      const nextSize = tracker.applyRealtime(payload as UnreadChange);
      if (nextSize !== null) {
        setTotal(nextSize);
      }
    };

    const handleLocalDelete = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string }>).detail;
      if (!detail?.id) return;
      handleChange({ eventType: "DELETE", old: { id: detail.id } });
    };

    const handleVisibility = () => {
      if (cancelled || document.visibilityState !== "visible") return;
      if (Date.now() - lastSyncAt >= FOCUS_RESYNC_COOLDOWN_MS) {
        void syncUnread();
      }
    };

    const channelName = `total-unread-realtime:${accountId}`;
    const convFilter = { filter: `account_id=eq.${accountId}` };
    let hasSubscribedOnce = false;

    // Subscribe ONLY to account-filtered INSERT and UPDATE (no unfiltered
    // DELETE listener, preventing cross-tenant conversation IDs from ever
    // reaching the browser). Hard-deletes reconcile via same-tab events,
    // reconnects, throttled focus resync, and 5-minute active-tab sync.
    const channel = supabase
      .channel(channelName)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "conversations", ...convFilter },
        handleChange,
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "conversations", ...convFilter },
        handleChange,
      )
      .subscribe((status) => {
        if (cancelled) return;
        if (status === "SUBSCRIBED") {
          if (hasSubscribedOnce) {
            void syncUnread();
          } else {
            hasSubscribedOnce = true;
          }
        }
      });

    const handleLocalResync = () => {
      if (cancelled) return;
      void syncUnread();
    };

    window.addEventListener(CONVERSATION_DELETED_EVENT, handleLocalDelete);
    window.addEventListener(UNREAD_RESYNC_EVENT, handleLocalResync);
    document.addEventListener("visibilitychange", handleVisibility);
    const activeTimer = setInterval(() => {
      if (
        !cancelled &&
        document.visibilityState === "visible" &&
        Date.now() - lastSyncAt >= ACTIVE_RESYNC_INTERVAL_MS
      ) {
        void syncUnread();
      }
    }, ACTIVE_RESYNC_INTERVAL_MS);

    void syncUnread();

    return () => {
      cancelled = true;
      clearInterval(activeTimer);
      window.removeEventListener(CONVERSATION_DELETED_EVENT, handleLocalDelete);
      window.removeEventListener(UNREAD_RESYNC_EVENT, handleLocalResync);
      document.removeEventListener("visibilitychange", handleVisibility);
      tracker.dispose();
      supabase.removeChannel(channel);
    };
  }, [enabled, accountId]);

  return enabled && accountId ? total : 0;
}
