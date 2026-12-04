import { AiError, type ChatMessage, type ProviderResult } from '../types'
import {
  GEMINI_CURATED_MODELS,
  MAX_OUTPUT_TOKENS,
  type GeminiModelOption,
} from '../defaults'
import {
  mergeConsecutive,
  normalizeUsage,
  toNetworkError,
  type ProviderArgs,
} from './shared'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta'

export { GEMINI_CURATED_MODELS, type GeminiModelOption }

interface GeminiPart {
  text?: string
  thought?: boolean
}

interface GeminiResponse {
  candidates?: {
    content?: { parts?: GeminiPart[] }
    finishReason?: string
  }[]
  promptFeedback?: {
    blockReason?: string
  }
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    thoughtsTokenCount?: number
    totalTokenCount?: number
  }
}

interface GeminiModelsResponse {
  models?: {
    name?: string
    displayName?: string
    supportedGenerationMethods?: string[]
  }[]
}

interface GeminiErrorBody {
  error?: {
    code?: number
    message?: string
    status?: string
    details?: { reason?: string }[]
  }
}

function normalizeGeminiModelId(model: string): string {
  return model.trim().replace(/^models\//, '')
}

/**
 * Gemini's `generateContent` expects `user` / `model` roles and works
 * best when the conversation starts with a `user` turn. Merge
 * consecutive same-role turns and drop any leading assistant turns.
 */
function toGeminiContents(
  messages: ChatMessage[],
): { role: 'user' | 'model'; parts: { text: string }[] }[] {
  const merged = mergeConsecutive(messages)
  while (merged.length > 0 && merged[0].role === 'assistant') {
    merged.shift()
  }
  if (merged.length === 0) {
    return [
      {
        role: 'user',
        parts: [{ text: '(The customer has not sent a message yet.)' }],
      },
    ]
  }
  return merged.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }))
}

async function geminiHttpError(res: Response): Promise<AiError> {
  let detail = ''
  let errorStatus = ''
  let reasons: string[] = []

  try {
    const body = (await res.json()) as GeminiErrorBody
    detail = body?.error?.message ?? ''
    errorStatus = body?.error?.status ?? ''
    reasons = (body?.error?.details ?? [])
      .map((d) => d.reason)
      .filter((r): r is string => typeof r === 'string')
  } catch {
    // Non-JSON error body — fall back to the HTTP status line.
  }

  const { status } = res
  const isInvalidKey =
    status === 401 ||
    status === 403 ||
    reasons.includes('API_KEY_INVALID') ||
    /api key not valid|api_key_invalid|invalid api key/i.test(detail)

  if (isInvalidKey) {
    const base = t('ai.invalidKey', { provider: 'Google Gemini' })
    return new AiError(detail ? `${base}: ${detail}` : base, {
      code: 'invalid_key',
      status: 401,
    })
  }

  if (status === 429 || errorStatus === 'RESOURCE_EXHAUSTED') {
    const base = t('ai.rateLimited', { provider: 'Google Gemini' })
    return new AiError(detail ? `${base}: ${detail}` : base, {
      code: 'rate_limited',
      status: 502,
    })
  }

  if (status === 404 || errorStatus === 'NOT_FOUND') {
    const base = t('ai.apiError', {
      provider: 'Google Gemini',
      status: String(status),
    })
    return new AiError(detail ? `${base}: ${detail}` : base, {
      code: 'unsupported_model',
      status: 502,
    })
  }

  const base = t('ai.apiError', {
    provider: 'Google Gemini',
    status: String(status),
  })
  return new AiError(detail ? `${base}: ${detail}` : base, {
    code: 'provider_error',
    status: 502,
  })
}

/**
 * Call Google's official Gemini `generateContent` endpoint using the
 * account's own API key (sent via `x-goog-api-key` header, never in URLs).
 */
export async function generateGemini(args: ProviderArgs): Promise<ProviderResult> {
  const { apiKey, model, systemPrompt, messages, timeoutMs } = args
  const modelId = normalizeGeminiModelId(model)
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(modelId)}:generateContent`

  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents: toGeminiContents(messages),
        generationConfig: {
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw toNetworkError(err)
  }

  if (!res.ok) {
    throw await geminiHttpError(res)
  }

  const data = (await res.json().catch(() => null)) as GeminiResponse | null
  const parts = data?.candidates?.[0]?.content?.parts ?? []
  const text = parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
    .trim()

  if (!text) {
    const blockReason = data?.promptFeedback?.blockReason
    const finishReason = data?.candidates?.[0]?.finishReason
    const reason = blockReason || finishReason
    const base = t('ai.emptyResponse', { provider: 'Google Gemini' })
    throw new AiError(reason ? `${base} (${reason})` : base, {
      code: 'empty_response',
    })
  }

  const candidatesTokens = data?.usageMetadata?.candidatesTokenCount
  const thoughtsTokens = data?.usageMetadata?.thoughtsTokenCount
  const completion =
    typeof candidatesTokens === 'number' || typeof thoughtsTokens === 'number'
      ? (typeof candidatesTokens === 'number' ? candidatesTokens : 0) +
        (typeof thoughtsTokens === 'number' ? thoughtsTokens : 0)
      : undefined

  const usage = normalizeUsage({
    prompt: data?.usageMetadata?.promptTokenCount,
    completion,
    total: data?.usageMetadata?.totalTokenCount,
  })

  return { text, usage }
}

/**
 * Fetch available Gemini chat/text models from Google's official
 * `models` endpoint using the caller's API key.
 */
export async function listGeminiModels(
  apiKey: string,
  timeoutMs: number,
): Promise<GeminiModelOption[]> {
  let res: Response
  try {
    res = await fetch(`${GEMINI_API_BASE}/models?pageSize=100`, {
      method: 'GET',
      headers: {
        'x-goog-api-key': apiKey,
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw toNetworkError(err)
  }

  if (!res.ok) {
    throw await geminiHttpError(res)
  }

  const data = (await res.json().catch(() => null)) as GeminiModelsResponse | null
  const models = data?.models ?? []

  const filtered: GeminiModelOption[] = []
  for (const m of models) {
    if (!m.name || !m.name.startsWith('models/gemini-')) continue
    if (!m.supportedGenerationMethods?.includes('generateContent')) continue
    const id = normalizeGeminiModelId(m.name)
    if (/(embedding|imagen|veo|aqa|tts)/i.test(id)) continue
    filtered.push({
      id,
      displayName: m.displayName?.trim() || id,
    })
  }

  return filtered
}
