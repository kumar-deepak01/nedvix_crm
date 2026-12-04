import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AiError } from '@/lib/ai/types'

const h = vi.hoisted(() => ({
  stored: null as { api_key: string; provider: string; base_url: string | null } | null,
  listResult: [{ id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite' }],
  listError: null as Error | null,
  lastKey: null as string | null,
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
    accountId: 'acc-1',
    userId: 'user-1',
    role: 'admin',
    supabase: {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: h.stored, error: null }),
          }),
        }),
      }),
    },
  }),
  toErrorResponse: (err: unknown) => ({
    body: { error: err instanceof Error ? err.message : 'error' },
    status: 403,
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (value: string) => `plain:${value}`,
}))

vi.mock('@/lib/ai/providers/gemini', () => ({
  listGeminiModels: async (apiKey: string) => {
    h.lastKey = apiKey
    if (h.listError) throw h.listError
    return h.listResult
  },
}))

import { POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

function post(body: Record<string, unknown>) {
  return POST(
    new Request('http://t/api/ai/models', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  ) as unknown as Promise<{ status: number; body: Record<string, unknown> }>
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.stored = null
  h.listError = null
  h.lastKey = null
  h.listResult = [{ id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' }]
})

describe('POST /api/ai/models', () => {
  it('returns curated models when no key is available', async () => {
    const res = await post({ provider: 'gemini' })
    expect(res.status).toBe(200)
    expect(res.body.source).toBe('curated')
    expect(Array.isArray(res.body.models)).toBe(true)
    expect(h.lastKey).toBeNull()
  })

  it('fetches live models with candidate api_key', async () => {
    const res = await post({ provider: 'gemini', api_key: 'AIza-candidate' })
    expect(res.status).toBe(200)
    expect(res.body.source).toBe('api')
    expect(h.lastKey).toBe('AIza-candidate')
  })

  it('reuses stored encrypted Gemini key when api_key is omitted', async () => {
    h.stored = { api_key: 'enc-gem', provider: 'gemini', base_url: null }
    const res = await post({ provider: 'gemini' })
    expect(res.status).toBe(200)
    expect(h.lastKey).toBe('plain:enc-gem')
  })

  it('never reuses stored key from another provider', async () => {
    h.stored = { api_key: 'enc-oai', provider: 'openai', base_url: null }
    const res = await post({ provider: 'gemini' })
    expect(res.status).toBe(200)
    expect(res.body.source).toBe('curated')
    expect(h.lastKey).toBeNull()
  })

  it('returns 400 with code when Gemini rejects the key', async () => {
    h.listError = new AiError('Google Gemini rejected the API key', {
      code: 'invalid_key',
      status: 401,
    })
    const res = await post({ provider: 'gemini', api_key: 'bad-key' })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('invalid_key')
  })
})
