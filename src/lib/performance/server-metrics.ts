export interface ServerTimingMetric {
  name: string;
  durMs: number;
}

export function isServerPerfEnabled(): boolean {
  if (process.env.PERF_DIAGNOSTICS !== "1") return false;
  if (process.env.NODE_ENV === "production") {
    return process.env.PERF_DIAGNOSTICS_ALLOW_PREVIEW === "1";
  }
  return true;
}

export function formatServerTimingHeader(
  metrics: ServerTimingMetric[],
): string {
  return metrics
    .map((m) => {
      const safeName = m.name.replace(/[^a-zA-Z0-9_-]/g, "_");
      const dur = Math.max(0, Math.round(m.durMs * 10) / 10);
      return `${safeName};dur=${dur}`;
    })
    .join(", ");
}

export function appendServerTiming(
  headers: Headers,
  metrics: ServerTimingMetric[],
): void {
  if (!isServerPerfEnabled() || metrics.length === 0) return;
  const formatted = formatServerTimingHeader(metrics);
  const existing = headers.get("Server-Timing");
  headers.set("Server-Timing", existing ? `${existing}, ${formatted}` : formatted);
}
