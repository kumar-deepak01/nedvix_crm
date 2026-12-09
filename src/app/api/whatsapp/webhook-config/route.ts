import crypto from 'node:crypto'
import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { verifyTokenMatches } from '@/lib/whatsapp/webhook-signature'
import { supabaseAdmin } from '@/lib/flows/admin-client'

async function verifyTokenInUseElsewhere(
  candidatePlain: string,
  excludeAccountId: string,
): Promise<boolean> {
  const { data: rows } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('account_id, verify_token')
    .neq('account_id', excludeAccountId)
    .not('verify_token', 'is', null)

  for (const row of rows ?? []) {
    if (!row.verify_token) continue
    try {
      if (verifyTokenMatches(decrypt(row.verify_token), candidatePlain)) {
        return true
      }
    } catch {
      // Ignore rows encrypted with a different key
    }
  }
  return false
}

async function generateUniqueVerifyToken(excludeAccountId: string): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const candidate = crypto.randomBytes(24).toString('hex')
    const inUse = await verifyTokenInUseElsewhere(candidate, excludeAccountId)
    if (!inUse) return candidate
  }
  throw new Error('Could not generate a unique verify token')
}

/**
 * GET /api/whatsapp/webhook-config  (admin+)
 * Returns non-secret webhook status, booleans (has_app_secret,
 * has_access_token), and the decrypted verify_token for admin setup.
 * Never returns app_secret or access_token.
 */
export async function GET() {
  try {
    const { accountId } = await requireRole('admin')

    const { data: row, error } = await supabaseAdmin()
      .from('whatsapp_config')
      .select(
        'phone_number_id, app_id, app_secret, access_token, verify_token, connection_mode, webhook_verified_at, last_inbound_at, last_signature_failure_at',
      )
      .eq('account_id', accountId)
      .maybeSingle()

    if (error) {
      console.error('[webhook-config GET] fetch failed:', error.message)
      return NextResponse.json({ error: 'Failed to load webhook configuration' }, { status: 500 })
    }

    if (!row) {
      return NextResponse.json({
        configured: false,
        has_app_secret: false,
        has_access_token: false,
        verify_token: null,
        app_id: null,
        connection_mode: null,
        phone_number_id: null,
        webhook_verified_at: null,
        last_inbound_at: null,
        last_signature_failure_at: null,
      })
    }

    let verifyTokenPlain: string | null = null
    if (row.verify_token) {
      try {
        verifyTokenPlain = decrypt(row.verify_token)
      } catch {
        verifyTokenPlain = null
      }
    }

    return NextResponse.json({
      configured: true,
      has_app_secret: Boolean(row.app_secret),
      has_access_token: Boolean(row.access_token),
      verify_token: verifyTokenPlain,
      app_id: row.app_id ?? null,
      connection_mode: row.connection_mode ?? 'manual_api',
      phone_number_id: row.phone_number_id ?? null,
      webhook_verified_at: row.webhook_verified_at ?? null,
      last_inbound_at: row.last_inbound_at ?? null,
      last_signature_failure_at: row.last_signature_failure_at ?? null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/whatsapp/webhook-config  (admin+)
 * Saves own_app webhook configuration (App Secret encrypted at rest,
 * optional App ID, auto-generated or rotated unique Verify Token).
 * Makes zero Meta Graph API calls.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`whatsapp-webhook-cfg:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    const hasAppSecretField = 'app_secret' in body && body.app_secret !== undefined && body.app_secret !== null
    const rawAppSecret = typeof body.app_secret === 'string' ? body.app_secret.trim() : ''
    if (hasAppSecretField && !rawAppSecret) {
      return NextResponse.json({ error: 'App Secret must be a non-empty string' }, { status: 400 })
    }

    const hasAppIdField = 'app_id' in body
    const appIdValue =
      typeof body.app_id === 'string' && body.app_id.trim() ? body.app_id.trim() : null

    const regenerateVerifyToken = body.regenerate_verify_token === true
    const rawVerifyToken =
      typeof body.verify_token === 'string' && body.verify_token.trim()
        ? body.verify_token.trim()
        : null

    const admin = supabaseAdmin()
    const { data: existing } = await admin
      .from('whatsapp_config')
      .select('id, verify_token, app_secret, app_id, connection_mode')
      .eq('account_id', accountId)
      .maybeSingle()

    let nextVerifyTokenEncrypted = existing?.verify_token ?? null
    let nextVerifyTokenPlain: string | null = null

    if (rawVerifyToken) {
      if (await verifyTokenInUseElsewhere(rawVerifyToken, accountId)) {
        return NextResponse.json(
          { error: 'Verify token is already in use by another workspace' },
          { status: 409 },
        )
      }
      nextVerifyTokenPlain = rawVerifyToken
      nextVerifyTokenEncrypted = encrypt(rawVerifyToken)
    } else if (regenerateVerifyToken || !existing?.verify_token) {
      nextVerifyTokenPlain = await generateUniqueVerifyToken(accountId)
      nextVerifyTokenEncrypted = encrypt(nextVerifyTokenPlain)
    } else if (existing.verify_token) {
      try {
        nextVerifyTokenPlain = decrypt(existing.verify_token)
      } catch {
        nextVerifyTokenPlain = await generateUniqueVerifyToken(accountId)
        nextVerifyTokenEncrypted = encrypt(nextVerifyTokenPlain)
      }
    }

    const nextAppSecretEncrypted = rawAppSecret
      ? encrypt(rawAppSecret)
      : (existing?.app_secret ?? null)

    const now = new Date().toISOString()

    if (existing) {
      const updates: Record<string, unknown> = {
        verify_token: nextVerifyTokenEncrypted,
        app_secret: nextAppSecretEncrypted,
        updated_at: now,
      }
      if (hasAppIdField) updates.app_id = appIdValue
      if (rawVerifyToken || regenerateVerifyToken) {
        updates.webhook_verified_at = null
      }

      const { error: upErr } = await admin
        .from('whatsapp_config')
        .update(updates)
        .eq('id', existing.id)

      if (upErr) {
        console.error('[webhook-config POST] update failed:', upErr.message)
        return NextResponse.json({ error: 'Failed to save webhook configuration' }, { status: 500 })
      }
    } else {
      const { error: insErr } = await admin.from('whatsapp_config').insert({
        user_id: userId,
        account_id: accountId,
        phone_number_id: null,
        access_token: null,
        verify_token: nextVerifyTokenEncrypted,
        app_secret: nextAppSecretEncrypted,
        app_id: hasAppIdField ? appIdValue : null,
        connection_type: 'manual_api',
        connection_mode: 'own_app',
        status: 'disconnected',
        created_at: now,
        updated_at: now,
      })

      if (insErr) {
        console.error('[webhook-config POST] insert failed:', insErr.message)
        return NextResponse.json({ error: 'Failed to create webhook configuration' }, { status: 500 })
      }
    }

    return NextResponse.json({
      success: true,
      has_app_secret: Boolean(nextAppSecretEncrypted),
      has_access_token: Boolean((existing as Record<string, unknown> | null)?.access_token),
      verify_token: nextVerifyTokenPlain,
      app_id: hasAppIdField ? appIdValue : (existing?.app_id ?? null),
      connection_mode: existing?.connection_mode ?? 'own_app',
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
