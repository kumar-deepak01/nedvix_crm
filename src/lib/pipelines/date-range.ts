import { getDayBoundsInTimeZone, isValidIanaTimeZone } from '@/lib/calendar/validation'

export const DATE_RANGE_PRESETS = [
  'today',
  'yesterday',
  'last_7_days',
  'last_14_days',
  'last_30_days',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
  'this_quarter',
  'this_year',
  'all_time',
  'custom',
] as const

export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number]

export const DATE_BASIS_OPTIONS = [
  'created_at',
  'last_customer_activity_at',
  'stage_entered_at',
  'closed_at',
] as const

export type DateBasis = (typeof DATE_BASIS_OPTIONS)[number]

export const QUICK_VIEWS = [
  'none',
  'todays_new_leads',
  'all_active_leads',
  'followup_due_today',
  'overdue_followup',
  'hot',
  'warm',
  'cold',
  'unclassified',
  'unassigned',
  'won',
  'lost',
] as const

export type QuickView = (typeof QUICK_VIEWS)[number]

function getLocalYmdInTz(date: Date, timeZone: string): { year: number; month: number; day: number; weekday: number } {
  const tz = isValidIanaTimeZone(timeZone) ? timeZone : 'UTC'
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  const wdMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  }
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: wdMap[get('weekday')] ?? 0,
  }
}

function addDaysYmd(year: number, month: number, day: number, deltaDays: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays, 12, 0, 0))
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  }
}

function startOfDayUtcIso(year: number, month: number, day: number, timeZone: string): string {
  // Probe noon UTC on that calendar date, then compute exact day bounds in `timeZone`
  const probe = new Date(Date.UTC(year, month - 1, day, 12, 0, 0))
  return getDayBoundsInTimeZone(probe, timeZone).startOfDayIso
}

function endOfDayUtcIso(year: number, month: number, day: number, timeZone: string): string {
  const probe = new Date(Date.UTC(year, month - 1, day, 12, 0, 0))
  return getDayBoundsInTimeZone(probe, timeZone).endOfDayIso
}

function parseYmd(raw: string | null | undefined): { year: number; month: number; day: number } | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null
  const [y, m, d] = raw.split('-').map(Number)
  const probe = new Date(Date.UTC(y, m - 1, d))
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() + 1 !== m ||
    probe.getUTCDate() !== d
  ) {
    return null
  }
  return { year: y, month: m, day: d }
}

export function resolveDateRangeBounds(args: {
  preset: DateRangePreset
  timeZone?: string | null
  fromDate?: string | null
  toDate?: string | null
  now?: Date
}): { startIso: string | null; endIso: string | null } {
  const tz = args.timeZone && isValidIanaTimeZone(args.timeZone) ? args.timeZone : 'UTC'
  const now = args.now ?? new Date()
  const today = getLocalYmdInTz(now, tz)

  switch (args.preset) {
    case 'all_time':
      return { startIso: null, endIso: null }

    case 'today':
      return {
        startIso: startOfDayUtcIso(today.year, today.month, today.day, tz),
        endIso: endOfDayUtcIso(today.year, today.month, today.day, tz),
      }

    case 'yesterday': {
      const yest = addDaysYmd(today.year, today.month, today.day, -1)
      return {
        startIso: startOfDayUtcIso(yest.year, yest.month, yest.day, tz),
        endIso: endOfDayUtcIso(yest.year, yest.month, yest.day, tz),
      }
    }

    case 'last_7_days': {
      const start = addDaysYmd(today.year, today.month, today.day, -6)
      return {
        startIso: startOfDayUtcIso(start.year, start.month, start.day, tz),
        endIso: endOfDayUtcIso(today.year, today.month, today.day, tz),
      }
    }

    case 'last_14_days': {
      const start = addDaysYmd(today.year, today.month, today.day, -13)
      return {
        startIso: startOfDayUtcIso(start.year, start.month, start.day, tz),
        endIso: endOfDayUtcIso(today.year, today.month, today.day, tz),
      }
    }

    case 'last_30_days': {
      const start = addDaysYmd(today.year, today.month, today.day, -29)
      return {
        startIso: startOfDayUtcIso(start.year, start.month, start.day, tz),
        endIso: endOfDayUtcIso(today.year, today.month, today.day, tz),
      }
    }

    case 'this_week': {
      // Monday-start week
      const offsetToMon = today.weekday === 0 ? -6 : 1 - today.weekday
      const mon = addDaysYmd(today.year, today.month, today.day, offsetToMon)
      return {
        startIso: startOfDayUtcIso(mon.year, mon.month, mon.day, tz),
        endIso: endOfDayUtcIso(today.year, today.month, today.day, tz),
      }
    }

    case 'last_week': {
      const offsetToMon = today.weekday === 0 ? -6 : 1 - today.weekday
      const thisMon = addDaysYmd(today.year, today.month, today.day, offsetToMon)
      const prevMon = addDaysYmd(thisMon.year, thisMon.month, thisMon.day, -7)
      const prevSun = addDaysYmd(thisMon.year, thisMon.month, thisMon.day, -1)
      return {
        startIso: startOfDayUtcIso(prevMon.year, prevMon.month, prevMon.day, tz),
        endIso: endOfDayUtcIso(prevSun.year, prevSun.month, prevSun.day, tz),
      }
    }

    case 'this_month':
      return {
        startIso: startOfDayUtcIso(today.year, today.month, 1, tz),
        endIso: endOfDayUtcIso(today.year, today.month, today.day, tz),
      }

    case 'last_month': {
      const prevMonthYear = today.month === 1 ? today.year - 1 : today.year
      const prevMonth = today.month === 1 ? 12 : today.month - 1
      const lastDay = new Date(Date.UTC(prevMonthYear, prevMonth, 0)).getUTCDate()
      return {
        startIso: startOfDayUtcIso(prevMonthYear, prevMonth, 1, tz),
        endIso: endOfDayUtcIso(prevMonthYear, prevMonth, lastDay, tz),
      }
    }

    case 'this_quarter': {
      const qStartMonth = Math.floor((today.month - 1) / 3) * 3 + 1
      return {
        startIso: startOfDayUtcIso(today.year, qStartMonth, 1, tz),
        endIso: endOfDayUtcIso(today.year, today.month, today.day, tz),
      }
    }

    case 'this_year':
      return {
        startIso: startOfDayUtcIso(today.year, 1, 1, tz),
        endIso: endOfDayUtcIso(today.year, today.month, today.day, tz),
      }

    case 'custom': {
      const from = parseYmd(args.fromDate)
      const to = parseYmd(args.toDate)
      return {
        startIso: from ? startOfDayUtcIso(from.year, from.month, from.day, tz) : null,
        endIso: to ? endOfDayUtcIso(to.year, to.month, to.day, tz) : null,
      }
    }
  }
}
