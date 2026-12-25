export type RpcOutcome =
  | "ok"
  | "error"
  | "aborted"
  | "cancelled_unmount"
  | "timeout";

export interface ClientPerfMetric {
  id: string;
  kind: "rpc" | "auth_refresh" | "realtime";
  operation: string;
  at: string;
  totalMs: number | null;
  preFetchMs: number | null;
  httpFetchMs: number | null;
  queueingMs: number | null;
  ttfbMs: number | null;
  timingAvailable: boolean;
  status: number | null;
  outcome: RpcOutcome | string;
  reconnectCount?: number;
}

export interface RpcTraceHandle {
  id: string;
  operation: string;
  sdkStartMs: number;
  fetchStartMs: number | null;
  httpFetchMs: number | null;
  queueingMs: number | null;
  ttfbMs: number | null;
  timingAvailable: boolean;
  status: number | null;
  matched: boolean;
  ended: boolean;
}

const MAX_METRICS = 100;
const pendingTraces: RpcTraceHandle[] = [];
const realtimeState = new Map<
  string,
  { subscribedOnce: boolean; reconnects: number; lastStatus: string }
>();

let seq = 0;

export function isClientPerfEnabled(): boolean {
  if (process.env.NEXT_PUBLIC_PERF_DIAGNOSTICS === "1") return true;
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem("nedvix_perf_diag") === "1";
  } catch {
    return false;
  }
}

function getBuffer(): ClientPerfMetric[] {
  const g = globalThis as typeof globalThis & {
    __nedvixPerfMetrics?: ClientPerfMetric[];
  };
  if (!g.__nedvixPerfMetrics) {
    g.__nedvixPerfMetrics = [];
  }
  return g.__nedvixPerfMetrics;
}

export function getClientPerfMetrics(): ClientPerfMetric[] {
  return [...getBuffer()];
}

export function clearClientPerfMetrics(): void {
  const buf = getBuffer();
  buf.length = 0;
  pendingTraces.length = 0;
  realtimeState.clear();
}

function pushMetric(metric: ClientPerfMetric): void {
  const buf = getBuffer();
  buf.push(metric);
  if (buf.length > MAX_METRICS) {
    buf.splice(0, buf.length - MAX_METRICS);
  }
  if (typeof console !== "undefined" && typeof console.debug === "function") {
    console.debug("[perf]", metric);
  }
}

export function sanitizeSupabasePathname(input: RequestInfo | URL): string {
  try {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return new URL(raw, "https://localhost").pathname;
  } catch {
    return "/unknown";
  }
}

function readResourceTiming(
  pathname: string,
  fetchStartPerfMs: number,
  fetchEndPerfMs: number,
): {
  queueingMs: number | null;
  ttfbMs: number | null;
  timingAvailable: boolean;
} {
  if (
    typeof performance === "undefined" ||
    typeof performance.getEntriesByType !== "function"
  ) {
    return { queueingMs: null, ttfbMs: null, timingAvailable: false };
  }

  const entries = performance.getEntriesByType(
    "resource",
  ) as PerformanceResourceTiming[];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry.name.includes(pathname)) continue;
    if (
      entry.startTime + 5 < fetchStartPerfMs ||
      entry.startTime - 50 > fetchEndPerfMs
    ) {
      continue;
    }
    // Cross-origin requests without Timing-Allow-Origin expose 0 for
    // requestStart/responseStart. Never report misleading 0 values.
    if (entry.requestStart <= 0 || entry.responseStart <= 0) {
      return { queueingMs: null, ttfbMs: null, timingAvailable: false };
    }
    return {
      queueingMs: Math.max(
        0,
        Math.round((entry.requestStart - entry.fetchStart) * 10) / 10,
      ),
      ttfbMs: Math.max(
        0,
        Math.round((entry.responseStart - entry.requestStart) * 10) / 10,
      ),
      timingAvailable: true,
    };
  }

  return { queueingMs: null, ttfbMs: null, timingAvailable: false };
}

export function beginRpcTrace(operation: string): RpcTraceHandle | null {
  if (!isClientPerfEnabled()) return null;
  const handle: RpcTraceHandle = {
    id: `rpc-${++seq}`,
    operation,
    sdkStartMs: performance.now(),
    fetchStartMs: null,
    httpFetchMs: null,
    queueingMs: null,
    ttfbMs: null,
    timingAvailable: false,
    status: null,
    matched: false,
    ended: false,
  };
  pendingTraces.push(handle);
  if (pendingTraces.length > 50) {
    pendingTraces.shift();
  }
  return handle;
}

export function endRpcTrace(
  handle: RpcTraceHandle | null,
  result: { outcome: RpcOutcome },
): void {
  if (!handle || handle.ended) return;
  handle.ended = true;
  const idx = pendingTraces.indexOf(handle);
  if (idx !== -1) pendingTraces.splice(idx, 1);

  const totalMs = Math.round((performance.now() - handle.sdkStartMs) * 10) / 10;
  const preFetchMs =
    handle.fetchStartMs !== null
      ? Math.max(0, Math.round((handle.fetchStartMs - handle.sdkStartMs) * 10) / 10)
      : null;

  pushMetric({
    id: handle.id,
    kind: "rpc",
    operation: handle.operation,
    at: new Date().toISOString(),
    totalMs,
    preFetchMs,
    httpFetchMs: handle.httpFetchMs,
    queueingMs: handle.queueingMs,
    ttfbMs: handle.ttfbMs,
    timingAvailable: handle.timingAvailable,
    status: handle.status,
    outcome: result.outcome,
  });
}

