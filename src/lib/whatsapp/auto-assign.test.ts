import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { maybeAutoAssignConversation } from './auto-assign'

interface ProfileRow {
  id: string
  user_id: string
  account_id: string
  account_role: 'owner' | 'admin' | 'agent' | 'viewer'
  accepts_leads: boolean
  created_at: string
}

interface ConvRow {
  id: string
  account_id: string
  assigned_agent_id: string | null
}

function makeFakeAdmin(opts: {
  autoAssignEnabled: boolean
  profiles: ProfileRow[]
  conversations: ConvRow[]
  rpcThrows?: boolean
  rpcError?: { message: string } | null
}) {
  let lastAgentId: string | null = null
  const notifications: Array<Record<string, unknown>> = []
  let rpcCalls = 0

  // Simulates the exact SQL logic of `assign_next_agent(p_conversation_id)`
  function runAssignRpc(conversationId: string): string | null {
    const conv = opts.conversations.find((c) => c.id === conversationId)
    if (!conv || conv.assigned_agent_id !== null) return null

    const eligible = opts.profiles
      .filter(
        (p) =>
          p.account_id === conv.account_id &&
          p.accepts_leads === true &&
          ['owner', 'admin', 'agent'].includes(p.account_role),
      )
      .sort((a, b) =>
        a.created_at === b.created_at
          ? a.id.localeCompare(b.id)
          : a.created_at.localeCompare(b.created_at),
      )

    if (eligible.length === 0) return null

    const idx = lastAgentId
      ? eligible.findIndex((p) => p.user_id === lastAgentId)
      : -1
    const chosen =
      idx === -1 || idx >= eligible.length - 1
        ? eligible[0].user_id
        : eligible[idx + 1].user_id

    conv.assigned_agent_id = chosen
    lastAgentId = chosen
    return chosen
  }

  const admin = {
    rpc: vi.fn(async (_fn: string, params: { p_conversation_id: string }) => {
      rpcCalls += 1
      if (opts.rpcThrows) throw new Error('boom')
      if (opts.rpcError) return { data: null, error: opts.rpcError }
      return { data: runAssignRpc(params.p_conversation_id), error: null }
    }),
    from: vi.fn((table: string) => {
      const eqs: Record<string, unknown> = {}
      const ins: Record<string, unknown[]> = {}
      const b: Record<string, unknown> = {
        select: vi.fn(() => b),
        eq: vi.fn((col: string, val: unknown) => {
          eqs[col] = val
          return b
        }),
        in: vi.fn((col: string, vals: unknown[]) => {
          ins[col] = vals
          return b
        }),
        limit: vi.fn(() => {
          if (table === 'notifications') {
            const matched = notifications.filter(
              (n) =>
                n.account_id === eqs.account_id &&
                n.conversation_id === eqs.conversation_id &&
                n.type === eqs.type,
            )
            return Promise.resolve({ data: matched.slice(0, 1), error: null })
          }
          return Promise.resolve({ data: [], error: null })
        }),
        maybeSingle: vi.fn(async () => {
          if (table === 'accounts') {
            return {
              data: { auto_assign_enabled: opts.autoAssignEnabled },
              error: null,
            }
          }
          if (table === 'conversations') {
            const conv = opts.conversations.find((c) => c.id === eqs.id) ?? null
            return { data: conv, error: null }
          }
          return { data: null, error: null }
        }),
        insert: vi.fn(async (rows: Array<Record<string, unknown>>) => {
          notifications.push(...rows)
          return { error: null }
        }),
        then: (resolve: (v: unknown) => unknown) => {
          if (table === 'profiles') {
            const matched = opts.profiles.filter(
              (p) =>
                p.account_id === eqs.account_id &&
                (!ins.account_role || ins.account_role.includes(p.account_role)),
            )
            return resolve({ data: matched, error: null })
          }
          return resolve({ data: [], error: null })
        },
      }
      return b
    }),
  }

  return {
    admin: admin as unknown as SupabaseClient,
    notifications,
    getRpcCalls: () => rpcCalls,
  }
}

const PROFILES_3: ProfileRow[] = [
  {
    id: 'p1',
    user_id: 'agent-1',
    account_id: 'acct-1',
    account_role: 'owner',
    accepts_leads: true,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'p2',
    user_id: 'agent-2',
    account_id: 'acct-1',
    account_role: 'admin',
    accepts_leads: true,
    created_at: '2026-01-02T00:00:00Z',
  },
  {
    id: 'p3',
    user_id: 'agent-3',
    account_id: 'acct-1',
    account_role: 'agent',
    accepts_leads: true,
    created_at: '2026-01-03T00:00:00Z',
  },
]

