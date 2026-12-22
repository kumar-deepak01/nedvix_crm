import crypto from 'node:crypto'
import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { encrypt } from '@/lib/whatsapp/encryption'
import {
  listWabaPhoneNumbers,
  MetaApiError,
  subscribeWabaToApp,
} from '@/lib/whatsapp/meta-api'
import { isNumericMetaId, phoneNumberBelongsToWaba } from '@/lib/whatsapp/waba-pairing'
import { exchangeEmbeddedSignupCode } from '@/lib/whatsapp/coexistence/meta-client'

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`wa-embedded-signup:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const appId = process.env.META_APP_ID?.trim()
    const appSecret = process.env.META_APP_SECRET?.trim()
    if (!appId || !appSecret) {
      return NextResponse.json(
        {
          error:
            'Meta Embedded Signup is not configured on the server (META_APP_ID / META_APP_SECRET missing). Use the manual/webhook setup above.',
          code: 'meta_not_configured',
        },
        { status: 503 },
      )
    }

    const body = await request.json().catch(() => null)
    const code = typeof body?.code === 'string' ? body.code.trim() : ''
    const wabaId = typeof body?.waba_id === 'string' ? body.waba_id.trim() : ''
    const phoneNumberId =
      typeof body?.phone_number_id === 'string' ? body.phone_number_id.trim() : ''

    if (!code || !isNumericMetaId(wabaId) || !isNumericMetaId(phoneNumberId)) {
      return NextResponse.json(
        { error: 'Valid authorization code, waba_id, and phone_number_id are required.' },
        { status: 400 },
      )
    }

    const adminDb = supabaseAdmin()

    // Prevent claiming a phone_number_id already connected to another workspace.
    const { data: otherConfig } = await adminDb
      .from('whatsapp_config')
      .select('account_id')
      .eq('phone_number_id', phoneNumberId)
      .neq('account_id', accountId)
      .maybeSingle()

    if (otherConfig) {
      return NextResponse.json(
        {
          error: 'This WhatsApp phone number is already connected to another workspace.',
          code: 'number_claimed_by_other_workspace',
        },
        { status: 409 },
      )
    }

    // 1. Exchange Embedded Signup authorization code for access token
    const { accessToken } = await exchangeEmbeddedSignupCode({
      code,
      appId,
      appSecret,
    })

    // 2. Verify phone_number_id belongs to waba_id
    const wabaNumbers = await listWabaPhoneNumbers({ wabaId, accessToken })
    if (!phoneNumberBelongsToWaba(wabaNumbers, phoneNumberId)) {
      return NextResponse.json(
        {
          error: 'The selected phone number does not belong to the verified WhatsApp Business Account.',
          code: 'waba_phone_mismatch',
        },
        { status: 400 },
      )
    }

    // 3. Subscribe app to WABA webhook fields automatically
    await subscribeWabaToApp({ wabaId, accessToken })

    // 4. Preserve existing verify_token if present, or generate a secure one
    const { data: existing } = await adminDb
      .from('whatsapp_config')
      .select('id, verify_token')
      .eq('account_id', accountId)
      .maybeSingle()

    const encryptedVerifyToken =
      existing?.verify_token || encrypt(crypto.randomBytes(24).toString('hex'))

    const nowIso = new Date().toISOString()
    const payload = {
      user_id: userId,
      account_id: accountId,
      phone_number_id: phoneNumberId,
      waba_id: wabaId,
      access_token: encrypt(accessToken),
      verify_token: encryptedVerifyToken,
      status: 'connected',
      connected_at: nowIso,
      subscribed_apps_at: nowIso,
      connection_type: 'manual_api',
      connection_mode: 'embedded_signup',
      last_registration_error: null,
      updated_at: nowIso,
    }

    const { error: saveErr } = existing?.id
      ? await adminDb
          .from('whatsapp_config')
          .update(payload)
          .eq('id', existing.id)
          .eq('account_id', accountId)
      : await adminDb.from('whatsapp_config').insert(payload)

    if (saveErr) {
      return NextResponse.json(
        { error: 'Failed to save WhatsApp Embedded Signup configuration.' },
        { status: 500 },
      )
    }

    return NextResponse.json({
      connected: true,
      waba_id: wabaId,
      phone_number_id: phoneNumberId,
      subscribed: true,
    })
  } catch (err) {
    if (err instanceof MetaApiError) {
      return NextResponse.json(
        { error: err.message, code: err.code ?? 'meta_error' },
        { status: err.httpStatus >= 400 && err.httpStatus < 500 ? 400 : 502 },
      )
    }
    return toErrorResponse(err)
  }
}
