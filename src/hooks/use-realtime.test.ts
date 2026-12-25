import { beforeEach, describe, expect, it, vi } from "vitest";

interface ChannelStub {
  topic: string;
  bindings: Array<{
    event: string;
    table: string;
    filter?: string;
    cb: (p: unknown) => void;
  }>;
  systemBindings: Array<(p: unknown) => void>;
  subscribeCb?: (status: string, err?: unknown) => void;
  on: (
    type: string,
    opts: { event?: string; table?: string; filter?: string },
    cb: (p: unknown) => void,
  ) => ChannelStub;
  subscribe: (cb?: (status: string, err?: unknown) => void) => ChannelStub;
}

const h = vi.hoisted(() => ({
  channels: [] as ChannelStub[],
  removed: [] as ChannelStub[],
  cleanups: [] as Array<() => void>,
  isConnected: false,
  callOrder: [] as string[],
  setAuthTokens: [] as string[],
}));

vi.mock("react", () => ({
  useRef: <T,>(initial: T) => ({ current: initial }),
  useState: <T,>(initial: T) => [
    initial,
    (next: T) => {
      if (typeof next === "boolean") h.isConnected = next;
    },
  ],
  useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect();
    if (typeof cleanup === "function") h.cleanups.push(cleanup);
  },
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => {
        h.callOrder.push("getSession");
        return {
          data: { session: { access_token: "jwt-123" } },
          error: null,
        };
      },
    },
    realtime: {
      setAuth: async (token: string) => {
        h.callOrder.push("setAuth");
        h.setAuthTokens.push(token);
      },
    },
    channel: (name: string) => {
      const ch: ChannelStub = {
        topic: name,
        bindings: [],
        systemBindings: [],
        on(type, opts, cb) {
          if (type === "system") {
            ch.systemBindings.push(cb);
          } else {
            ch.bindings.push({
              event: opts.event ?? "",
              table: opts.table ?? "",
              filter: opts.filter,
              cb,
            });
          }
          return ch;
        },
        subscribe(cb) {
          h.callOrder.push(`subscribe:${name}`);
          ch.subscribeCb = cb;
          return ch;
        },
      };
      h.channels.push(ch);
      return ch;
    },
    removeChannel: (ch: ChannelStub) => {
      h.removed.push(ch);
    },
  }),
}));

import { useRealtime } from "./use-realtime";

describe("useRealtime Inbox regression guard", () => {
  beforeEach(() => {
    h.channels = [];
    h.removed = [];
    h.cleanups = [];
    h.isConnected = false;
    h.callOrder = [];
    h.setAuthTokens = [];
  });

  it("isolates messages onto its own single-binding channel so conversation filter errors cannot kill live message updates", async () => {
    const receivedMessages: unknown[] = [];
    const receivedConvs: unknown[] = [];

    // Null accountId -> no channels opened
    useRealtime({
      channelName: "inbox-realtime",
      accountId: null,
      onMessageEvent: (e) => receivedMessages.push(e),
      onConversationEvent: (e) => receivedConvs.push(e),
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(h.channels).toHaveLength(0);

    // Account resolves -> getSession + setAuth before 3 isolated single-binding channels
    useRealtime({
      channelName: "inbox-realtime",
      accountId: "acc-1",
      onMessageEvent: (e) => receivedMessages.push(e),
      onConversationEvent: (e) => receivedConvs.push(e),
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(h.setAuthTokens).toEqual(["jwt-123"]);
    expect(h.callOrder.slice(0, 3)).toEqual([
      "getSession",
      "setAuth",
      "subscribe:inbox-realtime:acc-1",
    ]);

    expect(h.channels.map((c) => c.topic)).toEqual([
      "inbox-realtime:acc-1",
      "inbox-realtime:conv-insert:acc-1",
      "inbox-realtime:conv-update:acc-1",
    ]);
    for (const ch of h.channels) {
      expect(ch.bindings).toHaveLength(1);
    }

    // Even if conversation channels fail with CHANNEL_ERROR, messages channel stays SUBSCRIBED
    h.channels[0].subscribeCb?.("SUBSCRIBED");
    h.channels[1].subscribeCb?.("CHANNEL_ERROR");
    h.channels[2].subscribeCb?.("CHANNEL_ERROR");
    expect(h.isConnected).toBe(true);

    // Incoming & outgoing messages arrive on messages channel without refresh
    h.channels[0].bindings[0].cb({
      eventType: "INSERT",
      new: {
        id: "m-in",
        conversation_id: "conv-1",
        sender_type: "customer",
        content_text: "Hi",
      },
      old: {},
    });
    h.channels[0].bindings[0].cb({
      eventType: "INSERT",
      new: {
        id: "m-out",
        conversation_id: "conv-1",
        sender_type: "bot",
        content_text: "Hello!",
      },
      old: {},
    });
    expect(receivedMessages).toHaveLength(2);

    // Conversation UPDATE arrives on conv-update channel
    h.channels[2].bindings[0].cb({
      eventType: "UPDATE",
      new: { id: "conv-1", unread_count: 0 },
      old: {},
    });
    expect(receivedConvs).toHaveLength(1);

    // Cleanup removes all 3 channels
    for (const fn of h.cleanups) fn();
    expect(h.removed).toHaveLength(3);
  });
});
