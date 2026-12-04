import { describe, expect, it } from 'vitest'
import { consumeOAuthState, hashOAuthState, issueOAuthState } from './oauth-state'

interface StoredStateRow {
  id: string
  state_hash: string
  account_id: string
  user_id: string
  expires_at: string
  consumed_at: string | null
}

function createStateDb() {
  const rows: StoredStateRow[] = []

  const db = {
    from: () => ({
      insert: async (payload: Omit<StoredStateRow, 'id' | 'consumed_at'>) => {
        rows.push({
          id: `st-${rows.length + 1}`,
          consumed_at: null,
          ...payload,
        })
        return { error: null }
      },
      update: (payload: { consumed_at: string }) => {
        const filters: Record<string, unknown> = {}
        const chain = {
          eq: (col: string, val: unknown) => {
            filters[col] = val
            return chain
          },
          is: (col: string, val: unknown) => {
            filters[`is:${col}`] = val
            return chain
          },
          gt: (col: string, val: unknown) => {
            filters[`gt:${col}`] = val
            return chain
          },
          select: () => chain,
          maybeSingle: async () => {
            const match = rows.find(
              (r) =>
                r.state_hash === filters.state_hash &&
                r.account_id === filters.account_id &&
                r.user_id === filters.user_id &&
                r.consumed_at === null &&
                r.expires_at > String(filters['gt:expires_at']),
            )
            if (!match) return { data: null, error: null }
            match.consumed_at = payload.consumed_at
            return { data: { id: match.id }, error: null }
          },
        }
        return chain
      },
    }),
  }

  return {
    db: db as unknown as Parameters<typeof issueOAuthState>[0],
    rows,
  }
}

describe('OAuth CSRF state protection', () => {
  it('issues a hashed state nonce bound to account + user and rejects replay', async () => {
    const { db, rows } = createStateDb()
    const { state } = await issueOAuthState(db, {
      accountId: 'acc-1',
      userId: 'user-1',
    })

    expect(state.length).toBeGreaterThanOrEqual(32)
    expect(rows[0].state_hash).toBe(hashOAuthState(state))
    expect(rows[0].state_hash).not.toBe(state)

    // First consumption succeeds
    await expect(
      consumeOAuthState(db, { state, accountId: 'acc-1', userId: 'user-1' }),
    ).resolves.toBeUndefined()

    // Replay is rejected
    await expect(
      consumeOAuthState(db, { state, accountId: 'acc-1', userId: 'user-1' }),
    ).rejects.toMatchObject({ code: 'invalid_oauth_state', status: 400 })
  })

  it('rejects cross-account and mismatched-user state', async () => {
    const { db } = createStateDb()
    const { state } = await issueOAuthState(db, {
      accountId: 'acc-1',
      userId: 'user-1',
    })

    await expect(
      consumeOAuthState(db, { state, accountId: 'acc-2', userId: 'user-1' }),
    ).rejects.toMatchObject({ code: 'invalid_oauth_state', status: 400 })

    await expect(
      consumeOAuthState(db, { state, accountId: 'acc-1', userId: 'user-2' }),
    ).rejects.toMatchObject({ code: 'invalid_oauth_state', status: 400 })
  })

  it('rejects expired state tokens', async () => {
    const { db, rows } = createStateDb()
    const { state } = await issueOAuthState(db, {
      accountId: 'acc-1',
      userId: 'user-1',
    })
    rows[0].expires_at = new Date(Date.now() - 60_000).toISOString()

    await expect(
      consumeOAuthState(db, { state, accountId: 'acc-1', userId: 'user-1' }),
    ).rejects.toMatchObject({ code: 'invalid_oauth_state', status: 400 })
  })
})
