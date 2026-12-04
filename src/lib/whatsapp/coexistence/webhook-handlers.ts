import type { SupabaseClient } from '@supabase/supabase-js'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import {
  HISTORY_DECLINED_CODE,
  UNSUPPORTED_COEX_MESSAGE_CODE,
} from './types'

interface CoexTarget {
  accountId: string
  userId: string
  connectionId: string | null
  phoneNumberId: string
}

async function resolveCoexTargetByPhoneId(
  db: SupabaseClient,
  phoneNumberId: string | undefined,
): Promise<CoexTarget | null> {
  if (!phoneNumberId) return null

  const { data: coex } = await db
    .from('whatsapp_coexistence_connections')
    .select('id, account_id, created_by, phone_number_id')
    .eq('phone_number_id', phoneNumberId)
    .maybeSingle()

  if (coex) {
    return {
      accountId: coex.account_id,
      userId: coex.created_by ?? coex.account_id,
      connectionId: coex.id,
      phoneNumberId: coex.phone_number_id,
    }
  }

  const { data: cfg } = await db
    .from('whatsapp_config')
    .select('account_id, user_id, phone_number_id, coexistence_connection_id')
    .eq('phone_number_id', phoneNumberId)
    .maybeSingle()

  if (!cfg) return null
  return {
    accountId: cfg.account_id,
    userId: cfg.user_id,
    connectionId: cfg.coexistence_connection_id ?? null,
    phoneNumberId: cfg.phone_number_id,
  }
}

async function findContactByPhoneOrBsuid(
  db: SupabaseClient,
  accountId: string,
  normalizedPhone: string | null,
  waUserId: string | null,
): Promise<{ id: string } | null> {
  if (normalizedPhone) {
    const byPhone = await findExistingContact(db, accountId, normalizedPhone)
    if (byPhone) return byPhone
  }
  if (waUserId) {
    const { data } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .eq('wa_user_id', waUserId)
      .maybeSingle()
    if (data) return data
  }
  return null
}

async function ensureCoexContactAndConversation(
  db: SupabaseClient,
  target: CoexTarget,
  opts: { phone?: string | null; waUserId?: string | null; name?: string | null },
): Promise<{ contactId: string; conversationId: string } | null> {
  const normalized = opts.phone ? normalizePhone(opts.phone) : null
  const waUserId = opts.waUserId?.trim() || null
  if (!normalized && !waUserId) return null

  let contact = await findContactByPhoneOrBsuid(
    db,
    target.accountId,
    normalized || null,
    waUserId,
  )

  if (!contact) {
    const insertRow: Record<string, unknown> = {
      account_id: target.accountId,
      user_id: target.userId,
      phone: normalized || null,
      wa_user_id: waUserId,
      name: opts.name?.trim() || normalized || waUserId || 'WhatsApp Contact',
    }
    const { data: created, error } = await db
      .from('contacts')
      .insert(insertRow)
      .select('id')
      .single()

    if (error) {
      if (isUniqueViolation(error)) {
        contact = await findContactByPhoneOrBsuid(
          db,
          target.accountId,
          normalized || null,
          waUserId,
        )
      } else {
        console.error('[coex webhook] contact insert failed:', error.message)
        return null
      }
    } else {
      contact = created
    }
  }

  if (!contact) return null

  const { data: existingConv } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', target.accountId)
    .eq('contact_id', contact.id)
    .maybeSingle()

  if (existingConv) {
    return { contactId: contact.id, conversationId: existingConv.id }
  }

  const { data: createdConv, error: convErr } = await db
    .from('conversations')
    .insert({
      account_id: target.accountId,
      user_id: target.userId,
      contact_id: contact.id,
      status: 'open',
      unread_count: 0,
    })
    .select('id')
    .single()

  if (convErr) {
    if (isUniqueViolation(convErr)) {
      const { data: raced } = await db
        .from('conversations')
        .select('id')
        .eq('account_id', target.accountId)
        .eq('contact_id', contact.id)
        .maybeSingle()
      if (raced) return { contactId: contact.id, conversationId: raced.id }
    }
    return null
  }

  return createdConv
    ? { contactId: contact.id, conversationId: createdConv.id }
    : null
}

