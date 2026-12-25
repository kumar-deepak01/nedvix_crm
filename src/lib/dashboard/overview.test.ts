import { describe, expect, it, vi } from 'vitest'
import {
  bucketDate,
  busiestBucket,
  busiestHours,
  compare,
  createDashboardOverviewController,
  loadOverview,
  minutesBetween,
  needsSetup,
  parseOverviewRange,
  ratio,
  setupSteps,
  splitDuration,
  waitTone,
  type DashboardOverview,
  type SeriesPoint,
} from './overview'

const point = (t: string, incoming: number): SeriesPoint => ({
  t,
  incoming,
  outgoing: 0,
  newConversations: 0,
  resolved: 0,
  dealsWon: 0,
})

describe('parseOverviewRange', () => {
  it('accepts the four supported ranges', () => {
    expect(parseOverviewRange('1')).toBe(1)
    expect(parseOverviewRange('30')).toBe(30)
    expect(parseOverviewRange('90')).toBe(90)
  })

  it('falls back to 7 days for anything else', () => {
    expect(parseOverviewRange(null)).toBe(7)
    expect(parseOverviewRange('14')).toBe(7)
    expect(parseOverviewRange('abc')).toBe(7)
  })
})

describe('compare', () => {
  it('marks an increase as good when higher is better', () => {
    expect(compare(120, 100)).toEqual({ percent: 20, trend: 'up', tone: 'good' })
  })

  it('marks an increase as bad when lower is better', () => {
    expect(compare(6, 4, true)).toEqual({ percent: 50, trend: 'up', tone: 'bad' })
    expect(compare(3, 4, true)).toEqual({ percent: -25, trend: 'down', tone: 'good' })
  })

  it('has no percentage when the previous period was zero', () => {
    expect(compare(5, 0)).toEqual({ percent: null, trend: 'up', tone: 'good' })
  })

  it('is neutral when equal or when either side is missing', () => {
    expect(compare(4, 4)).toEqual({ percent: 0, trend: 'flat', tone: 'neutral' })
    expect(compare(null, 4)).toEqual({ percent: null, trend: 'flat', tone: 'neutral' })
    expect(compare(4, null, true)).toEqual({ percent: null, trend: 'flat', tone: 'neutral' })
  })
})

describe('ratio', () => {
  it('returns null instead of dividing by zero', () => {
    expect(ratio(3, 0)).toBeNull()
    expect(ratio(68, 100)).toBe(0.68)
  })
})

describe('splitDuration', () => {
  it('uses seconds under a minute', () => {
    expect(splitDuration(0.25)).toEqual({ unit: 'seconds', value: 15, remainder: 0 })
  })

  it('keeps one decimal under ten minutes', () => {
    expect(splitDuration(4.24)).toEqual({ unit: 'minutes', value: 4.2, remainder: 0 })
    expect(splitDuration(42.4)).toEqual({ unit: 'minutes', value: 42, remainder: 0 })
  })

  it('splits hours and days with a remainder', () => {
    expect(splitDuration(134)).toEqual({ unit: 'hours', value: 2, remainder: 14 })
    expect(splitDuration(1500)).toEqual({ unit: 'days', value: 1, remainder: 1 })
  })
})

describe('waitTone', () => {
  it('escalates at the target and at three times the target', () => {
    expect(waitTone(4, 5)).toBe('normal')
    expect(waitTone(5, 5)).toBe('warning')
    expect(waitTone(15, 5)).toBe('critical')
  })
})

describe('minutesBetween', () => {
  it('never goes negative for timestamps slightly in the future', () => {
    const now = Date.parse('2026-10-16T12:00:00Z')
    expect(minutesBetween('2026-10-16T11:30:00Z', now)).toBe(30)
    expect(minutesBetween('2026-10-16T12:00:05Z', now)).toBe(0)
  })
})

