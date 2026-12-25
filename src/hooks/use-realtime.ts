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
  const channelsRef = useRef<RealtimeChannel[]>([]);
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
    const convInsertTopic = `${channelName}:conv-insert:${accountId}`;
    const convUpdateTopic = `${channelName}:conv-update:${accountId}`;
    const convFilter = { filter: `account_id=eq.${accountId}` };
    let intentionalClose = false;
    let cancelled = false;
    let activeChannels: RealtimeChannel[] = [];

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

    void (async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          await supabase.realtime.setAuth(session.access_token);
        }
      } catch {
        // Proceed with existing Realtime auth state if session/setAuth fails.
      }

      if (cancelled) return;

      // Isolate each postgres_changes binding onto its own channel so
      // `@supabase/realtime-js`'s positional `_updatePostgresBindings` check
      // cannot mismatch or unsubscribe `messages` if a filtered `conversations`
      // binding fails or reorders on the server.
      // Note: `messages` has no `account_id` column (only `conversation_id`),
      // so RLS scopes message events; `conversations` subscribes ONLY to
      // account-filtered INSERT and UPDATE (no unfiltered DELETE listener, so
      // cross-tenant conversation IDs are never delivered to the browser).
      const messagesChannel = supabase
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
          },
        )
        .subscribe((status) => {
          recordRealtimeStatus(scopedChannelName, status, {
            intentional: intentionalClose,
          });
          setIsConnected(status === "SUBSCRIBED");
        });

      const convInsertChannel = supabase
        .channel(convInsertTopic)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "conversations", ...convFilter },
          forwardConversation,
        )
        .subscribe();

      const convUpdateChannel = supabase
        .channel(convUpdateTopic)
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "conversations", ...convFilter },
          forwardConversation,
        )
        .subscribe();

      activeChannels = [messagesChannel, convInsertChannel, convUpdateChannel];
      channelsRef.current = activeChannels;
    })();

    return () => {
      cancelled = true;
      intentionalClose = true;
      for (const ch of activeChannels) {
        supabase.removeChannel(ch);
      }
      channelsRef.current = [];
      setIsConnected(false);
    };
  }, [channelName, enabled, accountId]);

  const unsubscribe = useCallback(() => {
    if (channelsRef.current.length > 0) {
      const supabase = createClient();
      for (const ch of channelsRef.current) {
        supabase.removeChannel(ch);
      }
      channelsRef.current = [];
      setIsConnected(false);
    }
  }, []);

  return { isConnected, unsubscribe };
}
