import { GoogleGenAI } from '@google/genai'
import { AiError, type ChatMessage, type ProviderResult } from '../types'
import type { InMemoryAudio } from '../audio'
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

export { GEMINI_CURATED_MODELS, type GeminiModelOption }

type InteractionPart =
  | { type: 'text'; text: string }
  | { type: 'audio'; data: string; mime_type: string }

type InteractionTurn =
  | { type: 'user_input'; content: InteractionPart[] }
  | { type: 'model_output'; content: { type: 'text'; text: string }[] }

const VOICE_MESSAGE_INSTRUCTION =
  'The customer sent this WhatsApp voice message. Listen carefully (it may be in Hindi, English, Hinglish, or another language) and reply naturally in text in the same language following all instructions. If the audio is unclear, noisy, or inaudible, politely ask the customer to repeat or clarify in text instead of guessing.'

function normalizeGeminiModelId(model: string): string {
  return model.trim().replace(/^models\//, '')
}

/**
 * Build the `input` payload for Gemini's Interactions API.
 * Merges consecutive same-role turns and drops any leading assistant
 * turns so the conversation starts with the customer.
 */
function toInteractionInput(
  messages: ChatMessage[],
  inboundAudio?: InMemoryAudio,
): string | InteractionTurn[] {
  const merged = mergeConsecutive(messages)
  while (merged.length > 0 && merged[0].role === 'assistant') {
    merged.shift()
  }

  if (inboundAudio) {
    const turns: InteractionTurn[] = merged.map((m) => ({
      type: m.role === 'assistant' ? 'model_output' : 'user_input',
      content: [{ type: 'text', text: m.content }],
    }))
    turns.push({
      type: 'user_input',
      content: [
        { type: 'text', text: VOICE_MESSAGE_INSTRUCTION },
        {
          type: 'audio',
          data: inboundAudio.base64,
          mime_type: inboundAudio.mimeType,
        },
      ],
    })
    return turns
  }

  if (merged.length === 0) {
    return '(The customer has not sent a message yet.)'
  }
  if (merged.length === 1 && merged[0].role === 'user') {
    return merged[0].content
  }
  return merged.map((m) => ({
    type: m.role === 'assistant' ? 'model_output' : 'user_input',
    content: [{ type: 'text', text: m.content }],
  }))
}

interface SdkErrorShape {
  status?: number
  name?: string
  message?: string
  error?: {
    code?: number
    message?: string
    status?: string
    details?: { reason?: string }[]
  }
}

function toGeminiAiError(err: unknown): AiError {
  if (err instanceof AiError) return err

  const e = (err && typeof err === 'object' ? err : {}) as SdkErrorShape
  if (
    e.name === 'APIConnectionTimeoutError' ||
    (err instanceof DOMException && err.name === 'TimeoutError')
  ) {
    return new AiError(t('ai.timeout'), { code: 'timeout', status: 504 })
  }
  if (e.name === 'APIConnectionError' && e.status === undefined) {
    return toNetworkError(err)
  }

  const status = typeof e.status === 'number' ? e.status : undefined
  const detail = e.error?.message || e.message || ''
  const errorStatus = e.error?.status || ''
  const reasons = (e.error?.details ?? [])
    .map((d) => d.reason)
    .filter((r): r is string => typeof r === 'string')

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
      status: String(status ?? 404),
    })
    return new AiError(detail ? `${base}: ${detail}` : base, {
      code: 'unsupported_model',
      status: 502,
    })
  }

  if (status !== undefined) {
    const base = t('ai.apiError', {
      provider: 'Google Gemini',
      status: String(status),
    })
    return new AiError(detail ? `${base}: ${detail}` : base, {
      code: 'provider_error',
      status: 502,
    })
  }

  return toNetworkError(err)
}

/**
 * Call Google's official Gemini Interactions API via `@google/genai`
 * using the account's own API key.
 */
export async function generateGemini(args: ProviderArgs): Promise<ProviderResult> {
  const { apiKey, model, systemPrompt, messages, timeoutMs, inboundAudio } = args
  const modelId = normalizeGeminiModelId(model)

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: timeoutMs },
  })

  let interaction: Awaited<ReturnType<typeof ai.interactions.create>>
  try {
    interaction = await ai.interactions.create({
      model: modelId,
      system_instruction: systemPrompt,
      input: toInteractionInput(messages, inboundAudio),
      generation_config: {
        max_output_tokens: MAX_OUTPUT_TOKENS,
      },
      store: false,
      stream: false,
    })
  } catch (err) {
    throw toGeminiAiError(err)
  }

  const outputText =
    typeof interaction.output_text === 'string'
      ? interaction.output_text.trim()
      : ''

  const stepText = (interaction.steps ?? [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content ?? [])
    .filter(
      (c): c is { type: 'text'; text: string } =>
        c.type === 'text' && typeof c.text === 'string',
    )
    .map((c) => c.text)
    .join('')
    .trim()

  const fallbackText = outputText || stepText

  if (!fallbackText) {
    const errMsg = interaction.errors?.[0]?.message
    const reason = errMsg || interaction.status
    const base = t('ai.emptyResponse', { provider: 'Google Gemini' })
    throw new AiError(reason ? `${base} (${reason})` : base, {
      code: 'empty_response',
    })
  }

  const outTokens = interaction.usage?.total_output_tokens
  const thoughtTokens = interaction.usage?.total_thought_tokens
  const completion =
    typeof outTokens === 'number' || typeof thoughtTokens === 'number'
      ? (typeof outTokens === 'number' ? outTokens : 0) +
        (typeof thoughtTokens === 'number' ? thoughtTokens : 0)
      : undefined

  const usage = normalizeUsage({
    prompt: interaction.usage?.total_input_tokens,
    completion,
    total: interaction.usage?.total_tokens,
  })

  return { text: fallbackText, usage }
}

/**
 * Fetch available Gemini text-generation models via `@google/genai`
 * using the caller's API key.
 */
export async function listGeminiModels(
  apiKey: string,
  timeoutMs: number,
): Promise<GeminiModelOption[]> {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: timeoutMs },
  })

  try {
    const pager = await ai.models.list({ config: { pageSize: 100 } })
    const filtered: GeminiModelOption[] = []
    for await (const m of pager) {
      if (!m.name || !m.name.startsWith('models/gemini-')) continue
      const actions = m.supportedActions
      if (
        Array.isArray(actions) &&
        actions.length > 0 &&
        !actions.includes('generateContent') &&
        !actions.includes('createInteraction')
      ) {
        continue
      }
      const id = normalizeGeminiModelId(m.name)
      if (
        /(embedding|imagen|veo|aqa|tts|lyria|robotics|transcribe|-image)/i.test(
          id,
        )
      ) {
        continue
      }
      filtered.push({
        id,
        displayName: m.displayName?.trim() || id,
      })
    }
    return filtered
  } catch (err) {
    throw toGeminiAiError(err)
  }
}
