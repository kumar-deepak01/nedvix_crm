import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const mockRequireRole = vi.fn()
const mockExchangeCode = vi.fn()
const mockListWabaPhones = vi.fn()
const mockSubscribeWaba = vi.fn()
const mockEncrypt = vi.fn((s: string) => `enc:${s}`)
const mockAdminDb = {
  from: vi.fn(),
}

vi.mock('@/lib/auth/account', () => ({
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
  toErrorResponse: (err: unknown) =>
    Response.json(
      { error: err instanceof Error ? err.message : 'Error' },
      { status: 500 },
    ),
}))

vi.mock('@/lib/rate-limit', () => ({
  RATE_LIMITS: { whatsappAdmin: { max: 30, windowMs: 60_000 } },
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: () => Response.json({ error: 'Rate limited' }, { status: 429 }),
}))

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => mockAdminDb,
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: (s: string) => mockEncrypt(s),
}))

vi.mock('@/lib/whatsapp/coexistence/meta-client', () => ({
  exchangeEmbeddedSignupCode: (...args: unknown[]) => mockExchangeCode(...args),
}))

vi.mock('@/lib/whatsapp/meta-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/whatsapp/meta-api')>()
  return {
    ...actual,
    listWabaPhoneNumbers: (...args: unknown[]) => mockListWabaPhones(...args),
    subscribeWabaToApp: (...args: unknown[]) => mockSubscribeWaba(...args),
  }
})

describe('POST /api/whatsapp/embedded-signup', () => {
  const origAppId = process.env.META_APP_ID
  const origAppSecret = process.env.META_APP_SECRET

  beforeEach(() => {
    process.env.META_APP_ID = '1234567890'
    process.env.META_APP_SECRET = 'test-secret'
    mockRequireRole.mockResolvedValue({ accountId: 'acc-1', userId: 'user-1' })
    mockExchangeCode.mockResolvedValue({ accessToken: 'meta-access-tok' })
    mockListWabaPhones.mockResolvedValue([{ id: '222333444' }])
    mockSubscribeWaba.mockResolvedValue(undefined)
  })

  afterEach(() => {
    process.env.META_APP_ID = origAppId
    process.env.META_APP_SECRET = origAppSecret
    vi.clearAllMocks()
  })

  it('returns 503 when server META_APP_ID or META_APP_SECRET is missing', async () => {
    delete process.env.META_APP_ID
    const res = await POST(
      new Request('https://crm.example/api/whatsapp/embedded-signup', {
        method: 'POST',
        body: JSON.stringify({ code: 'abc', waba_id: '111', phone_number_id: '222' }),
      }),
    )
    expect(res.status).toBe(503)
  })

  it('rejects invalid non-numeric waba_id or phone_number_id with 400', async () => {
    const res = await POST(
      new Request('https://crm.example/api/whatsapp/embedded-signup', {
        method: 'POST',
        body: JSON.stringify({ code: 'abc', waba_id: 'not-digits', phone_number_id: '222' }),
      }),
    )
    expect(res.status).toBe(400)
  })

  it('rejects phone_number_id already claimed by another workspace with 409', async () => {
    mockAdminDb.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          neq: () => ({
            maybeSingle: async () => ({ data: { account_id: 'other-acc' } }),
          }),
        }),
      }),
    }))

    const res = await POST(
      new Request('https://crm.example/api/whatsapp/embedded-signup', {
        method: 'POST',
        body: JSON.stringify({
          code: 'auth-code',
          waba_id: '111222333',
          phone_number_id: '222333444',
        }),
      }),
    )
    expect(res.status).toBe(409)
  })

  it('exchanges code, verifies WABA ownership, subscribes webhook, and saves encrypted token', async () => {
    const inserts: Array<Record<string, unknown>> = []
    mockAdminDb.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          neq: () => ({
            maybeSingle: async () => ({ data: null }),
          }),
          maybeSingle: async () => ({ data: null }),
        }),
      }),
      insert: async (row: Record<string, unknown>) => {
        inserts.push(row)
        return { error: null }
      },
    }))

    const res = await POST(
      new Request('https://crm.example/api/whatsapp/embedded-signup', {
        method: 'POST',
        body: JSON.stringify({
          code: 'auth-code',
          waba_id: '111222333',
          phone_number_id: '222333444',
        }),
      }),
    )
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json).toEqual({
      connected: true,
      waba_id: '111222333',
      phone_number_id: '222333444',
      subscribed: true,
    })
    expect(mockSubscribeWaba).toHaveBeenCalledWith({
      wabaId: '111222333',
      accessToken: 'meta-access-tok',
    })
    expect(inserts[0]?.access_token).toBe('enc:meta-access-tok')
    expect(inserts[0]?.connection_mode).toBe('embedded_signup')
  })
})