export function classifyRpcErrorOutcome(
  err: unknown,
  options?: {
    signal?: AbortSignal;
    timedOut?: boolean;
    externalAborted?: boolean;
  },
): RpcOutcome {
  if (options?.timedOut) return "timeout";
  const reasonMsg =
    options?.signal?.reason instanceof Error
      ? options.signal.reason.message.toLowerCase()
      : typeof options?.signal?.reason === "string"
        ? options.signal.reason.toLowerCase()
        : "";
  if (reasonMsg.includes("timed out")) return "timeout";
  if (reasonMsg.includes("disposed")) return "cancelled_unmount";
  if (options?.externalAborted || options?.signal?.aborted) return "aborted";
  if (
    err instanceof Error &&
    (err.name === "AbortError" || err.message.toLowerCase().includes("abort"))
  ) {
    return "aborted";
  }
  return "error";
}

export function createInstrumentedSupabaseFetch(
  baseFetch: typeof fetch = globalThis.fetch,
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isClientPerfEnabled()) {
      return baseFetch(input, init);
    }

    const pathname = sanitizeSupabasePathname(input);
    const rpcMatch = pathname.match(/\/rest\/v1\/rpc\/([a-zA-Z0-9_]+)/);
    const isAuthRefresh = pathname.endsWith("/auth/v1/token");
    const operation = rpcMatch?.[1] ?? (isAuthRefresh ? "auth_refresh" : null);

    let trace: RpcTraceHandle | undefined;
    if (rpcMatch) {
      trace = pendingTraces.find(
        (t) => !t.matched && t.operation === rpcMatch[1],
      );
      if (trace) {
        trace.matched = true;
      }
    }

    const fetchStartMs = performance.now();
    if (trace) {
      trace.fetchStartMs = fetchStartMs;
    }

    try {
      const response = await baseFetch(input, init);
      const fetchEndMs = performance.now();
      const httpFetchMs = Math.round((fetchEndMs - fetchStartMs) * 10) / 10;
      const rt = readResourceTiming(pathname, fetchStartMs, fetchEndMs);

      if (trace) {
        trace.httpFetchMs = httpFetchMs;
        trace.status = response.status;
        trace.queueingMs = rt.queueingMs;
        trace.ttfbMs = rt.ttfbMs;
        trace.timingAvailable = rt.timingAvailable;
      } else if (operation === "auth_refresh") {
        pushMetric({
          id: `auth-${++seq}`,
          kind: "auth_refresh",
          operation: "auth_refresh",
          at: new Date().toISOString(),
          totalMs: httpFetchMs,
          preFetchMs: null,
          httpFetchMs,
          queueingMs: rt.queueingMs,
          ttfbMs: rt.ttfbMs,
          timingAvailable: rt.timingAvailable,
          status: response.status,
          outcome: response.ok ? "ok" : "error",
        });
      }

      return response;
    } catch (err) {
      const fetchEndMs = performance.now();
      const httpFetchMs = Math.round((fetchEndMs - fetchStartMs) * 10) / 10;
      const outcome = classifyRpcErrorOutcome(err, {
        externalAborted: init?.signal?.aborted,
      });

      if (trace) {
        trace.httpFetchMs = httpFetchMs;
        trace.status = null;
      } else if (operation === "auth_refresh") {
        pushMetric({
          id: `auth-${++seq}`,
          kind: "auth_refresh",
          operation: "auth_refresh",
          at: new Date().toISOString(),
          totalMs: httpFetchMs,
          preFetchMs: null,
          httpFetchMs,
          queueingMs: null,
          ttfbMs: null,
          timingAvailable: false,
          status: null,
          outcome,
        });
      }
      throw err;
    }
  };
}

export function recordRealtimeStatus(
  channelName: string,
  status: string,
  options?: { intentional?: boolean },
): void {
  if (!isClientPerfEnabled()) return;
  if (options?.intentional && status === "CLOSED") {
    return;
  }
  const entry = realtimeState.get(channelName) ?? {
    subscribedOnce: false,
    reconnects: 0,
    lastStatus: "",
  };

  if (status === "SUBSCRIBED") {
    if (entry.subscribedOnce && entry.lastStatus !== "SUBSCRIBED") {
      entry.reconnects += 1;
    }
    entry.subscribedOnce = true;
  }

  const isReconnectEvent =
    status === "CHANNEL_ERROR" ||
    status === "TIMED_OUT" ||
    status === "CLOSED" ||
    (status === "SUBSCRIBED" && entry.reconnects > 0);

  entry.lastStatus = status;
  realtimeState.set(channelName, entry);

  if (isReconnectEvent) {
    pushMetric({
      id: `rt-${++seq}`,
      kind: "realtime",
      operation: channelName,
      at: new Date().toISOString(),
      totalMs: null,
      preFetchMs: null,
      httpFetchMs: null,
      queueingMs: null,
      ttfbMs: null,
      timingAvailable: false,
      status: null,
      outcome: status,
      reconnectCount: entry.reconnects,
    });
  }
}
