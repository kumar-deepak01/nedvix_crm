import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  role: 'admin' as 'owner' | 'admin' | 'agent' | 'viewer',
  userId: 'user-1',
  assignedAgentId: null as string | null,
  lastUpdate: null as Record<string, unknown> | null,
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => ({
    supabase: {
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(async () => ({ data: { id: 'conv-1' }, error: null })),
            })),
          })),
        })),
        update: vi.fn((patch: Record<string, unknown>) => {
          h.lastUpdate = patch
          return {
            eq: vi.fn(() => ({
              eq: vi.fn(async () => ({ error: null })),
            })),
          }
        }),
      })),
    },
    accountId: 'acct-1',
    userId: h.userId,
    role: h.role,
  })),
  toErrorResponse: vi.fn((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'error'
    return new Response(JSON.stringify({ error: msg }), { status: 500 })
  }),
}))

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: vi.fn(() => ({
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: vi.fn(async () => ({
            data: {
              id: 'conv-1',
              account_id: 'acct-1',
              assigned_agent_id: h.assignedAgentId,
            },
            error: null,
          })),
        })),
      })),
    })),
  })),
}))

import { POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

describe('POST /api/ai/autoreply/[conversationId]', () => {
  beforeEach(() => {
    __resetRateLimitForTests()
    h.role = 'admin'
    h.userId = 'user-1'
    h.assignedAgentId = null
    h.lastUpdate = null
  })

  it('rejects agent on unassigned/other-agent conversation with 403 CONVERSATION_LOCKED', async () => {
    h.role = 'agent'
    h.userId = 'agent-1'
    h.assignedAgentId = 'agent-2'

    const res = await POST(
      new Request('http://localhost/api/ai/autoreply/conv-1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: true, assign_to_me: true }),
      }),
      { params: Promise.resolve({ conversationId: 'conv-1' }) },
    )

    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.code).toBe('CONVERSATION_LOCKED')
  })

  it('allows admin to assign_to_me on Take over and preserves counsellor assignment on Resume AI', async () => {
    h.role = 'admin'
    h.userId = 'admin-1'

    const res1 = await POST(
      new Request('http://localhost/api/ai/autoreply/conv-1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: true, assign_to_me: true }),
      }),
      { params: Promise.resolve({ conversationId: 'conv-1' }) },
    )
    expect(res1.status).toBe(200)
    expect(h.lastUpdate?.assigned_agent_id).toBe('admin-1')

    const res2 = await POST(
      new Request('http://localhost/api/ai/autoreply/conv-1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: false }),
      }),
      { params: Promise.resolve({ conversationId: 'conv-1' }) },
    )
    expect(res2.status).toBe(200)
    expect(h.lastUpdate).not.toHaveProperty('assigned_agent_id')
  })

  it('allows agent to pause/resume AI on their own conversation without modifying assigned_agent_id', async () => {
    h.role = 'agent'
    h.userId = 'agent-1'
    h.assignedAgentId = 'agent-1'

    const res = await POST(
      new Request('http://localhost/api/ai/autoreply/conv-1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: false }),
      }),
      { params: Promise.resolve({ conversationId: 'conv-1' }) },
    )
    expect(res.status).toBe(200)
    expect(h.lastUpdate).not.toHaveProperty('assigned_agent_id')
  })
})