describe('series helpers', () => {
  const series = [point('2026-10-14T00:00', 3), point('2026-10-15T00:00', 9), point('2026-10-16T00:00', 0)]

  it('finds the busiest bucket by incoming volume', () => {
    expect(busiestBucket(series)?.t).toBe('2026-10-15T00:00')
    expect(busiestBucket([point('2026-10-16T00:00', 0)])).toBeNull()
  })

  it('ranks the busiest hours and skips empty ones', () => {
    const hourly = Array.from({ length: 24 }, () => 0)
    hourly[11] = 30
    hourly[17] = 25
    hourly[9] = 25
    expect(busiestHours(hourly)).toEqual([11, 9])
    expect(busiestHours(Array.from({ length: 24 }, () => 0))).toEqual([])
  })

  it('reads a bucket label as local wall-clock time', () => {
    const d = bucketDate('2026-10-16T13:00')
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2026, 9, 16, 13])
  })
})

describe('setup', () => {
  const base = {
    whatsappConnected: true,
    hasContacts: false,
    hasApprovedTemplate: false,
    memberCount: 1,
    hasConversations: false,
  }

  it('reports each step and where to finish it', () => {
    expect(setupSteps(base).map((s) => [s.id, s.done])).toEqual([
      ['whatsapp', true],
      ['contacts', false],
      ['template', false],
      ['teammate', false],
    ])
  })

  it('shows setup only until the first conversation exists', () => {
    expect(needsSetup(base)).toBe(true)
    expect(needsSetup({ ...base, hasConversations: true })).toBe(false)
  })
})

describe('loadOverview', () => {
  it('calls the RPC with the range and time zone', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { days: 30 }, error: null })
    const result = await loadOverview({ rpc } as never, 30, 'Europe/Vilnius')
    expect(rpc).toHaveBeenCalledWith('dashboard_overview', { p_days: 30, p_tz: 'Europe/Vilnius' })
    expect(result).toEqual({ days: 30 })
  })

  it('throws the RPC error', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'boom' } })
    await expect(loadOverview({ rpc } as never, 7, 'UTC')).rejects.toEqual({ message: 'boom' })
  })
})

