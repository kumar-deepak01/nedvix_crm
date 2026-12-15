import crypto from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  afterCallbacks: [] as (() => Promise<void> | void)[],
  getMediaUrl: vi.fn(),
  downloadMedia: vi.fn(),
  maybeAutoAssignConversation: vi.fn(async () => ({ assignedAgentId: null, skipped: true })),
  state: {
    whatsappConfigs: [] as Array<Record<string, unknown>>,
    configUpdates: [] as Array<{ patch: Record<string, unknown>; eqs: Record<string, unknown> }>,
    messageUpserts: [] as Array<Record<string, unknown>>,
    messageUpsertResult: [{ id: 'msg-1' }] as Array<{ id: string }>,
    contactInserts: [] as Array<Record<string, unknown>>,
  },
}))

vi.mock('@/lib/whatsapp/auto-assign', () => ({
  maybeAutoAssignConversation: h.maybeAutoAssignConversation,
}))

vi.mock('next/server', async () => {
  const actual = await vi.importActual<typeof import('next/server')>('next/server')
  return {
    ...actual,
    after: vi.fn((cb: () => Promise<void> | void) => {
      h.afterCallbacks.push(cb)
    }),
  }
})

vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: vi.fn((v: string) => `enc:${v}`),
  decrypt: vi.fn((v: string) => (v.startsWith('enc:') ? v.slice(4) : v)),
  isLegacyFormat: vi.fn(() => false),
}))

vi.mock('@/lib/whatsapp/meta-api', () => ({
  getMediaUrl: h.getMediaUrl,
  downloadMedia: h.downloadMedia,
  markMessageAsRead: vi.fn(async () => {}),
}))

vi.mock('@/lib/whatsapp/mirror-inbound-media', () => ({
  mirrorInboundMedia: vi.fn(),
}))

vi.mock('@/lib/automations/engine', () => ({
  resumeAwaitingReply: vi.fn(async () => false),
  runAutomationsForTrigger: vi.fn(async () => {}),
  runAutomationsForTriggersBatch: vi.fn(async () => ({ hasActiveAutoResponders: false })),
}))

vi.mock('@/lib/flows/engine', () => ({
  dispatchInboundToFlows: vi.fn(async () => false),
}))

vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: vi.fn(async () => {}),
}))

vi.mock('@/lib/webhooks/deliver', () => ({
  dispatchWebhookEvent: vi.fn(async () => {}),
}))

vi.mock('@/lib/whatsapp/broadcast-recipient-webhook', () => ({
  applyBroadcastRecipientStatus: vi.fn(async () => {}),
  flagBroadcastReply: vi.fn(async () => {}),
}))

vi.mock('@/lib/conversations/reopen', () => ({
  reopenClosedConversation: vi.fn(async () => {}),
}))

vi.mock('@/lib/conversations/first-inbound', () => ({
  claimFirstInboundMessage: vi.fn(async () => false),
}))

vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: vi.fn(async () => ({ id: 'contact-1', name: 'Test User' })),
  isUniqueViolation: vi.fn(() => false),
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    rpc: vi.fn(async () => ({ data: 1, error: null })),
    from: vi.fn((table: string) => {
      const eqs: Record<string, unknown> = {}
      const isNulls: string[] = []
      let notNullCol: string | null = null
      let updatePatch: Record<string, unknown> | null = null

      const filterRows = () => {
        if (table !== 'whatsapp_config') return []
        return h.state.whatsappConfigs.filter((row) => {
          for (const [k, v] of Object.entries(eqs)) {
            if (row[k] !== v) return false
          }
          for (const k of isNulls) {
            if (row[k] !== null && row[k] !== undefined) return false
          }
          if (notNullCol && (row[notNullCol] === null || row[notNullCol] === undefined)) {
            return false
          }
          return true
        })
      }

      const b: Record<string, unknown> = {}
      b.select = vi.fn(() => b)
      b.eq = vi.fn((col: string, val: unknown) => {
        eqs[col] = val
        return b
      })
      b.is = vi.fn((col: string, val: unknown) => {
        if (val === null) isNulls.push(col)
        return b
      })
      b.not = vi.fn((col: string) => {
        notNullCol = col
        return b
      })
      b.limit = vi.fn(() => b)
      b.order = vi.fn(() => b)
      b.or = vi.fn(() => b)
      b.update = vi.fn((patch: Record<string, unknown>) => {
        updatePatch = patch
        return b
      })
      b.insert = vi.fn((row: Record<string, unknown>) => {
        if (table === 'contacts') h.state.contactInserts.push(row)
        return {
          select: vi.fn(() => ({
            single: vi.fn(async () => ({ data: { id: `${table}-new`, ...row }, error: null })),
          })),
        }
      })
      b.upsert = vi.fn((row: Record<string, unknown>) => {
        if (table === 'messages') h.state.messageUpserts.push(row)
        return {
          select: vi.fn(async () => ({ data: h.state.messageUpsertResult, error: null })),
        }
      })
      b.maybeSingle = vi.fn(async () => {
        if (table === 'whatsapp_config') {
          if (updatePatch) {
            const matched = filterRows()
            h.state.configUpdates.push({ patch: updatePatch, eqs: { ...eqs } })
            if (matched[0]) Object.assign(matched[0], updatePatch)
            return { data: matched[0] ?? null, error: null }
          }
          return { data: filterRows()[0] ?? null, error: null }
        }
        if (table === 'conversations') {
          return { data: { id: 'conv-1', unread_count: 0 }, error: null }
        }
        return { data: null, error: null }
      })
      b.single = vi.fn(async () => {
        if (table === 'conversations') {
          return { data: { id: 'conv-1', unread_count: 0 }, error: null }
        }
        return { data: null, error: null }
      })
      b.then = (resolve: (v: unknown) => unknown) => {
        if (table === 'whatsapp_config') {
          if (updatePatch) {
            const matched = filterRows()
            h.state.configUpdates.push({ patch: updatePatch, eqs: { ...eqs } })
            for (const r of matched) Object.assign(r, updatePatch)
            return resolve({ data: matched, error: null })
          }
          return resolve({ data: filterRows(), error: null })
        }
        return resolve({ data: [], error: null })
      }
      return b
    }),
  })),
}))

import { GET, POST } from './route'

function signPayload(secret: string, bodyObj: unknown) {
  const rawBody = JSON.stringify(bodyObj)
  const hex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
  return { rawBody, sig: `sha256=${hex}` }
}

function makeTextPayload(phoneNumberId: string, wamid = 'wamid.1') {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550001111',
                phone_number_id: phoneNumberId,
              },
              contacts: [{ profile: { name: 'Alice' }, wa_id: '15559990000' }],
              messages: [
                {
                  from: '15559990000',
                  id: wamid,
                  timestamp: '1700000000',
                  type: 'text',
                  text: { body: 'Hello own_app!' },
                },
              ],
            },
          },
        ],
      },
    ],
  }
}

