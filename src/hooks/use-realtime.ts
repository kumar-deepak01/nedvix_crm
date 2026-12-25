"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { recordRealtimeStatus } from "@/lib/performance/client-metrics";
import type { Message, Conversation } from "@/types";
import type { RealtimeChannel } from "@supabase/supabase-js";

interface RealtimeEvent<T> {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new: T;
  old: Partial<T>;
}

interface UseRealtimeOptions {
  channelName: string;
  accountId?: string | null;
  onMessageEvent?: (event: RealtimeEvent<Message>) => void;
  onConversationEvent?: (event: RealtimeEvent<Conversation>) => void;
  enabled?: boolean;
}

export function useRealtime({
  channelName,
  accountId = null,
  onMessageEvent,
  onConversationEvent,
  enabled = true,
}: UseRealtimeOptions) {
  const channelRef = useRef<RealtimeChannel | null>(null);
  const [isConnected, setIsConnected] = useState(false);

  // Store latest callbacks in refs to avoid re-subscribing when the
  // parent re-renders with fresh closures. Assigned inside an effect
  // so the mutation doesn't happen during render (React 19's refs
  // rule) — subscribers only read `.current` inside async Realtime
  // callbacks, which always run after the render that updates it.
  const onMessageRef = useRef(onMessageEvent);
  const onConversationRef = useRef(onConversationEvent);
  useEffect(() => {
    onMessageRef.current = onMessageEvent;
    onConversationRef.current = onConversationEvent;
  });

  useEffect(() => {
    // Do not open unfiltered Realtime subscriptions before accountId resolves.
    if (!enabled || !accountId) return;

    const supabase = createClient();
    const scopedChannelName = `${channelName}:${accountId}`;
    const convFilter = { filter: `account_id=eq.${accountId}` };
    let intentionalClose = false;
    const forwardConversation = (payload: {
      eventType: string;
      new: unknown;
      old: unknown;
    }) => {
      onConversationRef.current?.({
        eventType: payload.eventType as RealtimeEvent<Conversation>["eventType"],
        new: payload.new as Conversation,
        old: payload.old as Partial<Conversation>,
      });
    };

    // Note: `messages` has no `account_id` column (only `conversation_id`),
    // so RLS scopes message events; `conversations` subscribes ONLY to
    // account-filtered INSERT and UPDATE (no unfiltered DELETE listener, so
    // cross-tenant conversation IDs are never delivered to the browser).
    const channel = supabase
      .channel(scopedChannelName)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "messages" },
        (payload) => {
          onMessageRef.current?.({
            eventType: payload.eventType as RealtimeEvent<Message>["eventType"],
            new: payload.new as Message,
            old: payload.old as Partial<Message>,
          });
        }
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "conversations", ...convFilter },
        forwardConversation,
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "conversations", ...convFilter },
        forwardConversation,
      )
      .subscribe((status) => {
        recordRealtimeStatus(scopedChannelName, status, {
          intentional: intentionalClose,
        });
        setIsConnected(status === "SUBSCRIBED");
      });

    channelRef.current = channel;

    return () => {
      intentionalClose = true;
      supabase.removeChannel(channel);
      channelRef.current = null;
      setIsConnected(false);
    };
  }, [channelName, enabled, accountId]);

  const unsubscribe = useCallback(() => {
    if (channelRef.current) {
      const supabase = createClient();
      supabase.removeChannel(channelRef.current);
      channelRef.current = null;
      setIsConnected(false);
    }
  }, []);

  return { isConnected, unsubscribe };
}
