import type { SupabaseClient } from '@supabase/supabase-js'
import { CoexistenceError } from './types'

/**
 * Atomically switch the workspace's active `whatsapp_config` to a
 * saved Coexistence connection via `switch_whatsapp_to_coexistence`
 * Postgres RPC (uses FOR UPDATE row locks and preserves encrypted
 * Manual API credentials in `whatsapp_connection_backups`).
 */
export async function switchToCoexistenceConnection(
  adminDb: SupabaseClient,
  args: { accountId: string; userId: string; coexistenceConnectionId: string },
): Promise<void> {
  const { error } = await adminDb.rpc('switch_whatsapp_to_coexistence', {
    p_account_id: args.accountId,
    p_user_id: args.userId,
    p_coex_id: args.coexistenceConnectionId,
  })

  if (error) {
    if (error.code === 'P0002') {
      throw new CoexistenceError('not_found', 'Coexistence connection not found.', 404)
    }
    if (error.code === '42501') {
      throw new CoexistenceError('forbidden', error.message, 403)
    }
    throw new CoexistenceError('switch_failed', error.message || 'Failed to switch connection.', 500)
  }
}

/**
 * Atomically roll back `whatsapp_config` to the previously backed-up
 * Manual API connection via `rollback_whatsapp_to_manual` Postgres RPC.
 * Does NOT alter/delete `whatsapp_coexistence_connections` or touch Meta.
 */
export async function rollbackToManualConnection(
  adminDb: SupabaseClient,
  args: { accountId: string; userId: string },
): Promise<void> {
  const { error } = await adminDb.rpc('rollback_whatsapp_to_manual', {
    p_account_id: args.accountId,
    p_user_id: args.userId,
  })

  if (error) {
    if (error.code === 'P0002') {
      throw new CoexistenceError(
        'no_backup',
        'No previous Manual API configuration is available to roll back to.',
        404,
      )
    }
    if (error.code === '42501') {
      throw new CoexistenceError('forbidden', error.message, 403)
    }
    throw new CoexistenceError(
      'rollback_failed',
      error.message || 'Failed to restore Manual API connection.',
      500,
    )
  }
}
