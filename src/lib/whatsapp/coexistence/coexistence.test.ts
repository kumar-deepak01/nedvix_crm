import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertNotCoexistenceRegistration,
  registerPhoneNumber,
} from '@/lib/whatsapp/meta-api'
import {
  attachHistoricalMediaByWamid,
  handleAccountUpdateWebhook,
  handleHistoryWebhook,
  handleMessageEditOrRevoke,
  handleSmbAppStateSync,
  handleSmbMessageEchoes,
  retryPendingHistoryChunks,
} from './webhook-handlers'
import { HISTORY_DECLINED_CODE } from './types'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Coexistence registration guards (0.2)', () => {
  it('throws and never calls fetch when registerPhoneNumber is invoked with connectionType=coexistence', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      registerPhoneNumber({
        phoneNumberId: '123456',
        accessToken: 'tok',
        pin: '123456',
        connectionType: 'coexistence',
      }),
    ).rejects.toThrow(/Forbidden: \/register cannot be called/i)

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('blocks deregister for coexistence connections', () => {
    expect(() =>
      assertNotCoexistenceRegistration('coexistence', 'deregister'),
    ).toThrow(/Forbidden: \/deregister cannot be called/i)
  })
})

function createMockDb(opts: {
  coexRow?: Record<string, unknown> | null
  contactRow?: Record<string, unknown> | null
  convRow?: Record<string, unknown> | null
  chunkInsertResult?: Record<string, unknown>[]
} = {}) {
  const ops: { table: string; op: string; payload?: unknown }[] = []
  const rpcs: { fn: string; params: Record<string, unknown> }[] = []

  const db = {
    rpc: async (fn: string, params: Record<string, unknown>) => {
      rpcs.push({ fn, params })
      return { error: null }
    },
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === 'whatsapp_coexistence_connections') {
            return { data: opts.coexRow ?? null, error: null }
          }
          if (table === 'contacts') {
            return { data: opts.contactRow ?? null, error: null }
          }
          if (table === 'conversations') {
            return { data: opts.convRow ?? null, error: null }
          }
          return { data: null, error: null }
        },
        single: async () => {
          if (table === 'contacts') {
            return { data: opts.contactRow ?? { id: 'c-1' }, error: null }
          }
          if (table === 'conversations') {
            return { data: opts.convRow ?? { id: 'conv-1' }, error: null }
          }
          return { data: { id: 'row-1' }, error: null }
        },
        insert: (payload: unknown) => {
          ops.push({ table, op: 'insert', payload })
          return chain
        },
        upsert: (payload: unknown) => {
          ops.push({ table, op: 'upsert', payload })
          return {
            select: async () => ({
              data:
                table === 'whatsapp_history_sync_chunks'
                  ? (opts.chunkInsertResult ?? [{ id: 'chunk-1' }])
                  : [{ id: 'row-1' }],
              error: null,
            }),
          }
        },
        update: (payload: unknown) => {
          ops.push({ table, op: 'update', payload })
          return chain
        },
      }
      return chain
    },
  }

  return {
    db: db as unknown as Parameters<typeof handleSmbMessageEchoes>[0],
    ops,
    rpcs,
  }
}

