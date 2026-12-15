import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  pipelineRow: { id: 'pipe-1' } as Record<string, unknown> | null,
  stages: [
    { id: 'st-1', pipeline_id: 'pipe-1', name: 'New Lead', position: 0, color: '#3b82f6', is_won: false, is_lost: false, sla_hours: null, created_at: '2026-12-01T00:00:00Z' },
    { id: 'st-2', pipeline_id: 'pipe-1', name: 'Won', position: 1, color: '#22c55e', is_won: true, is_lost: false, sla_hours: null, created_at: '2026-12-01T00:00:00Z' },
  ],
  deals: [] as Array<Record<string, unknown>>,
  historyInserts: [] as Array<Record<string, unknown>>,
  dealUpdates: [] as Array<Record<string, unknown>>,
}))

vi.mock('@/lib/auth/account', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/account')>('@/lib/auth/account')
  return {
    ...actual,
    requireRole: h.requireRole,
  }
})

import { GET } from './route'
import { PATCH } from './[dealId]/route'

function makeSupabase() {
  return {
    from: (table: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = []
      let pendingUpdate: Record<string, unknown> | null = null

      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          filters.push((r) => r[col] === val)
          return chain
        },
        order: () => chain,
        limit: () => chain,
        insert: (row: Record<string, unknown>) => {
          if (table === 'lead_classification_history') {
            h.historyInserts.push(row)
          }
          return Promise.resolve({ data: row, error: null })
        },
        update: (patch: Record<string, unknown>) => {
          pendingUpdate = patch
          h.dealUpdates.push(patch)
          return chain
        },
        maybeSingle: async () => {
          if (table === 'pipelines') return { data: h.pipelineRow, error: null }
          if (table === 'pipeline_stages') {
            const match = h.stages.find((r) => filters.every((fn) => fn(r)))
            return { data: match ?? null, error: null }
          }
          if (table === 'deals') {
            const match = h.deals.find((r) => filters.every((fn) => fn(r)))
            return { data: match ?? null, error: null }
          }
          return { data: null, error: null }
        },
        single: async () => {
          if (table === 'deals') {
            const match = h.deals.find((r) => filters.every((fn) => fn(r)))
            if (!match) return { data: null, error: { message: 'Not found' } }
            const updated = { ...match, ...(pendingUpdate ?? {}) }
            return { data: updated, error: null }
          }
          return { data: null, error: null }
        },
        then: (resolve: (v: { data: unknown; error: null }) => void) => {
          if (table === 'pipeline_stages') {
            return resolve({ data: h.stages, error: null })
          }
          if (table === 'deals') {
            return resolve({
              data: h.deals.filter((r) => filters.every((fn) => fn(r))),
              error: null,
            })
          }
          return resolve({ data: [], error: null })
        },
      }
      return chain
    },
  }
}

describe('Smart Pipeline L1 APIs', () => {
  beforeEach(() => {
    h.pipelineRow = { id: 'pipe-1' }
    h.historyInserts = []
    h.dealUpdates = []
    const todayIso = new Date().toISOString()
    h.deals = [
      {
        id: 'd-today-hot',
        account_id: 'acc-1',
        pipeline_id: 'pipe-1',
        stage_id: 'st-1',
        title: 'Anil Demo',
        value: 500,
        status: 'open',
        lead_temperature: 'hot',
        lead_score: 85,
        source: 'whatsapp',
        created_at: todayIso,
        contact: { id: 'c-1', name: 'Anil', phone: '+919999999999' },
      },
      {
        id: 'd-old-warm',
        account_id: 'acc-1',
        pipeline_id: 'pipe-1',
        stage_id: 'st-1',
        title: 'Old Lead',
        value: 200,
        status: 'open',
        lead_temperature: 'warm',
        lead_score: 40,
        source: 'manual',
        created_at: '2025-01-10T10:00:00.000Z',
        contact: { id: 'c-2', name: 'Riya', phone: '+918888888888' },
      },
    ]
    h.requireRole.mockResolvedValue({
      userId: 'user-1',
      accountId: 'acc-1',
      role: 'agent',
      supabase: makeSupabase(),
    })
  })

  it('filters Today by default, preserves summary counts, and shows older deals in all_active_leads', async () => {
    const todayRes = await GET(
      new Request('http://localhost/api/pipelines/leads?pipelineId=pipe-1&dateRange=today&tz=UTC'),
    )
    expect(todayRes.status).toBe(200)
    const todayJson = await todayRes.json()
    expect(todayJson.deals).toHaveLength(1)
    expect(todayJson.deals[0].id).toBe('d-today-hot')
    expect(todayJson.summary).toEqual({
      total: 1,
      hot: 1,
      warm: 0,
      cold: 0,
      unclassified: 0,
    })

    const activeRes = await GET(
      new Request(
        'http://localhost/api/pipelines/leads?pipelineId=pipe-1&dateRange=today&quickView=all_active_leads&tz=UTC',
      ),
    )
    const activeJson = await activeRes.json()
    expect(activeJson.deals).toHaveLength(2)
    expect(activeJson.summary.hot).toBe(1)
    expect(activeJson.summary.warm).toBe(1)
  })

  it('returns 404 when pipeline does not belong to caller account', async () => {
    h.pipelineRow = null
    const res = await GET(
      new Request('http://localhost/api/pipelines/leads?pipelineId=foreign-pipe'),
    )
    expect(res.status).toBe(404)
  })

  it('updates manual classification and records audit history, rejecting invalid scores', async () => {
    const badRes = await PATCH(
      new Request('http://localhost/api/pipelines/leads/d-today-hot', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lead_score: 120 }),
      }),
      { params: Promise.resolve({ dealId: 'd-today-hot' }) },
    )
    expect(badRes.status).toBe(400)

    const okRes = await PATCH(
      new Request('http://localhost/api/pipelines/leads/d-today-hot', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lead_temperature: 'warm',
          lead_score: 55,
          manual_override: true,
          classification_reason: 'Asked for brochure',
        }),
      }),
      { params: Promise.resolve({ dealId: 'd-today-hot' }) },
    )
    expect(okRes.status).toBe(200)
    expect(h.historyInserts).toHaveLength(1)
    expect(h.historyInserts[0]).toMatchObject({
      account_id: 'acc-1',
      deal_id: 'd-today-hot',
      new_temperature: 'warm',
      new_score: 55,
    })
  })
})
