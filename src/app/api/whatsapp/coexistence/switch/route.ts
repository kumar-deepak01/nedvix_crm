import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import {
  rollbackToManualConnection,
  switchToCoexistenceConnection,
} from '@/lib/whatsapp/coexistence/switch'
import { CoexistenceError } from '@/lib/whatsapp/coexistence/types'

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`coex-switch:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const action = body?.action

    if (body?.confirmed !== true) {
      return NextResponse.json(
        {
          error: 'Explicit confirmation (confirmed: true) is required to switch connections.',
          code: 'confirmation_required',
        },
        { status: 400 },
      )
    }

    if (action === 'switch_to_coexistence') {
      const connectionId =
        typeof body?.coexistence_connection_id === 'string'
          ? body.coexistence_connection_id.trim()
          : ''
      if (!connectionId) {
        return NextResponse.json(
          { error: 'coexistence_connection_id is required.' },
          { status: 400 },
        )
      }
      await switchToCoexistenceConnection(supabaseAdmin(), {
        accountId,
        userId,
        coexistenceConnectionId: connectionId,
      })
      return NextResponse.json({ success: true, active: 'coexistence' })
    }

    if (action === 'rollback_to_manual') {
      await rollbackToManualConnection(supabaseAdmin(), { accountId, userId })
      return NextResponse.json({ success: true, active: 'manual_api' })
    }

    return NextResponse.json({ error: 'Invalid switch action.' }, { status: 400 })
  } catch (err) {
    if (err instanceof CoexistenceError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
