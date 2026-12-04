import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CoexistenceError } from '@/lib/whatsapp/coexistence/types'

const h = vi.hoisted(() => ({
  accountId: 'acc-1',
  userId: 'user-1',
  coexEnabled: true,
  consumeError: null as Error | null,
  completeCalls: [] as Record<string, unknown>[],
  rpcCalls: [] as { fn: string; params: Record<string, unknown> }[],
  rpcError: null as { code?: string; message: string } | null,
}))

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      body,
      status: init?.status ?? 200,
    }),
  },
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({
    accountId: h.accountId,
    userId: h.userId,
    role: 'admin',
    supabase: {},
  }),
  toErrorResponse: (err: unknown) => ({
    body: { error: err instanceof Error ? err.message : 'error' },
    status: 403,
  }),
}))

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({
    rpc: async (fn: string, params: Record<string, unknown>) => {
      h.rpcCalls.push({ fn, params })
      return { error: h.rpcError }
    },
  }),
}))

vi.mock('@/lib/whatsapp/coexistence/feature-flag', () => ({
  getCoexistenceAvailability: async () => ({
    enabled: h.coexEnabled,
    appId: 'app-1',
    configId: 'cfg-1',
    configured: true,
  }),
}))

vi.mock('@/lib/whatsapp/coexistence/oauth-state', () => ({
  issueOAuthState: async () => ({ state: 'nonce-123', expiresAt: '2099-01-01T00:00:00Z' }),
  consumeOAuthState: async () => {
    if (h.consumeError) throw h.consumeError
  },
}))

vi.mock('@/lib/whatsapp/coexistence/complete', () => ({
  completeCoexistenceOnboarding: async (_db: unknown, input: Record<string, unknown>) => {
    h.completeCalls.push(input)
    return {
      connection: { id: 'coex-1' },
      requiresSwitchConfirmation: false,
      activatedImmediately: true,
    }
  },
}))

import { POST as issueStatePOST } from './state/route'
import { POST as completePOST } from './complete/route'
import { POST as switchPOST } from './switch/route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

beforeEach(() => {
  __resetRateLimitForTests()
  h.accountId = 'acc-1'
  h.userId = 'user-1'
  h.coexEnabled = true
  h.consumeError = null
  h.completeCalls = []
  h.rpcCalls = []
  h.rpcError = null
})

describe('Coexistence API routes — CSRF & atomic switching', () => {
  it('POST /state issues a nonce when enabled and 403s when disabled', async () => {
    const okRes = (await issueStatePOST()) as unknown as { status: number; body: { state?: string } }
    expect(okRes.status).toBe(200)
    expect(okRes.body.state).toBe('nonce-123')

    h.coexEnabled = false
    const offRes = (await issueStatePOST()) as unknown as { status: number }
    expect(offRes.status).toBe(403)
  })

  it('POST /complete rejects missing or invalid OAuth state before code exchange', async () => {
    const missingState = (await completePOST(
      new Request('http://t/api/whatsapp/coexistence/complete', {
        method: 'POST',
        body: JSON.stringify({ code: 'c1', waba_id: '123', phone_number_id: '456' }),
      }),
    )) as unknown as { status: number }
    expect(missingState.status).toBe(400)
    expect(h.completeCalls).toHaveLength(0)

    h.consumeError = new CoexistenceError('invalid_oauth_state', 'Replayed state', 400)
    const badState = (await completePOST(
      new Request('http://t/api/whatsapp/coexistence/complete', {
        method: 'POST',
        body: JSON.stringify({
          state: 'replayed',
          code: 'c1',
          waba_id: '123',
          phone_number_id: '456',
        }),
      }),
    )) as unknown as { status: number; body: { code?: string } }
    expect(badState.status).toBe(400)
    expect(badState.body.code).toBe('invalid_oauth_state')
    expect(h.completeCalls).toHaveLength(0)
  })

  it('POST /switch enforces confirmed === true and delegates to atomic RPCs', async () => {
    const unconfirmed = (await switchPOST(
      new Request('http://t/api/whatsapp/coexistence/switch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'switch_to_coexistence',
          coexistence_connection_id: 'coex-1',
        }),
      }),
    )) as unknown as { status: number; body: { code?: string } }
    expect(unconfirmed.status).toBe(400)
    expect(unconfirmed.body.code).toBe('confirmation_required')
    expect(h.rpcCalls).toHaveLength(0)

    const confirmedSwitch = (await switchPOST(
      new Request('http://t/api/whatsapp/coexistence/switch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'switch_to_coexistence',
          coexistence_connection_id: 'coex-1',
          confirmed: true,
        }),
      }),
    )) as unknown as { status: number }
    expect(confirmedSwitch.status).toBe(200)
    expect(h.rpcCalls[0]).toEqual({
      fn: 'switch_whatsapp_to_coexistence',
      params: { p_account_id: 'acc-1', p_user_id: 'user-1', p_coex_id: 'coex-1' },
    })

    const rollback = (await switchPOST(
      new Request('http://t/api/whatsapp/coexistence/switch', {
        method: 'POST',
        body: JSON.stringify({ action: 'rollback_to_manual', confirmed: true }),
      }),
    )) as unknown as { status: number }
    expect(rollback.status).toBe(200)
    expect(h.rpcCalls[1]).toEqual({
      fn: 'rollback_whatsapp_to_manual',
      params: { p_account_id: 'acc-1', p_user_id: 'user-1' },
    })
  })
})
