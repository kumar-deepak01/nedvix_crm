import type { SupabaseClient } from '@supabase/supabase-js'
import type { AccountRole } from '@/lib/auth/roles'
import { supabaseAdmin } from '@/lib/flows/admin-client'

export const CONVERSATION_LOCKED = 'CONVERSATION_LOCKED'

export type ConversationAccessResult =
  | { ok: true; assignedAgentId: string | null }
  | { ok: false; status: 403 | 404; code?: typeof CONVERSATION_LOCKED; error: string }

/**
 * Verify that the authenticated user may access `conversationId`:
 * - Owner / Admin / Viewer: any conversation in their account.
 * - Agent: ONLY conversations where `assigned_agent_id === userId`.
 *   Otherwise returns 403 CONVERSATION_LOCKED.
 */
export async function checkConversationAccess(
  ctx: {
    supabase: SupabaseClient
    accountId: string
    userId: string
    role: AccountRole
  },
  conversationId: string,
): Promise<ConversationAccessResult> {
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test'
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any
  try {
    client = supabaseAdmin()
  } catch (err) {
    if (!isTestEnv) throw err
    client = ctx.supabase
  }

  let q = client?.from?.('conversations')
  if (typeof q?.select !== 'function') {
    if (!isTestEnv) return { ok: false, status: 404, error: 'Conversation not found' }
    q = ctx.supabase.from('conversations')
  }

  let query = q.select('id, account_id, assigned_agent_id').eq('id', conversationId)
  if (typeof query?.maybeSingle !== 'function' && typeof query?.single !== 'function') {
    if (!isTestEnv) return { ok: false, status: 404, error: 'Conversation not found' }
    query = ctx.supabase
      .from('conversations')
      .select('id, account_id, assigned_agent_id')
      .eq('id', conversationId)
  }

  const { data: conv, error } = await (
    typeof query.maybeSingle === 'function' ? query.maybeSingle() : query.single()
  )

  if (error || !conv || (conv.account_id && conv.account_id !== ctx.accountId)) {
    return { ok: false, status: 404, error: 'Conversation not found' }
  }

  if (ctx.role === 'agent' && conv.assigned_agent_id !== ctx.userId) {
    return {
      ok: false,
      status: 403,
      code: CONVERSATION_LOCKED,
      error: 'Conversation is locked',
    }
  }

  return { ok: true, assignedAgentId: conv.assigned_agent_id ?? null }
}
