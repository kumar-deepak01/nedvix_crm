import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { getCoexistenceAvailability } from '@/lib/whatsapp/coexistence/feature-flag'
import { issueOAuthState } from '@/lib/whatsapp/coexistence/oauth-state'
import { CoexistenceError } from '@/lib/whatsapp/coexistence/types'

/**
 * POST /api/whatsapp/coexistence/state
 * Issues a single-use, 10-minute OAuth CSRF state nonce bound to the
 * authenticated admin user and workspace account.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`coex-state:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const availability = await getCoexistenceAvailability(supabase, accountId)
    if (!availability.enabled) {
      return NextResponse.json(
        { error: 'Coexistence is not enabled for this workspace.', code: 'feature_disabled' },
        { status: 403 },
      )
    }

    const issued = await issueOAuthState(supabaseAdmin(), { accountId, userId })
    return NextResponse.json(issued)
  } catch (err) {
    if (err instanceof CoexistenceError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
