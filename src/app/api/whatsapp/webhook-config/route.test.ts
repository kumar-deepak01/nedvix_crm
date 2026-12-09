import { beforeEach, describe, expect, it, vi } from 'vitest'

let storedRow: Record<string, unknown> | null = null
let otherRows: Array<{ account_id: string; verify_token: string | null }> = []
let lastInsert: Record<string, unknown> | null = null
let lastUpdate: Record<string, unknown> | null = null

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => ({ accountId: 'acct-1', userId: 'user-1' })),
  toErrorResponse: vi.fn((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'error'
    return new Response(JSON.stringify({ error: msg }), { status: 500 })
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: vi.fn((v: string) => `enc:${v}`),
  decrypt: vi.fn((v: string) => (v.startsWith('enc:') ? v.slice(4) : v)),
}))

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: vi.fn(() => ({
    from: vi.fn(() => {
      let isNeq = false
      const b: Record<string, unknown> = {}
      b.select = vi.fn(() => b)
      b.eq = vi.fn(() => b)
      b.neq = vi.fn(() => {
        isNeq = true
        return b
      })
      b.not = vi.fn(() => b)
      b.maybeSingle = vi.fn(async () => ({ data: storedRow, error: null }))
      b.insert = vi.fn((row: Record<string, unknown>) => {
        lastInsert = row
        storedRow = { id: 'cfg-1', ...row }
        return { error: null }
      })
      b.update = vi.fn((patch: Record<string, unknown>) => {
        lastUpdate = patch
        storedRow = { ...(storedRow ?? {}), ...patch }
        return {
          eq: vi.fn(async () => ({ error: null })),
        }
      })
      b.then = (resolve: (v: unknown) => unknown) =>
        resolve({ data: isNeq ? otherRows : storedRow ? [storedRow] : [], error: null })
      return b
    }),
  })),
}))

import { GET, POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

describe('/api/whatsapp/webhook-config', () => {
  beforeEach(() => {
    __resetRateLimitForTests()
    storedRow = null
    otherRows = []
    lastInsert = null
    lastUpdate = null
  })

  it('POST creates an own_app row with auto-generated verify_token and encrypted app_secret, never returning secrets', async () => {
    const res = await POST(
      new Request('http://localhost/api/whatsapp/webhook-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app_secret: 'my-super-secret',
          app_id: '123456789',
        }),
      }),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.has_app_secret).toBe(true)
    expect(body.has_access_token).toBe(false)
    expect(body.connection_mode).toBe('own_app')
    expect(typeof body.verify_token).toBe('string')
    expect(body.verify_token.length).toBe(48)

    // Never return raw or encrypted app_secret in response
    expect(JSON.stringify(body)).not.toContain('my-super-secret')
    expect(JSON.stringify(body)).not.toContain('enc:my-super-secret')

    // Stored encrypted in DB
    expect(lastInsert?.app_secret).toBe('enc:my-super-secret')
    expect(lastInsert?.verify_token).toBe(`enc:${body.verify_token}`)
    expect(lastInsert?.phone_number_id).toBeNull()
    expect(lastInsert?.access_token).toBeNull()
  })

  it('POST rejects a verify_token already used by another workspace', async () => {
    otherRows = [{ account_id: 'acct-2', verify_token: 'enc:taken-token' }]

    const res = await POST(
      new Request('http://localhost/api/whatsapp/webhook-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verify_token: 'taken-token',
          app_secret: 'secret-1',
        }),
      }),
    )

    expect(res.status).toBe(409)
  })

  it('GET returns booleans and decrypted verify_token, never app_secret or access_token', async () => {
    storedRow = {
      phone_number_id: null,
      app_id: '999',
      app_secret: 'enc:top-secret-value',
      access_token: 'enc:meta-access-token',
      verify_token: 'enc:verify-123',
      connection_mode: 'own_app',
      webhook_verified_at: '2026-01-01T00:00:00Z',
      last_inbound_at: null,
      last_signature_failure_at: null,
    }

    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.has_app_secret).toBe(true)
    expect(body.has_access_token).toBe(true)
    expect(body.verify_token).toBe('verify-123')
    expect(JSON.stringify(body)).not.toContain('top-secret-value')
    expect(JSON.stringify(body)).not.toContain('meta-access-token')
  })

  it('POST updates existing row in place and resets webhook_verified_at on regenerate_verify_token', async () => {
    storedRow = {
      id: 'cfg-1',
      verify_token: 'enc:old-token',
      app_secret: 'enc:old-secret',
      app_id: '111',
      connection_mode: 'own_app',
    }

    const res = await POST(
      new Request('http://localhost/api/whatsapp/webhook-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ regenerate_verify_token: true }),
      }),
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.verify_token).not.toBe('old-token')
    expect(lastUpdate?.webhook_verified_at).toBeNull()
  })
})
