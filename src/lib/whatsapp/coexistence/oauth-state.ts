import crypto from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { CoexistenceError } from './types'

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000

export function hashOAuthState(state: string): string {
  return crypto.createHash('sha256').update(state).digest('hex')
}

/**
 * Issue a cryptographically secure, single-use OAuth state nonce
 * bound to `(accountId, userId)` with a 10-minute expiry.
 */
export async function issueOAuthState(
  adminDb: SupabaseClient,
  args: { accountId: string; userId: string },
): Promise<{ state: string; expiresAt: string }> {
  const state = crypto.randomBytes(32).toString('base64url')
  const stateHash = hashOAuthState(state)
  const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString()

  const { error } = await adminDb
    .from('whatsapp_coexistence_oauth_states')
    .insert({
      state_hash: stateHash,
      account_id: args.accountId,
      user_id: args.userId,
      expires_at: expiresAt,
    })

  if (error) {
    throw new CoexistenceError(
      'oauth_state_issue_failed',
      'Failed to issue OAuth state token.',
      500,
    )
  }

  return { state, expiresAt }
}

/**
 * Atomically verify and consume a single-use OAuth state nonce.
 * Rejects missing, expired, replayed, mismatched-user, or
 * cross-account state values.
 */
export async function consumeOAuthState(
  adminDb: SupabaseClient,
  args: { state: string; accountId: string; userId: string },
): Promise<void> {
  const trimmed = args.state.trim()
  if (!trimmed) {
    throw new CoexistenceError(
      'invalid_oauth_state',
      'Missing OAuth state token.',
      400,
    )
  }

  const stateHash = hashOAuthState(trimmed)
  const nowIso = new Date().toISOString()

  const { data, error } = await adminDb
    .from('whatsapp_coexistence_oauth_states')
    .update({ consumed_at: nowIso })
    .eq('state_hash', stateHash)
    .eq('account_id', args.accountId)
    .eq('user_id', args.userId)
    .is('consumed_at', null)
    .gt('expires_at', nowIso)
    .select('id')
    .maybeSingle()

  if (error || !data) {
    throw new CoexistenceError(
      'invalid_oauth_state',
      'Invalid, expired, or already used OAuth state token.',
      400,
    )
  }
}
