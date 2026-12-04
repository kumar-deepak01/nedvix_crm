import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { getCoexistenceAvailability } from '@/lib/whatsapp/coexistence/feature-flag'
import { completeCoexistenceOnboarding } from '@/lib/whatsapp/coexistence/complete'
import { consumeOAuthState } from '@/lib/whatsapp/coexistence/oauth-state'
import { CoexistenceError } from '@/lib/whatsapp/coexistence/types'
import { isNumericMetaId } from '@/lib/whatsapp/waba-pairing'
import { MetaApiError } from '@/lib/whatsapp/meta-api'

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`coex-complete:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const availability = await getCoexistenceAvailability(supabase, accountId)
    if (!availability.enabled) {
      return NextResponse.json(
        { error: 'Coexistence is not enabled for this workspace.', code: 'feature_disabled' },
        { status: 403 },
      )
    }

    const body = await request.json().catch(() => null)
    const state = typeof body?.state === 'string' ? body.state.trim() : ''
    const code = typeof body?.code === 'string' ? body.code.trim() : ''
    const wabaId = typeof body?.waba_id === 'string' ? body.waba_id.trim() : ''
    const phoneNumberId =
      typeof body?.phone_number_id === 'string' ? body.phone_number_id.trim() : ''
    const businessId =
      typeof body?.business_id === 'string' && body.business_id.trim()
        ? body.business_id.trim()
        : null

    if (!state || !code || !isNumericMetaId(wabaId) || !isNumericMetaId(phoneNumberId)) {
      return NextResponse.json(
        { error: 'Valid OAuth state, authorization code, waba_id, and phone_number_id are required.' },
        { status: 400 },
      )
    }

    const adminDb = supabaseAdmin()
    await consumeOAuthState(adminDb, { state, accountId, userId })

    const result = await completeCoexistenceOnboarding(adminDb, {
      accountId,
      userId,
      code,
      wabaId,
      phoneNumberId,
      businessId,
    })

    return NextResponse.json(result)
  } catch (err) {
    if (err instanceof CoexistenceError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    if (err instanceof MetaApiError) {
      return NextResponse.json(
        { error: err.message, code: err.code ?? 'meta_error' },
        { status: err.httpStatus >= 400 && err.httpStatus < 500 ? 400 : 502 },
      )
    }
    return toErrorResponse(err)
  }
}
