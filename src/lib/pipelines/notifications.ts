import type { SupabaseClient } from '@supabase/supabase-js'
import type { NotificationType } from '@/types'

export async function resolveLeadNotificationRecipients(
  db: SupabaseClient,
  accountId: string,
  assignedTo: string | null | undefined,
  opts: { notifyAssignedAgent?: boolean; notifyAdmins?: boolean },
): Promise<string[]> {
  const recipients = new Set<string>()
  const wantAssigned = opts.notifyAssignedAgent ?? true
  const wantAdmins = opts.notifyAdmins ?? false

  if (wantAssigned && assignedTo) {
    recipients.add(assignedTo)
  }

  if (wantAdmins || (wantAssigned && !assignedTo)) {
    const { data: admins } = await db
      .from('profiles')
      .select('user_id')
      .eq('account_id', accountId)
      .in('account_role', ['owner', 'admin'])
      .limit(20)
    for (const row of admins ?? []) {
      const uid = (row as { user_id?: string | null }).user_id
      if (uid) recipients.add(uid)
    }
  }

  return Array.from(recipients)
}

export async function sendLeadNotification(
  db: SupabaseClient,
  args: {
    accountId: string
    recipientUserIds: string[]
    type: NotificationType
    title: string
    body?: string | null
    conversationId?: string | null
    contactId?: string | null
    actorUserId?: string | null
    dedupeKey?: string | null
  },
): Promise<{ sentCount: number; deduped: boolean }> {
  const uniqueRecipients = Array.from(new Set(args.recipientUserIds.filter(Boolean)))
  if (uniqueRecipients.length === 0) {
    return { sentCount: 0, deduped: false }
  }

  if (args.dedupeKey) {
    const { error: dedupeErr } = await db
      .from('lead_notification_dedupe')
      .insert({
        account_id: args.accountId,
        dedupe_key: args.dedupeKey,
      })
    if (dedupeErr) {
      if ((dedupeErr as { code?: string }).code === '23505') {
        return { sentCount: 0, deduped: true }
      }
      // Continue safely if dedupe table is unavailable in a mocked test
    }
  }

  let sentCount = 0
  for (const userId of uniqueRecipients) {
    const { data, error } = await db
      .from('notifications')
      .insert({
        account_id: args.accountId,
        user_id: userId,
        type: args.type,
        conversation_id: args.conversationId ?? null,
        contact_id: args.contactId ?? null,
        actor_user_id: args.actorUserId ?? null,
        title: args.title,
        body: args.body ?? null,
      })
      .select('id')
      .single()

    if (!error && data) {
      sentCount += 1
      if (args.dedupeKey && sentCount === 1) {
        await db
          .from('lead_notification_dedupe')
          .update({ notification_id: (data as { id: string }).id })
          .eq('account_id', args.accountId)
          .eq('dedupe_key', args.dedupeKey)
      }
    }
  }

  return { sentCount, deduped: false }
}