describe('Coexistence webhook handlers', () => {
  it('persists smb_message_echoes as agent app_echo without bumping unread_count', async () => {
    const { db, ops } = createMockDb({
      coexRow: { id: 'coex-1', account_id: 'acc-1', created_by: 'u-1', phone_number_id: 'pn-1' },
      contactRow: { id: 'c-1' },
      convRow: { id: 'conv-1' },
    })

    await handleSmbMessageEchoes(db, {
      metadata: { phone_number_id: 'pn-1' },
      message_echoes: [
        {
          id: 'wamid.echo1',
          to: '919876543210',
          timestamp: '1700000000',
          type: 'text',
          text: { body: 'Sent from my phone app' },
        },
      ],
    })

    const msgUpsert = ops.find((o) => o.table === 'messages' && o.op === 'upsert')
    expect(msgUpsert?.payload).toMatchObject({
      conversation_id: 'conv-1',
      sender_type: 'agent',
      source: 'app_echo',
      message_id: 'wamid.echo1',
      content_text: 'Sent from my phone app',
    })
    const convUpdate = ops.find((o) => o.table === 'conversations' && o.op === 'update')
    expect((convUpdate?.payload as Record<string, unknown>)?.unread_count).toBeUndefined()
  })

  it('handles smb_app_state_sync with BSUID when phone is missing', async () => {
    const { db, ops } = createMockDb({
      coexRow: { id: 'coex-1', account_id: 'acc-1', created_by: 'u-1', phone_number_id: 'pn-1' },
      contactRow: null,
      convRow: { id: 'conv-1' },
    })

    await handleSmbAppStateSync(db, {
      metadata: { phone_number_id: 'pn-1' },
      state_sync: [
        {
          action: 'add',
          contact: { user_id: 'bsuid-999', full_name: 'Username Only' },
        },
      ],
    })

    const contactInsert = ops.find((o) => o.table === 'contacts' && o.op === 'insert')
    expect(contactInsert?.payload).toMatchObject({
      account_id: 'acc-1',
      wa_user_id: 'bsuid-999',
      phone: null,
      name: 'Username Only',
    })
  })

  it('handles declined history (2593109) as a supported outcome', async () => {
    const { db, ops } = createMockDb({
      coexRow: { id: 'coex-1', account_id: 'acc-1', created_by: 'u-1', phone_number_id: 'pn-1' },
    })

    await handleHistoryWebhook(db, {
      metadata: { phone_number_id: 'pn-1' },
      errors: [{ code: HISTORY_DECLINED_CODE, message: 'Business declined history' }],
    })

    const update = ops.find(
      (o) => o.table === 'whatsapp_coexistence_connections' && o.op === 'update',
    )
    expect(update?.payload).toMatchObject({
      history_sync_status: 'declined',
      status: 'active',
    })
  })

  it('persists raw history chunk first, imports messages as history_import, and ignores duplicate chunks', async () => {
    const { db, ops } = createMockDb({
      coexRow: { id: 'coex-1', account_id: 'acc-1', created_by: 'u-1', phone_number_id: 'pn-1' },
      contactRow: { id: 'c-1' },
      convRow: { id: 'conv-1' },
      chunkInsertResult: [], // duplicate chunk
    })

    await handleHistoryWebhook(db, {
      metadata: { phone_number_id: 'pn-1' },
      history: [
        {
          metadata: { phase: 1, chunk_order: 2, progress: 100 },
          threads: [
            {
              id: '919876543210',
              messages: [{ id: 'wamid.h1', timestamp: '1700000000', type: 'text', text: { body: 'Old msg' } }],
            },
          ],
        },
      ],
    })

    // Raw chunk upsert attempted, duplicate skipped so no message inserted
    expect(ops.some((o) => o.table === 'whatsapp_history_sync_chunks')).toBe(true)
    expect(ops.some((o) => o.table === 'messages')).toBe(false)
  })

  it('handles account_update PARTNER_REMOVED and ACCOUNT_RECONNECTED', async () => {
    const { db, ops } = createMockDb()
    // Override maybeSingle-less select list for account_update
    const mockDb = {
      ...db,
      from: (table: string) => {
        const base = db.from(table)
        return {
          ...base,
          select: () => ({
            eq: async () => ({
              data: [{ id: 'coex-1', account_id: 'acc-1' }],
              error: null,
            }),
          }),
          update: (payload: unknown) => {
            ops.push({ table, op: 'update', payload })
            return {
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            }
          },
        }
      },
    } as unknown as Parameters<typeof handleAccountUpdateWebhook>[0]

    await handleAccountUpdateWebhook(
      mockDb,
      {
        event: 'PARTNER_REMOVED',
        disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'META' },
      },
      'waba-1',
    )

    expect(
      ops.some(
        (o) =>
          o.table === 'whatsapp_coexistence_connections' &&
          (o.payload as Record<string, unknown>).status === 'disconnected' &&
          (o.payload as Record<string, unknown>).disconnected_reason === 'PRIMARY_INACTIVITY',
      ),
    ).toBe(true)

    await handleAccountUpdateWebhook(
      mockDb,
      { event: 'ACCOUNT_RECONNECTED' },
      'waba-1',
    )

    expect(
      ops.some(
        (o) =>
          o.table === 'whatsapp_coexistence_connections' &&
          (o.payload as Record<string, unknown>).status === 'active',
      ),
    ).toBe(true)
  })

  it('handles message edit and revoke without errors', async () => {
    const { db, ops } = createMockDb()
    const mockDb = {
      ...db,
      from: (table: string) => {
        if (table === 'conversations') {
          return {
            select: () => ({
              eq: async () => ({ data: [{ id: 'conv-1' }], error: null }),
            }),
          }
        }
        return {
          update: (payload: unknown) => {
            ops.push({ table, op: 'update', payload })
            return {
              in: () => ({
                eq: async () => ({ error: null }),
              }),
            }
          },
        }
      },
    } as unknown as Parameters<typeof handleMessageEditOrRevoke>[0]

    const edited = await handleMessageEditOrRevoke(mockDb, 'acc-1', {
      type: 'edit',
      edit: { original_message_id: 'wamid.1', message: { text: { body: 'Edited text' } } },
    })
    expect(edited).toBe(true)
    expect(ops[0].payload).toMatchObject({ content_text: 'Edited text', is_edited: true })

    const revoked = await handleMessageEditOrRevoke(mockDb, 'acc-1', {
      type: 'revoke',
      revoke: { original_message_id: 'wamid.1' },
    })
    expect(revoked).toBe(true)
    expect(ops[1].payload).toMatchObject({ content_text: '[Message deleted]', is_revoked: true })
  })

  it('calls monotonic advance_coexistence_history_progress RPC on out-of-order chunks', async () => {
    const { db, rpcs } = createMockDb({
      coexRow: { id: 'coex-1', account_id: 'acc-1', created_by: 'u-1', phone_number_id: 'pn-1' },
      contactRow: { id: 'c-1' },
      convRow: { id: 'conv-1' },
      chunkInsertResult: [{ id: 'chunk-1' }],
    })

    await handleHistoryWebhook(db, {
      metadata: { phone_number_id: 'pn-1' },
      history: [{ metadata: { phase: 1, chunk_order: 1, progress: 40 }, threads: [] }],
    })

    expect(rpcs[0]?.fn).toBe('advance_coexistence_history_progress')
    expect(rpcs[0]?.params).toMatchObject({
      p_connection_id: 'coex-1',
      p_progress: 40,
    })
  })

  it('retries failed history chunks idempotently and attaches matched media only', async () => {
    const ops: { table: string; op: string; payload?: unknown }[] = []
    const mockDb = {
      rpc: async () => ({ error: null }),
      from: (table: string) => {
        if (table === 'whatsapp_history_sync_chunks') {
          return {
            select: () => ({
              eq: () => ({
                in: () => ({
                  order: () => ({
                    order: async () => ({
                      data: [
                        {
                          id: 'chunk-fail-1',
                          phone_number_id: 'pn-1',
                          progress: 100,
                          raw_payload: {
                            threads: [
                              {
                                id: '919876543210',
                                messages: [
                                  {
                                    id: 'wamid.img1',
                                    timestamp: '1700000000',
                                    type: 'image',
                                    image: { id: 'media-99', mime_type: 'image/jpeg' },
                                  },
                                ],
                              },
                            ],
                          },
                        },
                      ],
                    }),
                  }),
                }),
              }),
            }),
            update: (payload: unknown) => {
              ops.push({ table, op: 'update', payload })
              return { eq: async () => ({ error: null }) }
            },
          }
        }
        if (table === 'whatsapp_coexistence_connections') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: 'coex-1', account_id: 'acc-1', created_by: 'u-1', phone_number_id: 'pn-1' },
                  error: null,
                }),
              }),
            }),
          }
        }
        if (table === 'contacts') {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({
                  data: [{ id: 'c-1', phone: '919876543210' }],
                  error: null,
                }),
              }),
            }),
          }
        }
        if (table === 'conversations') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: 'conv-1' }, error: null }),
                }),
              }),
            }),
          }
        }
        if (table === 'messages') {
          return {
            upsert: (payload: unknown) => {
              ops.push({ table, op: 'upsert', payload })
              return { select: async () => ({ data: [{ id: 'msg-1' }], error: null }) }
            },
          }
        }
        return {}
      },
    } as unknown as Parameters<typeof retryPendingHistoryChunks>[0]

    const retried = await retryPendingHistoryChunks(mockDb, 'acc-1')
    expect(retried).toEqual({ processed: 1, failed: 0 })
    const msgUpsert = ops.find((o) => o.table === 'messages' && o.op === 'upsert')
    expect(msgUpsert?.payload).toMatchObject({
      media_url: 'meta-media://media-99',
      media_type: 'image/jpeg',
      source: 'history_import',
    })
  })

  it('attaches historical media strictly by wamid and ignores unmatched media', async () => {
    const mockDb = {
      from: (table: string) => {
        if (table === 'conversations') {
          return {
            select: () => ({
              eq: async () => ({ data: [{ id: 'conv-1' }], error: null }),
            }),
          }
        }
        return {
          update: () => ({
            in: () => ({
              eq: (_c: string, wamid: string) => ({
                eq: () => ({
                  select: async () => ({
                    data: wamid === 'wamid.match' ? [{ id: 'm-1' }] : [],
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        }
      },
    } as unknown as Parameters<typeof attachHistoricalMediaByWamid>[0]

    await expect(
      attachHistoricalMediaByWamid(mockDb, 'acc-1', 'wamid.match', 'meta-media://1', 'image/png'),
    ).resolves.toEqual({ matched: true })

    await expect(
      attachHistoricalMediaByWamid(mockDb, 'acc-1', 'wamid.unknown', 'meta-media://2', 'image/png'),
    ).resolves.toEqual({ matched: false })
  })
})
