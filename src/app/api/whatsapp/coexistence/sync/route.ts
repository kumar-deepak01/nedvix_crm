import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { getCoexistenceAvailability } from '@/lib/whatsapp/coexistence/feature-flag'
import { triggerCoexistenceSync } from '@/lib/whatsapp/coexistence/sync'
import { CoexistenceError } from '@/lib/whatsapp/coexistence/types'

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`coex-sync:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const availability = await getCoexistenceAvailability(supabase, accountId)
    if (!availability.enabled) {
      return NextResponse.json(
        { error: 'Coexistence is not enabled for this workspace.', code: 'feature_disabled' },
        { status: 403 },
      )
    }

    const body = await request.json().catch(() => ({}))
    const connectionId =
      typeof body?.connection_id === 'string' ? body.connection_id.trim() : undefined

    const result = await triggerCoexistenceSync(supabaseAdmin(), {
      accountId,
      connectionId,
    })

    return NextResponse.json(result)
  } catch (err) {
    if (err instanceof CoexistenceError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
