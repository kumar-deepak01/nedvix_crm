import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import { triggerSmbAppDataSync } from './meta-client'
import { COEXISTENCE_PUBLIC_COLUMNS } from './complete'
import { retryPendingHistoryChunks } from './webhook-handlers'
import { CoexistenceError, type CoexistenceConnectionPublic } from './types'

export interface TriggerSyncResult {
  connection: CoexistenceConnectionPublic
  contactsRequestedNow: boolean
  historyRequestedNow: boolean
  expired: boolean
}

/**
 * Trigger one-shot Coexistence contacts (`smb_app_state_sync`) and
 * chat history (`history`) syncs within the 24-hour onboarding window.
 *
 * Rules:
 * - Each sync type can be called ONLY ONCE per onboarding.
 * - Never automatically retries a failed one-shot sync; marks
 *   `manual_recovery` so the operator knows to offboard & re-onboard.
 * - Rejects cleanly if the 24h window has expired.
 */
export async function triggerCoexistenceSync(
  adminDb: SupabaseClient,
  args: { accountId: string; connectionId?: string },
): Promise<TriggerSyncResult> {
  let query = adminDb
    .from('whatsapp_coexistence_connections')
    .select('*')
    .eq('account_id', args.accountId)

  if (args.connectionId) {
    query = query.eq('id', args.connectionId)
  } else {
    query = query.order('created_at', { ascending: false }).limit(1)
  }

  const { data: conn, error } = await query.maybeSingle()
  if (error || !conn) {
    throw new CoexistenceError(
      'not_found',
      'No Coexistence connection found for this workspace.',
      404,
    )
  }

  const now = new Date()
  if (conn.sync_deadline_at && new Date(conn.sync_deadline_at) < now) {
    await adminDb
      .from('whatsapp_coexistence_connections')
      .update({
        contacts_sync_status:
          conn.contacts_sync_status === 'pending'
            ? 'manual_recovery'
            : conn.contacts_sync_status,
        history_sync_status:
          conn.history_sync_status === 'pending'
            ? 'manual_recovery'
            : conn.history_sync_status,
        last_error:
          '24-hour Coexistence sync window expired. Disconnect in the WhatsApp Business app and re-onboard to run initial sync.',
        updated_at: now.toISOString(),
      })
      .eq('id', conn.id)

    const { data: refreshed } = await adminDb
      .from('whatsapp_coexistence_connections')
      .select(COEXISTENCE_PUBLIC_COLUMNS)
      .eq('id', conn.id)
      .single()

    return {
      connection: refreshed as CoexistenceConnectionPublic,
      contactsRequestedNow: false,
      historyRequestedNow: false,
      expired: true,
    }
  }

  const accessToken = decrypt(conn.access_token)
  let contactsRequestedNow = false
  let historyRequestedNow = false

  // 1. Contacts sync (one-shot)
  if (!conn.contacts_sync_requested_at && conn.contacts_sync_status === 'pending') {
    const claimedAt = new Date().toISOString()
    // Optimistic lock: claim before calling Meta so concurrent requests cannot double-fire
    const { data: claimed } = await adminDb
      .from('whatsapp_coexistence_connections')
      .update({
        contacts_sync_requested_at: claimedAt,
        contacts_sync_status: 'requested',
        updated_at: claimedAt,
      })
      .eq('id', conn.id)
      .is('contacts_sync_requested_at', null)
      .select('id')
      .maybeSingle()

    if (claimed) {
      try {
        const res = await triggerSmbAppDataSync({
          phoneNumberId: conn.phone_number_id,
          accessToken,
          syncType: 'smb_app_state_sync',
        })
        contactsRequestedNow = true
        await adminDb
          .from('whatsapp_coexistence_connections')
          .update({
            contacts_sync_request_id: res.request_id || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', conn.id)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Contacts sync failed'
        await adminDb
          .from('whatsapp_coexistence_connections')
          .update({
            contacts_sync_status: 'manual_recovery',
            last_error: `Contacts sync failed (requires manual recovery — offboard & re-onboard): ${msg}`,
            updated_at: new Date().toISOString(),
          })
          .eq('id', conn.id)
      }
    }
  }

  // 2. History sync (one-shot)
  if (!conn.history_sync_requested_at && conn.history_sync_status === 'pending') {
    const claimedAt = new Date().toISOString()
    const { data: claimed } = await adminDb
      .from('whatsapp_coexistence_connections')
      .update({
        history_sync_requested_at: claimedAt,
        history_sync_status: 'requested',
        updated_at: claimedAt,
      })
      .eq('id', conn.id)
      .is('history_sync_requested_at', null)
      .select('id')
      .maybeSingle()

    if (claimed) {
      try {
        const res = await triggerSmbAppDataSync({
          phoneNumberId: conn.phone_number_id,
          accessToken,
          syncType: 'history',
        })
        historyRequestedNow = true
        await adminDb
          .from('whatsapp_coexistence_connections')
          .update({
            history_sync_request_id: res.request_id || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', conn.id)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'History sync failed'
        await adminDb
          .from('whatsapp_coexistence_connections')
          .update({
            history_sync_status: 'manual_recovery',
            last_error: `History sync failed (requires manual recovery — offboard & re-onboard): ${msg}`,
            updated_at: new Date().toISOString(),
          })
          .eq('id', conn.id)
      }
    }
  }

  // Recover any pending/failed local raw history chunks idempotently
  // without re-invoking Meta's one-shot smb_app_data API.
  await retryPendingHistoryChunks(adminDb, args.accountId)

  const { data: finalConn } = await adminDb
    .from('whatsapp_coexistence_connections')
    .select(COEXISTENCE_PUBLIC_COLUMNS)
    .eq('id', conn.id)
    .single()

  return {
    connection: finalConn as CoexistenceConnectionPublic,
    contactsRequestedNow,
    historyRequestedNow,
    expired: false,
  }
}
