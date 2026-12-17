import type { SupabaseClient } from '@supabase/supabase-js'
import { processInboundLeadIntelligence } from './lead-processor'

/**
 * Recovers persisted inbound WhatsApp messages whose post-persist webhook hook
 * failed or was interrupted before creating a `lead_intelligence_events` row.
 *
 * Only scans messages older than 30s and newer than 2h to avoid racing with
 * active webhook `after()` execution.
 */
export async function recoverMissedInboundMessages(
  db: SupabaseClient,
  now: Date = new Date(),
): Promise<{ checkedAccounts: number; recoveredCount: number }> {
  const { data: settingsRows } = await db
    .from('lead_intelligence_settings')
    .select('account_id')
    .eq('is_enabled', true)

  const accounts = (settingsRows ?? []) as Array<{ account_id: string }>
  if (accounts.length === 0) return { checkedAccounts: 0, recoveredCount: 0 }

  const windowStartIso = new Date(now.getTime() - 2 * 3600_000).toISOString()
  const windowEndIso = new Date(now.getTime() - 30_000).toISOString()
  let recoveredCount = 0

  for (const acc of accounts) {
    const { data: inboundMsgs } = await db
      .from('messages')
      .select('id, conversation_id, whatsapp_message_id, content, created_at, conversations!inner(account_id)')
      .eq('conversations.account_id', acc.account_id)
      .eq('sender_type', 'customer')
      .not('whatsapp_message_id', 'is', null)
      .gte('created_at', windowStartIso)
      .lte('created_at', windowEndIso)
      .order('created_at', { ascending: true })
      .limit(50)

    const msgs = (inboundMsgs ?? []) as Array<{
      id: string
      conversation_id: string
      whatsapp_message_id: string
      content: string | null
      created_at: string
    }>
    if (msgs.length === 0) continue

    const wamids = msgs.map((m) => m.whatsapp_message_id).filter(Boolean)
    const { data: existingEvents } = await db
      .from('lead_intelligence_events')
      .select('idempotency_key')
      .eq('account_id', acc.account_id)
      .in('idempotency_key', wamids)

    const seenKeys = new Set(
      (existingEvents ?? []).map((e) => (e as { idempotency_key: string }).idempotency_key),
    )

    const missed = msgs.filter((m) => !seenKeys.has(m.whatsapp_message_id))
    if (missed.length === 0) continue

    const convIds = Array.from(new Set(missed.map((m) => m.conversation_id)))
    const { data: convRows } = await db
      .from('conversations')
      .select('id, user_id, contact_id, contact:contacts(id, name, phone)')
      .eq('account_id', acc.account_id)
      .in('id', convIds)

    const convMap = new Map<
      string,
      { user_id: string; contact_id: string | null; contactLabel: string }
    >()
    for (const c of convRows ?? []) {
      const row = c as unknown as {
        id: string
        user_id: string
        contact_id: string | null
        contact?: { name?: string | null; phone?: string | null } | null
      }
      convMap.set(row.id, {
        user_id: row.user_id,
        contact_id: row.contact_id,
        contactLabel: row.contact?.name || row.contact?.phone || 'WhatsApp Contact',
      })
    }

    for (const m of missed) {
      const conv = convMap.get(m.conversation_id)
      if (!conv?.contact_id) continue
      const res = await processInboundLeadIntelligence({
        admin: db,
        accountId: acc.account_id,
        userId: conv.user_id,
        contactId: conv.contact_id,
        contactLabel: conv.contactLabel,
        conversationId: m.conversation_id,
        whatsappMessageId: m.whatsapp_message_id,
        messageText: m.content ?? '',
        receivedAt: m.created_at,
      })
      if (res.status === 'processed') recoveredCount += 1
    }
  }

  return { checkedAccounts: accounts.length, recoveredCount }
}
