import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

let mockConv: { id: string; account_id: string; assigned_agent_id: string | null } | null = null

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: vi.fn(() => ({
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: vi.fn(async () => ({ data: mockConv, error: null })),
        })),
      })),
    })),
  })),
}))

import { checkConversationAccess, CONVERSATION_LOCKED } from './conversation-access'

const dummySupabase = {} as unknown as SupabaseClient

describe('checkConversationAccess', () => {
  beforeEach(() => {
    mockConv = { id: 'conv-1', account_id: 'acct-1', assigned_agent_id: null }
  })

  it('allows owner, admin, and viewer on unassigned or other-agent conversations', async () => {
    mockConv = { id: 'conv-1', account_id: 'acct-1', assigned_agent_id: 'other-user' }

    for (const role of ['owner', 'admin', 'viewer'] as const) {
      const res = await checkConversationAccess(
        { supabase: dummySupabase, accountId: 'acct-1', userId: 'user-1', role },
        'conv-1',
      )
      expect(res).toEqual({ ok: true, assignedAgentId: 'other-user' })
    }
  })

  it('blocks agent with 403 CONVERSATION_LOCKED when unassigned or assigned to another agent', async () => {
    // Unassigned
    const r1 = await checkConversationAccess(
      { supabase: dummySupabase, accountId: 'acct-1', userId: 'agent-1', role: 'agent' },
      'conv-1',
    )
    expect(r1).toEqual({
      ok: false,
      status: 403,
      code: CONVERSATION_LOCKED,
      error: 'Conversation is locked',
    })

    // Assigned to another agent
    mockConv = { id: 'conv-1', account_id: 'acct-1', assigned_agent_id: 'agent-2' }
    const r2 = await checkConversationAccess(
      { supabase: dummySupabase, accountId: 'acct-1', userId: 'agent-1', role: 'agent' },
      'conv-1',
    )
    expect(r2).toEqual({
      ok: false,
      status: 403,
      code: CONVERSATION_LOCKED,
      error: 'Conversation is locked',
    })
  })

  it('allows agent when conversation is assigned to them', async () => {
    mockConv = { id: 'conv-1', account_id: 'acct-1', assigned_agent_id: 'agent-1' }
    const res = await checkConversationAccess(
      { supabase: dummySupabase, accountId: 'acct-1', userId: 'agent-1', role: 'agent' },
      'conv-1',
    )
    expect(res).toEqual({ ok: true, assignedAgentId: 'agent-1' })
  })

  it('returns 404 for cross-tenant conversation', async () => {
    mockConv = { id: 'conv-1', account_id: 'acct-2', assigned_agent_id: 'agent-1' }
    const res = await checkConversationAccess(
      { supabase: dummySupabase, accountId: 'acct-1', userId: 'user-1', role: 'owner' },
      'conv-1',
    )
    expect(res).toEqual({ ok: false, status: 404, error: 'Conversation not found' })
  })
})