describe('WhatsApp webhook own_app mode', () => {
  beforeEach(() => {
    h.afterCallbacks = []
    h.getMediaUrl.mockReset()
    h.downloadMedia.mockReset()
    h.maybeAutoAssignConversation.mockClear()
    h.state.whatsappConfigs = []
    h.state.configUpdates = []
    h.state.messageUpserts = []
    h.state.messageUpsertResult = [{ id: 'msg-1' }]
    h.state.contactInserts = []
    process.env.META_APP_SECRET = 'env-global-secret'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key'
  })

  it('GET sets webhook_verified_at on matched row', async () => {
    h.state.whatsappConfigs = [
      {
        id: 'cfg-1',
        account_id: 'acct-1',
        verify_token: 'enc:my-verify-tok',
        webhook_verified_at: null,
      },
    ]

    const req = new Request(
      'http://localhost/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=my-verify-tok&hub.challenge=12345',
      { method: 'GET' },
    )
    const res = await GET(req)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('12345')
    expect(h.state.whatsappConfigs[0].webhook_verified_at).toBeTruthy()
  })

  it('claims phone_number_id for a single matching unclaimed own_app row and stores inbound text without access_token', async () => {
    h.state.whatsappConfigs = [
      {
        id: 'cfg-own-1',
        account_id: 'acct-own-1',
        user_id: 'user-1',
        phone_number_id: null,
        access_token: null,
        app_secret: 'enc:own-app-secret-1',
        connection_mode: 'own_app',
        mirror_inbound_media: true,
        last_inbound_at: null,
      },
    ]

    const { rawBody, sig } = signPayload('own-app-secret-1', makeTextPayload('999888777'))
    const res = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        headers: { 'X-Hub-Signature-256': sig },
        body: rawBody,
      }),
    )

    expect(res.status).toBe(200)
    expect(h.state.whatsappConfigs[0].phone_number_id).toBe('999888777')

    for (const cb of h.afterCallbacks) await cb()
    expect(h.state.whatsappConfigs[0].last_inbound_at).toBeTruthy()
    expect(h.state.messageUpserts.length).toBe(1)
    expect(h.state.messageUpserts[0].content_text).toBe('Hello own_app!')
  })

  it('rejects with 401 when two unclaimed own_app rows share the same app_secret', async () => {
    h.state.whatsappConfigs = [
      {
        id: 'cfg-a',
        account_id: 'acct-a',
        phone_number_id: null,
        access_token: null,
        app_secret: 'enc:shared-secret',
        connection_mode: 'own_app',
      },
      {
        id: 'cfg-b',
        account_id: 'acct-b',
        phone_number_id: null,
        access_token: null,
        app_secret: 'enc:shared-secret',
        connection_mode: 'own_app',
      },
    ]

    const { rawBody, sig } = signPayload('shared-secret', makeTextPayload('555444333'))
    const res = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        headers: { 'X-Hub-Signature-256': sig },
        body: rawBody,
      }),
    )

    expect(res.status).toBe(401)
    expect(h.state.whatsappConfigs[0].phone_number_id).toBeNull()
    expect(h.state.whatsappConfigs[1].phone_number_id).toBeNull()
  })

  it('returns 401 and records last_signature_failure_at when signature fails for a known row', async () => {
    h.state.whatsappConfigs = [
      {
        id: 'cfg-known',
        account_id: 'acct-known',
        phone_number_id: '111222333',
        access_token: null,
        app_secret: 'enc:real-secret',
        connection_mode: 'own_app',
        last_signature_failure_at: null,
      },
    ]

    const { rawBody, sig } = signPayload('wrong-secret', makeTextPayload('111222333'))
    const res = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        headers: { 'X-Hub-Signature-256': sig },
        body: rawBody,
      }),
    )

    expect(res.status).toBe(401)
    expect(h.state.whatsappConfigs[0].last_signature_failure_at).toBeTruthy()
  })

  it('continues verifying existing env-secret manual_api rows unchanged', async () => {
    h.state.whatsappConfigs = [
      {
        id: 'cfg-manual',
        account_id: 'acct-manual',
        user_id: 'user-1',
        phone_number_id: '777666555',
        access_token: 'enc:manual-token',
        app_secret: null,
        connection_mode: 'manual_api',
        mirror_inbound_media: true,
        last_inbound_at: null,
      },
    ]

    const { rawBody, sig } = signPayload('env-global-secret', makeTextPayload('777666555', 'wamid.env.1'))
    const res = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        headers: { 'X-Hub-Signature-256': sig },
        body: rawBody,
      }),
    )

    expect(res.status).toBe(200)
    for (const cb of h.afterCallbacks) await cb()
    expect(h.state.messageUpserts.length).toBe(1)
  })

  it('skips Meta media download when access_token is null and stores unavailable placeholder', async () => {
    h.state.whatsappConfigs = [
      {
        id: 'cfg-media',
        account_id: 'acct-media',
        user_id: 'user-1',
        phone_number_id: '222333444',
        access_token: null,
        app_secret: 'enc:media-secret',
        connection_mode: 'own_app',
        mirror_inbound_media: true,
        last_inbound_at: null,
      },
    ]

    const mediaPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '15550001111', phone_number_id: '222333444' },
                contacts: [{ profile: { name: 'Bob' }, wa_id: '15559990001' }],
                messages: [
                  {
                    from: '15559990001',
                    id: 'wamid.img.1',
                    timestamp: '1700000001',
                    type: 'image',
                    image: { id: 'meta-media-id-99', mime_type: 'image/jpeg', caption: 'Pic' },
                  },
                ],
              },
            },
          ],
        },
      ],
    }

    const { rawBody, sig } = signPayload('media-secret', mediaPayload)
    const res = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        headers: { 'X-Hub-Signature-256': sig },
        body: rawBody,
      }),
    )

    expect(res.status).toBe(200)
    for (const cb of h.afterCallbacks) await cb()
    expect(h.getMediaUrl).not.toHaveBeenCalled()
    expect(h.downloadMedia).not.toHaveBeenCalled()
    expect(h.state.messageUpserts.length).toBe(1)
    expect(h.state.messageUpserts[0].media_url).toBeNull()
  })

  it('calls maybeAutoAssignConversation on new receive-only inbound, but skips on duplicate replay and echo/history events', async () => {
    h.state.whatsappConfigs = [
      {
        id: 'cfg-aa',
        account_id: 'acct-aa',
        user_id: 'user-1',
        phone_number_id: '123123123',
        access_token: null,
        app_secret: 'enc:aa-secret',
        connection_mode: 'own_app',
        mirror_inbound_media: true,
        last_inbound_at: null,
      },
    ]

    // 1. Fresh inbound message -> calls maybeAutoAssignConversation
    const { rawBody, sig } = signPayload('aa-secret', makeTextPayload('123123123', 'wamid.aa.1'))
    const res1 = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        headers: { 'X-Hub-Signature-256': sig },
        body: rawBody,
      }),
    )
    expect(res1.status).toBe(200)
    for (const cb of h.afterCallbacks) await cb()
    expect(h.maybeAutoAssignConversation).toHaveBeenCalledTimes(1)

    // 2. Duplicate replay (message upsert returns []) -> does NOT call maybeAutoAssignConversation
    h.afterCallbacks = []
    h.maybeAutoAssignConversation.mockClear()
    h.state.messageUpsertResult = []
    const res2 = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        headers: { 'X-Hub-Signature-256': sig },
        body: rawBody,
      }),
    )
    expect(res2.status).toBe(200)
    for (const cb of h.afterCallbacks) await cb()
    expect(h.maybeAutoAssignConversation).not.toHaveBeenCalled()

    // 3. History / smb_message_echoes events -> does NOT call maybeAutoAssignConversation
    h.afterCallbacks = []
    h.state.messageUpsertResult = [{ id: 'msg-2' }]
    const echoHistoryPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            { field: 'history', value: { metadata: { phone_number_id: '123123123' }, history: [] } },
            { field: 'smb_message_echoes', value: { metadata: { phone_number_id: '123123123' }, message_echoes: [] } },
          ],
        },
      ],
    }
    const signedEcho = signPayload('aa-secret', echoHistoryPayload)
    const res3 = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        headers: { 'X-Hub-Signature-256': signedEcho.sig },
        body: signedEcho.rawBody,
      }),
    )
    expect(res3.status).toBe(200)
    for (const cb of h.afterCallbacks) await cb()
    expect(h.maybeAutoAssignConversation).not.toHaveBeenCalled()
  })
})
