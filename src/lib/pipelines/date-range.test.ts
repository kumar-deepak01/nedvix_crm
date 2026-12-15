import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { resolveDateRangeBounds } from './date-range'

describe('Smart Pipeline date-range helpers', () => {
  it('computes today bounds accurately in Asia/Kolkata (+05:30)', () => {
    // 2026-12-15 12:00 UTC = 17:30 IST on 2026-12-15
    const now = new Date('2026-12-15T12:00:00.000Z')
    const bounds = resolveDateRangeBounds({ preset: 'today', timeZone: 'Asia/Kolkata', now })
    expect(bounds.startIso).toBe('2026-12-14T18:30:00.000Z')
    expect(bounds.endIso).toBe('2026-12-15T18:29:59.999Z')
  })

  it('computes yesterday and last_7_days bounds in UTC', () => {
    const now = new Date('2026-12-15T12:00:00.000Z')
    expect(resolveDateRangeBounds({ preset: 'yesterday', timeZone: 'UTC', now })).toEqual({
      startIso: '2026-12-14T00:00:00.000Z',
      endIso: '2026-12-14T23:59:59.999Z',
    })
    expect(resolveDateRangeBounds({ preset: 'last_7_days', timeZone: 'UTC', now })).toEqual({
      startIso: '2026-12-09T00:00:00.000Z',
      endIso: '2026-12-15T23:59:59.999Z',
    })
  })

  it('computes custom range and all_time bounds', () => {
    expect(resolveDateRangeBounds({ preset: 'all_time', timeZone: 'UTC' })).toEqual({
      startIso: null,
      endIso: null,
    })
    expect(
      resolveDateRangeBounds({
        preset: 'custom',
        timeZone: 'UTC',
        fromDate: '2026-12-01',
        toDate: '2026-12-10',
      }),
    ).toEqual({
      startIso: '2026-12-01T00:00:00.000Z',
      endIso: '2026-12-10T23:59:59.999Z',
    })
  })
})

describe('072_smart_pipeline_l1 migration', () => {
  it('adds L1 columns, settings, history table, and safe rollback', () => {
    const sql = readFileSync(
      path.join(process.cwd(), 'supabase/migrations/072_smart_pipeline_l1.sql'),
      'utf8',
    )
    const rollback = readFileSync(
      path.join(process.cwd(), 'supabase/rollbacks/072_smart_pipeline_l1.rollback.sql'),
      'utf8',
    )
    expect(sql).toContain('lead_temperature')
    expect(sql).toContain('lead_score')
    expect(sql).toContain('lead_intelligence_settings')
    expect(sql).toContain('lead_classification_history')
    expect(sql).toContain('deals_stamp_stage_entered_at')
    expect(rollback).toContain('DROP TABLE IF EXISTS lead_classification_history')
    expect(rollback).toContain('DROP TABLE IF EXISTS lead_intelligence_settings')
  })
})