describe('maybeAutoAssignConversation', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('assigns round-robin across 3 eligible agents and wraps around', async () => {
    const convs: ConvRow[] = [
      { id: 'c1', account_id: 'acct-1', assigned_agent_id: null },
      { id: 'c2', account_id: 'acct-1', assigned_agent_id: null },
      { id: 'c3', account_id: 'acct-1', assigned_agent_id: null },
      { id: 'c4', account_id: 'acct-1', assigned_agent_id: null },
    ]
    const fake = makeFakeAdmin({
      autoAssignEnabled: true,
      profiles: PROFILES_3,
      conversations: convs,
    })

    const r1 = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c1',
      contactId: 'ct1',
      contactLabel: 'Lead 1',
    })
    const r2 = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c2',
      contactId: 'ct2',
      contactLabel: 'Lead 2',
    })
    const r3 = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c3',
      contactId: 'ct3',
      contactLabel: 'Lead 3',
    })
    const r4 = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c4',
      contactId: 'ct4',
      contactLabel: 'Lead 4',
    })

    expect([
      r1.assignedAgentId,
      r2.assignedAgentId,
      r3.assignedAgentId,
      r4.assignedAgentId,
    ]).toEqual(['agent-1', 'agent-2', 'agent-3', 'agent-1'])
  })

  it('skips accepts_leads=false and viewer roles', async () => {
    const profiles: ProfileRow[] = [
      { ...PROFILES_3[0], accepts_leads: false },
      { ...PROFILES_3[1], account_role: 'viewer', accepts_leads: true },
      PROFILES_3[2],
    ]
    const convs: ConvRow[] = [
      { id: 'c1', account_id: 'acct-1', assigned_agent_id: null },
      { id: 'c2', account_id: 'acct-1', assigned_agent_id: null },
    ]
    const fake = makeFakeAdmin({
      autoAssignEnabled: true,
      profiles,
      conversations: convs,
    })

    const r1 = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c1',
      contactId: 'ct1',
      contactLabel: 'Lead 1',
    })
    const r2 = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c2',
      contactId: 'ct2',
      contactLabel: 'Lead 2',
    })

    expect(r1.assignedAgentId).toBe('agent-3')
    expect(r2.assignedAgentId).toBe('agent-3')
  })

  it('notifies owner/admins once per conversation when no eligible agent exists', async () => {
    const profiles: ProfileRow[] = [
      { ...PROFILES_3[0], accepts_leads: false },
      { ...PROFILES_3[1], accepts_leads: false },
      { ...PROFILES_3[2], account_role: 'viewer', accepts_leads: true },
    ]
    const convs: ConvRow[] = [
      { id: 'c1', account_id: 'acct-1', assigned_agent_id: null },
    ]
    const fake = makeFakeAdmin({
      autoAssignEnabled: true,
      profiles,
      conversations: convs,
    })

    const r1 = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c1',
      contactId: 'ct1',
      contactLabel: 'Alice',
    })
    const r2 = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c1',
      contactId: 'ct1',
      contactLabel: 'Alice',
    })

    expect(r1.assignedAgentId).toBeNull()
    expect(r2.assignedAgentId).toBeNull()
    expect(convs[0].assigned_agent_id).toBeNull()
    // Only 2 notifications inserted (one for owner, one for admin), throttled on 2nd call
    expect(fake.notifications).toHaveLength(2)
    expect(fake.notifications.map((n) => n.user_id)).toEqual(['agent-1', 'agent-2'])
    expect(fake.notifications[0].type).toBe('unassigned_lead')
  })

  it('never reassigns an already-assigned conversation', async () => {
    const convs: ConvRow[] = [
      { id: 'c1', account_id: 'acct-1', assigned_agent_id: 'agent-2' },
    ]
    const fake = makeFakeAdmin({
      autoAssignEnabled: true,
      profiles: PROFILES_3,
      conversations: convs,
    })

    const res = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c1',
      contactId: 'ct1',
      contactLabel: 'Alice',
      currentAssignedAgentId: 'agent-2',
    })

    expect(res).toEqual({ assignedAgentId: 'agent-2', skipped: true })
    expect(fake.getRpcCalls()).toBe(0)
  })

  it('does nothing when auto_assign_enabled is false (default OFF)', async () => {
    const convs: ConvRow[] = [
      { id: 'c1', account_id: 'acct-1', assigned_agent_id: null },
    ]
    const fake = makeFakeAdmin({
      autoAssignEnabled: false,
      profiles: PROFILES_3,
      conversations: convs,
    })

    const res = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c1',
      contactId: 'ct1',
      contactLabel: 'Alice',
    })

    expect(res).toEqual({ assignedAgentId: null, skipped: true })
    expect(fake.getRpcCalls()).toBe(0)
    expect(convs[0].assigned_agent_id).toBeNull()
  })

  it('catches RPC errors/exceptions without throwing so message processing never fails', async () => {
    const convs: ConvRow[] = [
      { id: 'c1', account_id: 'acct-1', assigned_agent_id: null },
    ]
    const fake = makeFakeAdmin({
      autoAssignEnabled: true,
      profiles: PROFILES_3,
      conversations: convs,
      rpcThrows: true,
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = await maybeAutoAssignConversation({
      admin: fake.admin,
      accountId: 'acct-1',
      conversationId: 'c1',
      contactId: 'ct1',
      contactLabel: 'Alice',
    })

    expect(res).toEqual({ assignedAgentId: null, skipped: false })
    expect(warnSpy).toHaveBeenCalledTimes(1)
  })
})
