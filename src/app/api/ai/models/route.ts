import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  aiRequestTimeoutMs,
  GEMINI_CURATED_MODELS,
} from '@/lib/ai/defaults'
import { canReuseStoredAiKey } from '@/lib/ai/stored-key'
import { AiError, type AiProvider } from '@/lib/ai/types'
import { listGeminiModels } from '@/lib/ai/providers/gemini'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/ai/models  (admin+)
 *
 * Fetch supported models for a native provider (currently `gemini`)
 * using either the candidate `api_key` in the request body or the
 * account's stored encrypted key. Falls back to the curated list when
 * no key is available yet. Never returns any API key.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`ai-models:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: t('common.invalidRequestBody') },
        { status: 400 },
      )
    }

    const provider = body.provider as AiProvider
    if (provider !== 'gemini') {
      return NextResponse.json(
        { error: t('ai.providerInvalid') },
        { status: 400 },
      )
    }

    let apiKeyPlain = typeof body.api_key === 'string' ? body.api_key.trim() : ''

    if (!apiKeyPlain) {
      const { data } = await supabase
        .from('ai_configs')
        .select('api_key, provider, base_url')
        .eq('account_id', accountId)
        .maybeSingle()
      const existing = data as unknown as {
        api_key: string
        provider: AiProvider
        base_url: string | null
      } | null

      if (existing?.api_key && canReuseStoredAiKey(existing, 'gemini', null)) {
        try {
          apiKeyPlain = decrypt(existing.api_key)
        } catch {
          return NextResponse.json(
            { error: t('ai.storedKeyReenter'), code: 'key_decrypt_failed' },
            { status: 400 },
          )
        }
      }
    }

    if (!apiKeyPlain) {
      return NextResponse.json({
        models: GEMINI_CURATED_MODELS,
        source: 'curated',
      })
    }

    try {
      const liveModels = await listGeminiModels(apiKeyPlain, aiRequestTimeoutMs())
      const models = liveModels.length > 0 ? liveModels : GEMINI_CURATED_MODELS
      return NextResponse.json({
        models,
        source: liveModels.length > 0 ? 'api' : 'curated',
      })
    } catch (err) {
      if (err instanceof AiError) {
        return NextResponse.json(
          { error: err.message, code: err.code },
          { status: 400 },
        )
      }
      console.error('[ai/models] list models error:', err)
      return NextResponse.json(
        { error: t('ai.validateWithProviderFailed') },
        { status: 400 },
      )
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
