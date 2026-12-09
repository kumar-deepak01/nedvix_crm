import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  creds: null as { phoneNumberId: string; wabaId: string | null; accessToken: string } | null,
  selectedColumns: '' as string,
  metaRow: null as Record<string, unknown> | null,
  verifyPhoneNumber: vi.fn(async () => ({})),
  getSubscribedApps: vi.fn(async () => [{ id: 'app-1' }]),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: vi.fn(async () => ({ data: { user: { id: 'user-1' } }, error: null })),
    },
    from: vi.fn((table: string) => ({
      select: vi.fn((cols: string) => {
        if (table === 'whatsapp_config') h.selectedColumns = cols
        return {
          eq: vi.fn(() => ({
            maybeSingle: vi.fn(async () => ({
              data: table === 'profiles' ? { account_id: 'acct-1' } : h.metaRow,
              error: null,
            })),
          })),
        }
      }),
    })),
  })),
}))

vi.mock('@/lib/whatsapp/require-token', () => ({
  WHATSAPP_SEND_NOT_CONFIGURED: 'WHATSAPP_SEND_NOT_CONFIGURED',
  requireWorkspaceWhatsAppToken: vi.fn(async () => h.creds),
}))

vi.mock('@/lib/whatsapp/meta-api', () => ({
  verifyPhoneNumber: h.verifyPhoneNumber,
  getSubscribedApps: h.getSubscribedApps,
}))

import { GET } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

describe('GET /api/whatsapp/config/verify-registration', () => {
  beforeEach(() => {
    __resetRateLimitForTests()
    h.creds = null
    h.selectedColumns = ''
    h.metaRow = null
    h.verifyPhoneNumber.mockClear()
    h.getSubscribedApps.mockClear()
  })

  it('returns 409 WHATSAPP_SEND_NOT_CONFIGURED when workspace has no access token (own_app mode)', async () => {
    const res = await GET()
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.code).toBe('WHATSAPP_SEND_NOT_CONFIGURED')
    expect(h.verifyPhoneNumber).not.toHaveBeenCalled()
  })

  it('selects only non-secret columns from user client and checks Meta using requireWorkspaceWhatsAppToken', async () => {
    h.creds = { phoneNumberId: 'pn-1', wabaId: 'waba-1', accessToken: 'plain-tok' }
    h.metaRow = {
      waba_id: 'waba-1',
      registered_at: '2026-01-01T00:00:00Z',
      last_registration_error: null,
      subscribed_apps_at: '2026-01-01T00:00:00Z',
    }

    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.live).toBe(true)
    expect(h.selectedColumns).not.toContain('*')
    expect(h.selectedColumns).not.toContain('access_token')
    expect(h.selectedColumns).not.toContain('app_secret')
    expect(h.selectedColumns).not.toContain('verify_token')
    expect(JSON.stringify(body)).not.toContain('plain-tok')
  })
})
