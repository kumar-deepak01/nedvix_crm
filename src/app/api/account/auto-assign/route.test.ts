import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  role: 'admin' as 'owner' | 'admin' | 'agent' | 'viewer',
  userId: 'user-1',
  autoAssignEnabled: false,
  acceptsLeads: true,
  memberFound: true,
}))

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: vi.fn(async () => ({
    userId: h.userId,
    accountId: 'acct-1',
    role: h.role,
    supabase: {
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn(async () => ({
              data: { auto_assign_enabled: h.autoAssignEnabled },
              error: null,
            })),
          })),
        })),
      })),
    },
  })),
  requireRole: vi.fn(async (min: string) => {
    if (min === 'admin' && !['owner', 'admin'].includes(h.role)) {
      throw new Error('Forbidden')
    }
    return { userId: h.userId, accountId: 'acct-1', role: h.role }
  }),
  toErrorResponse: vi.fn((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'error'
    return new Response(JSON.stringify({ error: msg }), {
      status: msg === 'Forbidden' ? 403 : 500,
    })
  }),
}))

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: vi.fn(() => ({
    from: vi.fn((table: string) => ({
      update: vi.fn((patch: Record<string, unknown>) => {
        if (table === 'accounts' && typeof patch.auto_assign_enabled === 'boolean') {
          h.autoAssignEnabled = patch.auto_assign_enabled
        }
        if (table === 'profiles' && typeof patch.accepts_leads === 'boolean') {
          h.acceptsLeads = patch.accepts_leads
        }
        const b: Record<string, unknown> = {
          eq: vi.fn(() => b),
          select: vi.fn(() => b),
          single: vi.fn(async () => ({
            data: { auto_assign_enabled: h.autoAssignEnabled },
            error: null,
          })),
          maybeSingle: vi.fn(async () => ({
            data: h.memberFound
              ? { user_id: 'target-1', accepts_leads: h.acceptsLeads }
              : null,
            error: null,
          })),
        }
        return b
      }),
    })),
  })),
}))

import { GET as getAutoAssign, PATCH as patchAutoAssign } from './route'
import { PATCH as patchAcceptsLeads } from '../members/[userId]/accepts-leads/route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

describe('auto-assign & accepts-leads routes', () => {
  beforeEach(() => {
    __resetRateLimitForTests()
    h.role = 'admin'
    h.userId = 'user-1'
    h.autoAssignEnabled = false
    h.acceptsLeads = true
    h.memberFound = true
  })

  it('PATCH /api/account/auto-assign allows admin and rejects agent', async () => {
    const okRes = await patchAutoAssign(
      new Request('http://localhost/api/account/auto-assign', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_assign_enabled: true }),
      }),
    )
    expect(okRes.status).toBe(200)
    expect(await okRes.json()).toEqual({ auto_assign_enabled: true })

    const getRes = await getAutoAssign()
    expect(await getRes.json()).toEqual({ auto_assign_enabled: true })

    h.role = 'agent'
    const denyRes = await patchAutoAssign(
      new Request('http://localhost/api/account/auto-assign', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_assign_enabled: false }),
      }),
    )
    expect(denyRes.status).toBe(403)
  })

  it('PATCH /api/account/members/[userId]/accepts-leads lets agent toggle own only, admin toggle anyone, viewer blocked', async () => {
    h.role = 'agent'
    h.userId = 'agent-1'

    const selfRes = await patchAcceptsLeads(
      new Request('http://localhost/x', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accepts_leads: false }),
      }),
      { params: Promise.resolve({ userId: 'agent-1' }) },
    )
    expect(selfRes.status).toBe(200)

    const otherRes = await patchAcceptsLeads(
      new Request('http://localhost/x', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accepts_leads: false }),
      }),
      { params: Promise.resolve({ userId: 'agent-2' }) },
    )
    expect(otherRes.status).toBe(403)

    h.role = 'admin'
    const adminOtherRes = await patchAcceptsLeads(
      new Request('http://localhost/x', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accepts_leads: true }),
      }),
      { params: Promise.resolve({ userId: 'agent-2' }) },
    )
    expect(adminOtherRes.status).toBe(200)

    h.role = 'viewer'
    const viewerRes = await patchAcceptsLeads(
      new Request('http://localhost/x', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accepts_leads: true }),
      }),
      { params: Promise.resolve({ userId: 'user-1' }) },
    )
    expect(viewerRes.status).toBe(403)
  })
})
