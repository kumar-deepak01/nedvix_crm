import type { SupabaseClient } from '@supabase/supabase-js'

export interface AutoAssignArgs {
  admin: SupabaseClient
  accountId: string
  conversationId: string
  contactId: string
  contactLabel: string
  currentAssignedAgentId?: string | null
}

export interface AutoAssignResult {
  assignedAgentId: string | null
  skipped: boolean
}

/**
 * Automatically assign an unassigned conversation to the next eligible
 * team member (round-robin via `assign_next_agent` RPC) when the
 * workspace has `accounts.auto_assign_enabled = true`.
 *
 * - Never throws or delays inbound message persistence.
 * - Never reassigns an already-assigned conversation.
 * - Works in receive-only mode (no Meta access token required).
 * - If no eligible agent exists, notifies owner/admins at most once per
 *   conversation.
 */
export async function maybeAutoAssignConversation(
  args: AutoAssignArgs,
): Promise<AutoAssignResult> {
  const {
    admin,
    accountId,
    conversationId,
    contactId,
    contactLabel,
    currentAssignedAgentId,
  } = args

  try {
    if (currentAssignedAgentId) {
      return { assignedAgentId: currentAssignedAgentId, skipped: true }
    }

    const { data: account, error: acctErr } = await admin
      .from('accounts')
      .select('auto_assign_enabled')
      .eq('id', accountId)
      .maybeSingle()

    if (acctErr || !account?.auto_assign_enabled) {
      return { assignedAgentId: null, skipped: true }
    }

    const { data: assigned, error: rpcErr } = await admin.rpc(
      'assign_next_agent',
      { p_conversation_id: conversationId },
    )

    if (rpcErr) {
      console.warn('[auto-assign] assign_next_agent failed:', rpcErr.message)
      return { assignedAgentId: null, skipped: false }
    }

    if (typeof assigned === 'string' && assigned) {
      return { assignedAgentId: assigned, skipped: false }
    }

    // No agent was assigned: either a concurrent request just assigned it,
    // or no eligible agent exists. Re-check before notifying admins.
    const { data: conv } = await admin
      .from('conversations')
      .select('assigned_agent_id')
      .eq('id', conversationId)
      .maybeSingle()

    if (conv?.assigned_agent_id) {
      return { assignedAgentId: conv.assigned_agent_id, skipped: true }
    }

    // Throttle: at most one unassigned_lead notification per conversation.
    const { data: existingNotif } = await admin
      .from('notifications')
      .select('id')
      .eq('account_id', accountId)
      .eq('conversation_id', conversationId)
      .eq('type', 'unassigned_lead')
      .limit(1)

    if (existingNotif && existingNotif.length > 0) {
      return { assignedAgentId: null, skipped: false }
    }

    const { data: admins } = await admin
      .from('profiles')
      .select('user_id')
      .eq('account_id', accountId)
      .in('account_role', ['owner', 'admin'])

    const rows = (admins ?? []).map((a: { user_id: string }) => ({
      account_id: accountId,
      user_id: a.user_id,
      type: 'unassigned_lead',
      conversation_id: conversationId,
      contact_id: contactId,
      actor_user_id: null,
      title: 'Unassigned lead — no available agents',
      body: `${contactLabel} messaged in, but no team members are accepting leads.`,
    }))

    if (rows.length > 0) {
      await admin.from('notifications').insert(rows)
    }

    return { assignedAgentId: null, skipped: false }
  } catch (err) {
    console.warn(
      '[auto-assign] unexpected error:',
      err instanceof Error ? err.message : String(err),
    )
    return { assignedAgentId: null, skipped: false }
  }
}
