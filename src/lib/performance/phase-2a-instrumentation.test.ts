import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginRpcTrace,
  classifyRpcErrorOutcome,
  clearClientPerfMetrics,
  createInstrumentedSupabaseFetch,
  endRpcTrace,
  getClientPerfMetrics,
  isClientPerfEnabled,
  recordRealtimeStatus,
} from "./client-metrics";
import {
  appendServerTiming,
  formatServerTimingHeader,
  isServerPerfEnabled,
} from "./server-metrics";

describe("Phase 2A — Controlled Performance Instrumentation", () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    clearClientPerfMetrics();
    delete process.env.NEXT_PUBLIC_PERF_DIAGNOSTICS;
    delete process.env.PERF_DIAGNOSTICS;
    delete process.env.PERF_DIAGNOSTICS_ALLOW_PREVIEW;
  });

  afterEach(() => {
    process.env = { ...origEnv };
    clearClientPerfMetrics();
    vi.unstubAllGlobals();
  });

  it("is disabled by default on both client and server without adding headers or metrics", async () => {
    expect(isClientPerfEnabled()).toBe(false);
    expect(isServerPerfEnabled()).toBe(false);
    expect(beginRpcTrace("dashboard_overview")).toBeNull();

    recordRealtimeStatus("dashboard-overview:acc-1", "CHANNEL_ERROR");
    expect(getClientPerfMetrics()).toHaveLength(0);

    const baseFetch = vi.fn(async () => new Response("{}", { status: 200 }));
    const wrapped = createInstrumentedSupabaseFetch(baseFetch);
    await wrapped("https://proj.supabase.co/rest/v1/rpc/touch_presence", {
      method: "POST",
    });
    expect(baseFetch).toHaveBeenCalledTimes(1);
    expect(getClientPerfMetrics()).toHaveLength(0);

    const headers = new Headers();
    appendServerTiming(headers, [{ name: "mw-auth", durMs: 12.3 }]);
    expect(headers.get("Server-Timing")).toBeNull();
  });

  it("records correlated RPC pre-fetch lock wait, HTTP fetch duration, auth refresh, and null cross-origin ResourceTiming", async () => {
    process.env.NEXT_PUBLIC_PERF_DIAGNOSTICS = "1";
    expect(isClientPerfEnabled()).toBe(true);

    // Simulate cross-origin ResourceTiming where Timing-Allow-Origin is absent (0s)
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      {
        name: "https://proj.supabase.co/rest/v1/rpc/dashboard_overview",
        startTime: performance.now(),
        fetchStart: 100,
        requestStart: 0,
        responseStart: 0,
      } as unknown as PerformanceResourceTiming,
    ]);

    const baseFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const wrapped = createInstrumentedSupabaseFetch(baseFetch);

    const trace = beginRpcTrace("dashboard_overview");
    await wrapped(
      "https://proj.supabase.co/rest/v1/rpc/dashboard_overview?apikey=secret_token&phone=%2B919999999999",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer super-secret-jwt",
          Cookie: "sb-access-token=secret",
        },
        body: JSON.stringify({ message: "hello customer" }),
      },
    );
    endRpcTrace(trace, { outcome: "ok" });

    // Auth refresh call
    await wrapped(
      "https://proj.supabase.co/auth/v1/token?grant_type=refresh_token",
      { method: "POST" },
    );

    const metrics = getClientPerfMetrics();
    expect(metrics).toHaveLength(2);

    const rpcMetric = metrics[0];
    expect(rpcMetric.kind).toBe("rpc");
    expect(rpcMetric.operation).toBe("dashboard_overview");
    expect(rpcMetric.outcome).toBe("ok");
    expect(rpcMetric.status).toBe(200);
    expect(rpcMetric.preFetchMs).toBeTypeOf("number");
    expect(rpcMetric.httpFetchMs).toBeTypeOf("number");
    expect(rpcMetric.totalMs).toBeTypeOf("number");
    // Must report null (not 0) when cross-origin timing fields are unavailable
    expect(rpcMetric.timingAvailable).toBe(false);
    expect(rpcMetric.queueingMs).toBeNull();
    expect(rpcMetric.ttfbMs).toBeNull();

    const authMetric = metrics[1];
    expect(authMetric.kind).toBe("auth_refresh");
    expect(authMetric.operation).toBe("auth_refresh");
    expect(authMetric.outcome).toBe("ok");

    // Sensitive data exclusion check
    const serialized = JSON.stringify(metrics);
    expect(serialized).not.toContain("secret_token");
    expect(serialized).not.toContain("super-secret-jwt");
    expect(serialized).not.toContain("919999999999");
    expect(serialized).not.toContain("hello customer");
    expect(serialized).not.toContain("sb-access-token");
  });

  it("classifies timeouts, aborts, network failures, and Realtime reconnects accurately", async () => {
    process.env.NEXT_PUBLIC_PERF_DIAGNOSTICS = "1";

    expect(
      classifyRpcErrorOutcome(new Error("aborted"), { timedOut: true }),
    ).toBe("timeout");
    const abortErr = new Error("The operation was aborted");
    abortErr.name = "AbortError";
    expect(classifyRpcErrorOutcome(abortErr)).toBe("aborted");
    expect(classifyRpcErrorOutcome(new Error("network down"))).toBe("error");

    const failingFetch = vi.fn(async () => {
      throw new Error("network down");
    });
    const wrapped = createInstrumentedSupabaseFetch(failingFetch);
    const trace = beginRpcTrace("touch_presence");
    await expect(
      wrapped("https://proj.supabase.co/rest/v1/rpc/touch_presence", {
        method: "POST",
      }),
    ).rejects.toThrow("network down");
    endRpcTrace(trace, { outcome: "error" });

    recordRealtimeStatus("dashboard-overview:acc-1", "SUBSCRIBED");
    recordRealtimeStatus("dashboard-overview:acc-1", "CHANNEL_ERROR");
    recordRealtimeStatus("dashboard-overview:acc-1", "SUBSCRIBED");

    const metrics = getClientPerfMetrics();
    const rpcErr = metrics.find((m) => m.operation === "touch_presence");
    expect(rpcErr?.outcome).toBe("error");
    expect(rpcErr?.status).toBeNull();

    const rtReconnect = metrics.filter((m) => m.kind === "realtime");
    expect(rtReconnect).toHaveLength(2);
    expect(rtReconnect[1].outcome).toBe("SUBSCRIBED");
    expect(rtReconnect[1].reconnectCount).toBe(1);
  });

  it("prevents duplicate RPC metrics, separates unmount dispose from actual timeouts, and ignores intentional CLOSED", () => {
    process.env.NEXT_PUBLIC_PERF_DIAGNOSTICS = "1";

    // Idempotent endRpcTrace: calling twice emits only 1 metric
    const trace = beginRpcTrace("dashboard_overview");
    endRpcTrace(trace, { outcome: "error" });
    endRpcTrace(trace, { outcome: "error" });
    expect(
      getClientPerfMetrics().filter((m) => m.operation === "dashboard_overview"),
    ).toHaveLength(1);

    // Unmount/dispose abort reason vs actual timeout abort reason
    const disposeAc = new AbortController();
    disposeAc.abort(new Error("Presence heartbeat disposed"));
    expect(
      classifyRpcErrorOutcome(disposeAc.signal.reason, { signal: disposeAc.signal }),
    ).toBe("cancelled_unmount");

    const timeoutAc = new AbortController();
    timeoutAc.abort(new Error("touch_presence timed out after 10000ms"));
    expect(
      classifyRpcErrorOutcome(timeoutAc.signal.reason, { signal: timeoutAc.signal }),
    ).toBe("timeout");

    // Intentional Realtime closure does not record a disconnect/reconnect event
    recordRealtimeStatus("dashboard-overview:acc-1", "SUBSCRIBED");
    recordRealtimeStatus("dashboard-overview:acc-1", "CLOSED", { intentional: true });
    expect(
      getClientPerfMetrics().filter((m) => m.kind === "realtime"),
    ).toHaveLength(0);
  });

  it("formats and appends Server-Timing headers only when explicitly enabled in an allowed environment", () => {
    process.env.PERF_DIAGNOSTICS = "1";
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    expect(isServerPerfEnabled()).toBe(true);

    const headers = new Headers();
    appendServerTiming(headers, [
      { name: "mw-auth", durMs: 41.27 },
      { name: "mw-total", durMs: 44.82 },
    ]);
    expect(headers.get("Server-Timing")).toBe("mw-auth;dur=41.3, mw-total;dur=44.8");

    // Disabled in production unless PERF_DIAGNOSTICS_ALLOW_PREVIEW=1
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    expect(isServerPerfEnabled()).toBe(false);
    process.env.PERF_DIAGNOSTICS_ALLOW_PREVIEW = "1";
    expect(isServerPerfEnabled()).toBe(true);

    expect(formatServerTimingHeader([{ name: "bad name!", durMs: -5 }])).toBe(
      "bad_name_;dur=0",
    );
  });
});