describe('createDashboardOverviewController', () => {
  it('coalesces polling and multiple realtime events while a request is pending into one trailing refresh', async () => {
    let resolveFirst!: (v: DashboardOverview) => void
    let resolveSecond!: (v: DashboardOverview) => void
    const fetchOverview = vi
      .fn<(days: 1 | 7 | 30 | 90) => Promise<DashboardOverview>>()
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveFirst = res
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveSecond = res
          }),
      )

    const onSuccess = vi.fn()
    const onError = vi.fn()
    const ctrl = createDashboardOverviewController({ fetchOverview, onSuccess, onError })

    const p1 = ctrl.refresh(30)
    expect(ctrl.isInFlight()).toBe(true)
    expect(fetchOverview).toHaveBeenCalledTimes(1)

    // 60s poll + multiple realtime events arrive while first request is still pending
    await ctrl.refresh(30)
    await ctrl.refresh(30)
    await ctrl.refresh(30)
    expect(fetchOverview).toHaveBeenCalledTimes(1)

    resolveFirst({ days: 30 } as DashboardOverview)
    // Wait for microtasks so trailing refresh starts
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchOverview).toHaveBeenCalledTimes(2)

    resolveSecond({ days: 30 } as DashboardOverview)
    await p1
    expect(ctrl.isInFlight()).toBe(false)
    expect(onSuccess).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
  })

  it('drops stale responses when date range changes mid-flight and immediately fetches the new range', async () => {
    let resolveOld!: (v: DashboardOverview) => void
    let resolveNew!: (v: DashboardOverview) => void
    const fetchOverview = vi
      .fn<(days: 1 | 7 | 30 | 90) => Promise<DashboardOverview>>()
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveOld = res
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveNew = res
          }),
      )

    const onSuccess = vi.fn()
    const onError = vi.fn()
    const ctrl = createDashboardOverviewController({ fetchOverview, onSuccess, onError })

    const p1 = ctrl.refresh(7)
    // User switches date range to 90 while 7-day query is still pending
    await ctrl.refresh(90)
    expect(fetchOverview).toHaveBeenCalledTimes(1)

    resolveOld({ days: 7 } as DashboardOverview)
    await Promise.resolve()
    await Promise.resolve()

    // Stale 7-day response must NOT be applied; 90-day query must run immediately
    expect(onSuccess).not.toHaveBeenCalled()
    expect(fetchOverview).toHaveBeenNthCalledWith(2, 90, expect.any(AbortSignal))

    resolveNew({ days: 90 } as DashboardOverview)
    await p1
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(onSuccess).toHaveBeenCalledWith({ days: 90 })
  })

  it('cancels pending trailing refreshes on dispose and supports StrictMode reset', async () => {
    let resolvePending!: (v: DashboardOverview) => void
    const fetchOverview = vi
      .fn<(days: 1 | 7 | 30 | 90) => Promise<DashboardOverview>>()
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolvePending = res
          }),
      )
      .mockResolvedValueOnce({ days: 30 } as DashboardOverview)

    const onSuccess = vi.fn()
    const ctrl = createDashboardOverviewController({
      fetchOverview,
      onSuccess,
      onError: vi.fn(),
    })

    const p1 = ctrl.refresh(30)
    await ctrl.refresh(30)
    ctrl.dispose()
    resolvePending({ days: 30 } as DashboardOverview)
    await p1

    expect(fetchOverview).toHaveBeenCalledTimes(1)
    expect(onSuccess).not.toHaveBeenCalled()

    // StrictMode remount resets disposed flag
    ctrl.reset()
    await ctrl.refresh(30)
    expect(fetchOverview).toHaveBeenCalledTimes(2)
    expect(onSuccess).toHaveBeenCalledTimes(1)
  })

  it('aborts a never-settling dashboard_overview RPC on timeout, preserves pending range refresh, and ignores late responses', async () => {
    vi.useFakeTimers()
    try {
      let firstSignal: AbortSignal | null = null
      let resolveLate!: (v: DashboardOverview) => void
      const fetchOverview = vi
        .fn<(days: 1 | 7 | 30 | 90, signal: AbortSignal) => Promise<DashboardOverview>>()
        .mockImplementationOnce((_days, signal) => {
          firstSignal = signal
          return new Promise((res) => {
            resolveLate = res
          })
        })
        .mockResolvedValueOnce({ days: 90 } as DashboardOverview)

      const onSuccess = vi.fn()
      const onError = vi.fn()
      const ctrl = createDashboardOverviewController({
        fetchOverview,
        onSuccess,
        onError,
        timeoutMs: 25_000,
      })

      const p1 = ctrl.refresh(7)
      // Continuous bursts + date-range switch while 7-day RPC is hung
      await ctrl.refresh(30)
      await ctrl.refresh(90)
      await ctrl.refresh(90)
      expect(fetchOverview).toHaveBeenCalledTimes(1)
      expect(firstSignal!.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(25_000)
      await p1

      expect(firstSignal!.aborted).toBe(true)
      expect(fetchOverview).toHaveBeenCalledTimes(2)
      expect(fetchOverview).toHaveBeenNthCalledWith(2, 90, expect.any(AbortSignal))
      expect(onSuccess).toHaveBeenCalledTimes(1)
      expect(onSuccess).toHaveBeenCalledWith({ days: 90 })
      expect(onError).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)

      // Late response from aborted 7-day call is ignored
      resolveLate({ days: 7 } as DashboardOverview)
      await Promise.resolve()
      expect(onSuccess).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts in-flight request and clears timers on account switch / unmount (dispose)', async () => {
    vi.useFakeTimers()
    try {
      let capturedSignal: AbortSignal | null = null
      let resolveLate!: (v: DashboardOverview) => void
      const fetchOverview = vi
        .fn<(days: 1 | 7 | 30 | 90, signal: AbortSignal) => Promise<DashboardOverview>>()
        .mockImplementationOnce((_days, signal) => {
          capturedSignal = signal
          return new Promise((res) => {
            resolveLate = res
          })
        })

      const onSuccess = vi.fn()
      const onError = vi.fn()
      const ctrl = createDashboardOverviewController({
        fetchOverview,
        onSuccess,
        onError,
        timeoutMs: 25_000,
      })

      const p1 = ctrl.refresh(30)
      await ctrl.refresh(90)
      ctrl.dispose()
      await p1

      expect(capturedSignal!.aborted).toBe(true)
      expect(ctrl.isInFlight()).toBe(false)
      expect(vi.getTimerCount()).toBe(0)

      resolveLate({ days: 30 } as DashboardOverview)
      await Promise.resolve()
      expect(onSuccess).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()
      expect(fetchOverview).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
