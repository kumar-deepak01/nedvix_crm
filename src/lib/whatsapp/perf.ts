/**
 * Lightweight, opt-in monotonic timing instrumentation for inbound
 * WhatsApp webhook & AI auto-reply diagnostics.
 *
 * Disabled by default (`WHATSAPP_PERF_LOGS=1` or `true` enables it).
 * Never logs secrets, tokens, API keys, prompts, message bodies, or
 * customer phone numbers — only stage names, correlation IDs, boolean
 * flags, counts, and millisecond durations.
 */
export interface PerfTracker {
  correlationId: string
  mark: (stage: string, meta?: Record<string, string | number | boolean>) => void
  measure: <T>(
    stage: string,
    fn: () => Promise<T>,
    meta?: Record<string, string | number | boolean>,
  ) => Promise<T>
  finish: (meta?: Record<string, string | number | boolean>) => void
}

export function isPerfLoggingEnabled(): boolean {
  const v = process.env.WHATSAPP_PERF_LOGS
  return v === '1' || v === 'true'
}

export function createPerfTracker(
  scope: string,
  correlationId?: string,
): PerfTracker {
  const enabled = isPerfLoggingEnabled()
  const cid = correlationId || Math.random().toString(36).slice(2, 10)
  const startMs = performance.now()
  let lastMs = startMs
  const stages: Array<{
    stage: string
    atMs: number
    deltaMs: number
    meta?: Record<string, string | number | boolean>
  }> = []

  const mark = (
    stage: string,
    meta?: Record<string, string | number | boolean>,
  ) => {
    if (!enabled) return
    const now = performance.now()
    stages.push({
      stage,
      atMs: Math.round((now - startMs) * 100) / 100,
      deltaMs: Math.round((now - lastMs) * 100) / 100,
      ...(meta ? { meta } : {}),
    })
    lastMs = now
  }

  const measure = async <T>(
    stage: string,
    fn: () => Promise<T>,
    meta?: Record<string, string | number | boolean>,
  ): Promise<T> => {
    if (!enabled) return fn()
    const t0 = performance.now()
    try {
      return await fn()
    } finally {
      const t1 = performance.now()
      stages.push({
        stage,
        atMs: Math.round((t1 - startMs) * 100) / 100,
        deltaMs: Math.round((t1 - t0) * 100) / 100,
        ...(meta ? { meta } : {}),
      })
      lastMs = t1
    }
  }

  const finish = (meta?: Record<string, string | number | boolean>) => {
    if (!enabled) return
    const totalMs = Math.round((performance.now() - startMs) * 100) / 100
    console.info(
      `[perf:${scope}]`,
      JSON.stringify({
        correlationId: cid,
        totalMs,
        ...(meta ? { meta } : {}),
        stages,
      }),
    )
  }

  return { correlationId: cid, mark, measure, finish }
}
