import { beforeEach, describe, expect, it, vi } from 'vitest'

let mockRow: { phone_number_id: string | null; waba_id: string | null; access_token: string | null } | null = null
let mockError: { message: string } | null = null

const h = vi.hoisted(() => ({
  throwOnAdmin: false,
}))

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: vi.fn(() => {
    if (h.throwOnAdmin) throw new Error('supabaseKey is required.')
    return {
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn(async () => ({ data: mockRow, error: mockError })),
          })),
        })),
      })),
    }
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: vi.fn((val: string) => {
    if (val === 'bad-cipher') throw new Error('decrypt failed')
    return `plain:${val}`
  }),
}))

import { requireWorkspaceWhatsAppToken } from './require-token'

describe('requireWorkspaceWhatsAppToken', () => {
  beforeEach(() => {
    h.throwOnAdmin = false
    mockRow = null
    mockError = null
  })

  it('returns null when no whatsapp_config row exists', async () => {
    const res = await requireWorkspaceWhatsAppToken('acct-1')
    expect(res).toBeNull()
  })

  it('returns null when access_token is NULL (receive-only own_app mode)', async () => {
    mockRow = { phone_number_id: '123', waba_id: null, access_token: null }
    const res = await requireWorkspaceWhatsAppToken('acct-1')
    expect(res).toBeNull()
  })

  it('returns null when phone_number_id is NULL and requirePhoneNumberId is true', async () => {
    mockRow = { phone_number_id: null, waba_id: null, access_token: 'enc-tok' }
    const res = await requireWorkspaceWhatsAppToken('acct-1', undefined, { requirePhoneNumberId: true })
    expect(res).toBeNull()
  })

  it('returns null when decryption fails', async () => {
    mockRow = { phone_number_id: '123', waba_id: 'waba-1', access_token: 'bad-cipher' }
    const res = await requireWorkspaceWhatsAppToken('acct-1')
    expect(res).toBeNull()
  })

  it('rethrows and logs SUPABASE_SERVICE_ROLE_KEY missing outside test env when supabaseAdmin throws', async () => {
    h.throwOnAdmin = true
    const origVitest = process.env.VITEST
    const origNodeEnv = process.env.NODE_ENV
    delete process.env.VITEST
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(
        requireWorkspaceWhatsAppToken('acct-1', { from: vi.fn() }),
      ).rejects.toThrow('supabaseKey is required.')
      expect(errSpy).toHaveBeenCalledWith('SUPABASE_SERVICE_ROLE_KEY missing')
    } finally {
      if (origVitest !== undefined) process.env.VITEST = origVitest
      ;(process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv
      errSpy.mockRestore()
    }
  })

  it('returns decrypted token and phoneNumberId when configured', async () => {
    mockRow = { phone_number_id: '123', waba_id: 'waba-1', access_token: 'enc-tok' }
    const res = await requireWorkspaceWhatsAppToken('acct-1')
    expect(res).toEqual({
      phoneNumberId: '123',
      wabaId: 'waba-1',
      accessToken: 'plain:enc-tok',
    })
  })
})