function extractMessageFields(msg: Record<string, unknown>): {
  contentType: string
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
} {
  const type = typeof msg.type === 'string' ? msg.type : 'text'
  if (type === 'text') {
    const body = (msg.text as { body?: string } | undefined)?.body
    return {
      contentType: 'text',
      contentText: body ?? null,
      mediaUrl: null,
      mediaType: null,
    }
  }
  if (
    type === 'image' ||
    type === 'video' ||
    type === 'document' ||
    type === 'audio' ||
    type === 'sticker'
  ) {
    const mediaObj = msg[type] as
      | { id?: string; mime_type?: string; caption?: string; link?: string }
      | undefined
    const mediaUrl =
      typeof mediaObj?.link === 'string' && mediaObj.link
        ? mediaObj.link
        : typeof mediaObj?.id === 'string' && mediaObj.id
          ? `meta-media://${mediaObj.id}`
          : null
    return {
      contentType: type,
      contentText: mediaObj?.caption ?? `[${type}]`,
      mediaUrl,
      mediaType:
        typeof mediaObj?.mime_type === 'string' ? mediaObj.mime_type : type,
    }
  }
  if (type === 'unsupported') {
    const errors = msg.errors as { code?: number; title?: string }[] | undefined
    const code = errors?.[0]?.code
    if (code === UNSUPPORTED_COEX_MESSAGE_CODE) {
      return {
        contentType: 'text',
        contentText:
          '[Message unavailable in Cloud API — check the WhatsApp Business app]',
        mediaUrl: null,
        mediaType: null,
      }
    }
  }
  return {
    contentType: 'text',
    contentText: `[${type}]`,
    mediaUrl: null,
    mediaType: null,
  }
}

function unixToIso(ts: unknown): string {
  const sec = typeof ts === 'string' || typeof ts === 'number' ? Number(ts) : NaN
  return Number.isFinite(sec) && sec > 0
    ? new Date(sec * 1000).toISOString()
    : new Date().toISOString()
}

/**
 * Handle `smb_message_echoes`: messages sent from the WhatsApp Business
 * app or a companion device. Persisted as outbound (`sender_type='agent'`,
 * `source='app_echo'`). Fires NO automations, Flows, AI, or unread bumps.
 */
export async function handleSmbMessageEchoes(
  db: SupabaseClient,
  value: Record<string, unknown>,
): Promise<void> {
  const metadata = value.metadata as { phone_number_id?: string } | undefined
  const target = await resolveCoexTargetByPhoneId(db, metadata?.phone_number_id)
  if (!target) return

  const echoes = (value.message_echoes ?? value.messages) as
    | Record<string, unknown>[]
    | undefined
  if (!Array.isArray(echoes) || echoes.length === 0) return

  const now = new Date().toISOString()
  if (target.connectionId) {
    await db
      .from('whatsapp_coexistence_connections')
      .update({ last_webhook_at: now, status: 'active', updated_at: now })
      .eq('id', target.connectionId)
  }

  for (const echo of echoes) {
    const wamid = typeof echo.id === 'string' ? echo.id : null
    if (!wamid) continue

    const toPhone = typeof echo.to === 'string' ? echo.to : null
    const toUserId = typeof echo.to_user_id === 'string' ? echo.to_user_id : null
    const resolved = await ensureCoexContactAndConversation(db, target, {
      phone: toPhone,
      waUserId: toUserId,
    })
    if (!resolved) continue

    const { contentType, contentText, mediaUrl, mediaType } =
      extractMessageFields(echo)
    const createdAt = unixToIso(echo.timestamp)

    await db
      .from('messages')
      .upsert(
        {
          conversation_id: resolved.conversationId,
          sender_type: 'agent',
          sender_id: null,
          content_type: contentType,
          content_text: contentText,
          media_url: mediaUrl,
          media_type: mediaType,
          message_id: wamid,
          status: 'sent',
          source: 'app_echo',
          created_at: createdAt,
        },
        { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
      )

    await db
      .from('conversations')
      .update({
        last_message_text: contentText || `[${contentType}]`,
        last_message_at: createdAt,
        updated_at: now,
      })
      .eq('id', resolved.conversationId)
  }
}

/**
 * Handle `smb_app_state_sync`: contact add/remove updates from the
 * WhatsApp Business app. Preserves existing relationships and dedupes.
 */
export async function handleSmbAppStateSync(
  db: SupabaseClient,
  value: Record<string, unknown>,
): Promise<void> {
  const metadata = value.metadata as { phone_number_id?: string } | undefined
  const target = await resolveCoexTargetByPhoneId(db, metadata?.phone_number_id)
  if (!target) return

  const items = (value.state_sync ?? value.contacts) as
    | Record<string, unknown>[]
    | undefined
  const now = new Date().toISOString()

  if (Array.isArray(items)) {
    for (const item of items) {
      const action = typeof item.action === 'string' ? item.action : 'add'
      const contactObj = (item.contact ?? item) as Record<string, unknown>
      const rawPhone =
        typeof contactObj.phone_number === 'string'
          ? contactObj.phone_number
          : typeof contactObj.wa_id === 'string'
            ? contactObj.wa_id
            : null
      const waUserId =
        typeof contactObj.user_id === 'string' ? contactObj.user_id : null
      const fullName =
        typeof contactObj.full_name === 'string'
          ? contactObj.full_name
          : typeof contactObj.first_name === 'string'
            ? contactObj.first_name
            : null

      if (action === 'remove') continue

      await ensureCoexContactAndConversation(db, target, {
        phone: rawPhone,
        waUserId,
        name: fullName,
      })
    }
  }

  if (target.connectionId) {
    await db
      .from('whatsapp_coexistence_connections')
      .update({
        contacts_sync_status: 'completed',
        last_webhook_at: now,
        updated_at: now,
      })
      .eq('id', target.connectionId)
  }
}

/**
 * Attach media metadata strictly to a matching historical message by
 * `(account conversations, message_id = wamid, source = 'history_import')`.
 * Never attaches media to an unrelated message.
 */
export async function attachHistoricalMediaByWamid(
  db: SupabaseClient,
  accountId: string,
  wamid: string,
  mediaUrl: string,
  mediaType: string | null,
): Promise<{ matched: boolean }> {
  if (!wamid || !mediaUrl) return { matched: false }

  const { data: convs } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', accountId)

  const convIds = (convs ?? []).map((c) => c.id)
  if (convIds.length === 0) return { matched: false }

  const { data: updated, error } = await db
    .from('messages')
    .update({
      media_url: mediaUrl,
      ...(mediaType ? { media_type: mediaType } : {}),
    })
    .in('conversation_id', convIds)
    .eq('message_id', wamid)
    .eq('source', 'history_import')
    .select('id')

  if (error || !updated || updated.length === 0) {
    return { matched: false }
  }
  return { matched: true }
}

export async function processHistoryChunkPayload(
  db: SupabaseClient,
  target: CoexTarget,
  chunkId: string,
  chunk: Record<string, unknown>,
  progress: number,
): Promise<boolean> {
  try {
    const threads = (chunk.threads ?? []) as Record<string, unknown>[]
    for (const thread of threads) {
      const threadId = typeof thread.id === 'string' ? thread.id : null
      const msgs = (thread.messages ?? []) as Record<string, unknown>[]
      if (!threadId || msgs.length === 0) continue

      const resolved = await ensureCoexContactAndConversation(db, target, {
        phone: threadId,
      })
      if (!resolved) continue

      for (const m of msgs) {
        const wamid = typeof m.id === 'string' ? m.id : null
        if (!wamid) continue
        const fromMe = Boolean(m.from_me) || m.from === target.phoneNumberId
        const { contentType, contentText, mediaUrl, mediaType } =
          extractMessageFields(m)
        const createdAt = unixToIso(m.timestamp)

        const { data: upserted } = await db
          .from('messages')
          .upsert(
            {
              conversation_id: resolved.conversationId,
              sender_type: fromMe ? 'agent' : 'contact',
              content_type: contentType,
              content_text: contentText,
              media_url: mediaUrl,
              media_type: mediaType,
              message_id: wamid,
              status: fromMe ? 'sent' : 'delivered',
              source: 'history_import',
              created_at: createdAt,
            },
            { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
          )
          .select('id')

        if ((!upserted || upserted.length === 0) && mediaUrl) {
          await attachHistoricalMediaByWamid(
            db,
            target.accountId,
            wamid,
            mediaUrl,
            mediaType,
          )
        }
      }
    }

    await db
      .from('whatsapp_history_sync_chunks')
      .update({
        status: 'processed',
        error_message: null,
        processed_at: new Date().toISOString(),
      })
      .eq('id', chunkId)

    if (target.connectionId) {
      await db.rpc('advance_coexistence_history_progress', {
        p_connection_id: target.connectionId,
        p_progress: progress,
        p_now: new Date().toISOString(),
      })
    }
    return true
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Chunk processing failed'
    await db
      .from('whatsapp_history_sync_chunks')
      .update({ status: 'failed', error_message: msg })
      .eq('id', chunkId)
    return false
  }
}

/**
 * Safely retry any `pending` or `failed` raw history chunks for an account.
 * Idempotent: relies on `(conversation_id, message_id)` dedupe and
 * monotonic `advance_coexistence_history_progress`.
 */
export async function retryPendingHistoryChunks(
  db: SupabaseClient,
  accountId: string,
): Promise<{ processed: number; failed: number }> {
  const { data: chunks } = await db
    .from('whatsapp_history_sync_chunks')
    .select('id, phone_number_id, progress, raw_payload')
    .eq('account_id', accountId)
    .in('status', ['pending', 'failed'])
    .order('phase', { ascending: true })
    .order('chunk_order', { ascending: true })

  if (!chunks || chunks.length === 0) return { processed: 0, failed: 0 }

  let processed = 0
  let failed = 0
  for (const c of chunks) {
    const target = await resolveCoexTargetByPhoneId(db, c.phone_number_id)
    if (!target) {
      failed++
      continue
    }
    const ok = await processHistoryChunkPayload(
      db,
      target,
      c.id,
      c.raw_payload as Record<string, unknown>,
      c.progress ?? 0,
    )
    if (ok) processed++
    else failed++
  }
  return { processed, failed }
}

/**
 * Handle `history`: persists raw chunk first (idempotent), handles
 * declined history (error 2593109), imports messages with
 * `source='history_import'`, and updates `history_progress` monotonically.
 * Fires NO automations, Flows, AI, notifications, or unread bumps.
 */
export async function handleHistoryWebhook(
  db: SupabaseClient,
  value: Record<string, unknown>,
  wabaId?: string,
): Promise<void> {
  const metadata = value.metadata as { phone_number_id?: string } | undefined
  const target = await resolveCoexTargetByPhoneId(db, metadata?.phone_number_id)
  if (!target) return

  const now = new Date().toISOString()
  const errors = value.errors as { code?: number; message?: string }[] | undefined
  const declined = errors?.some((e) => e.code === HISTORY_DECLINED_CODE)

  if (declined) {
    if (target.connectionId) {
      await db
        .from('whatsapp_coexistence_connections')
        .update({
          history_sync_status: 'declined',
          status: 'active',
          last_webhook_at: now,
          updated_at: now,
        })
        .eq('id', target.connectionId)
    }
    return
  }

  const historyList = (value.history ?? []) as Record<string, unknown>[]
  for (const chunk of historyList) {
    const chunkMeta = chunk.metadata as
      | { phase?: number; chunk_order?: number; progress?: number }
      | undefined
    const phase = typeof chunkMeta?.phase === 'number' ? chunkMeta.phase : 0
    const chunkOrder =
      typeof chunkMeta?.chunk_order === 'number' ? chunkMeta.chunk_order : 0
    const progress =
      typeof chunkMeta?.progress === 'number' ? chunkMeta.progress : 0

    // Persist raw payload first for idempotency & recovery
    const { data: insertedChunk, error: chunkErr } = await db
      .from('whatsapp_history_sync_chunks')
      .upsert(
        {
          account_id: target.accountId,
          phone_number_id: target.phoneNumberId,
          waba_id: wabaId ?? null,
          phase,
          chunk_order: chunkOrder,
          progress,
          status: 'pending',
          raw_payload: chunk,
        },
        {
          onConflict: 'account_id,phone_number_id,phase,chunk_order',
          ignoreDuplicates: true,
        },
      )
      .select('id')

    if (chunkErr) {
      console.error('[coex history] raw chunk persist failed:', chunkErr.message)
      continue
    }
    // Duplicate chunk delivery — already captured
    if (!insertedChunk || insertedChunk.length === 0) continue

    await processHistoryChunkPayload(
      db,
      target,
      insertedChunk[0].id,
      chunk,
      progress,
    )
  }
}

/**
 * Handle `account_update`: PARTNER_REMOVED, ACCOUNT_OFFBOARDED,
 * ACCOUNT_RECONNECTED with documented disconnection reasons.
 */
export async function handleAccountUpdateWebhook(
  db: SupabaseClient,
  value: Record<string, unknown>,
  wabaId?: string,
): Promise<void> {
  const event = typeof value.event === 'string' ? value.event : null
  if (!event) return

  const info = value.disconnection_info as
    | { reason?: string; initiated_by?: string }
    | undefined
  const phoneInfo = value.phone_number as string | undefined
  const now = new Date().toISOString()

  let query = db.from('whatsapp_coexistence_connections').select('id, account_id')
  if (wabaId) query = query.eq('waba_id', wabaId)
  else if (phoneInfo) query = query.eq('display_phone_number', phoneInfo)
  else return

  const { data: rows } = await query
  if (!rows || rows.length === 0) return

  const isDisconnect =
    event === 'PARTNER_REMOVED' || event === 'ACCOUNT_OFFBOARDED'
  const isReconnect = event === 'ACCOUNT_RECONNECTED'
  if (!isDisconnect && !isReconnect) return

  for (const row of rows) {
    await db
      .from('whatsapp_coexistence_connections')
      .update({
        status: isReconnect ? 'active' : 'disconnected',
        disconnected_reason: isReconnect ? null : (info?.reason ?? event),
        disconnected_by: isReconnect ? null : (info?.initiated_by ?? null),
        last_webhook_at: now,
        updated_at: now,
      })
      .eq('id', row.id)

    await db
      .from('whatsapp_config')
      .update({
        status: isReconnect ? 'connected' : 'disconnected',
        updated_at: now,
      })
      .eq('account_id', row.account_id)
      .eq('coexistence_connection_id', row.id)
  }
}

/**
 * Handle WhatsApp message `edit` / `revoke` updates in-place without
 * firing automations or bumping unread counters.
 */
export async function handleMessageEditOrRevoke(
  db: SupabaseClient,
  accountId: string,
  message: Record<string, unknown>,
): Promise<boolean> {
  const type = typeof message.type === 'string' ? message.type : ''
  if (type !== 'edit' && type !== 'revoke') return false

  const editObj = message.edit as
    | { original_message_id?: string; message?: { text?: { body?: string } } }
    | undefined
  const revokeObj = message.revoke as { original_message_id?: string } | undefined
  const contextObj = message.context as { id?: string } | undefined

  const targetWamid =
    type === 'edit'
      ? editObj?.original_message_id ?? contextObj?.id
      : revokeObj?.original_message_id ?? contextObj?.id

  if (!targetWamid) return true

  const { data: convs } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', accountId)

  const convIds = (convs ?? []).map((c) => c.id)
  if (convIds.length === 0) return true

  if (type === 'edit') {
    const newText = editObj?.message?.text?.body
    if (typeof newText === 'string') {
      await db
        .from('messages')
        .update({
          content_text: newText,
          is_edited: true,
          edited_at: new Date().toISOString(),
        })
        .in('conversation_id', convIds)
        .eq('message_id', targetWamid)
    }
  } else {
    await db
      .from('messages')
      .update({
        content_text: '[Message deleted]',
        is_revoked: true,
        edited_at: new Date().toISOString(),
      })
      .in('conversation_id', convIds)
      .eq('message_id', targetWamid)
  }

  return true
}
