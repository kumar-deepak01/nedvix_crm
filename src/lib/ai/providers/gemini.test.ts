import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_PROVIDER_DEFAULT_MODEL, GEMINI_CURATED_MODELS } from '../defaults'

const h = vi.hoisted(() => ({
  createCalls: [] as Record<string, unknown>[],
  listCalls: [] as Record<string, unknown>[],
  createResult: null as unknown,
  createError: null as unknown,
  listItems: [] as Record<string, unknown>[],
  listError: null as unknown,
  clientOptions: null as Record<string, unknown> | null,
}))

vi.mock('@google/genai', () => ({
  GoogleGenAI: class MockGoogleGenAI {
    constructor(opts: Record<string, unknown>) {
      h.clientOptions = opts
    }
    interactions = {
      create: async (params: Record<string, unknown>) => {
        h.createCalls.push(params)
        if (h.createError) throw h.createError
        return h.createResult
      },
    }
    models = {
      list: async (params: Record<string, unknown>) => {
        h.listCalls.push(params)
        if (h.listError) throw h.listError
        const items = h.listItems
        return {
          async *[Symbol.asyncIterator]() {
            for (const item of items) yield item
          },
        }
      },
    }
  },
}))

import { generateGemini, listGeminiModels } from './gemini'

beforeEach(() => {
  h.createCalls = []
  h.listCalls = []
  h.createResult = null
  h.createError = null
  h.listItems = []
  h.listError = null
  h.clientOptions = null
})

describe('Gemini defaults and curated models', () => {
  it('uses gemini-3.5-flash-lite as default and excludes deprecated 2.5 models', () => {
    expect(AI_PROVIDER_DEFAULT_MODEL.gemini).toBe('gemini-3.5-flash-lite')
    expect(GEMINI_CURATED_MODELS.some((m) => m.id === 'gemini-3.5-flash-lite')).toBe(true)
    expect(GEMINI_CURATED_MODELS.some((m) => m.id === 'gemini-2.5-flash')).toBe(false)
  })
})

describe('generateGemini (Interactions API)', () => {
  it('calls interactions.create with system_instruction, merged turns, and normalizes usage', async () => {
    h.createResult = {
      id: 'int_123',
      output_text: 'Hello from Gemini Interactions!',
      usage: {
        total_input_tokens: 25,
        total_output_tokens: 10,
        total_thought_tokens: 5,
        total_tokens: 40,
      },
    }

    const res = await generateGemini({
      apiKey: 'AIza-secret',
      model: 'models/gemini-3.5-flash-lite',
      systemPrompt: 'Be concise.',
      messages: [
        { role: 'assistant', content: 'Welcome!' },
        { role: 'user', content: 'Hi' },
        { role: 'user', content: 'Need help' },
        { role: 'assistant', content: 'Sure' },
        { role: 'user', content: 'Thanks' },
      ],
      timeoutMs: 5000,
    })

    expect(res).toEqual({
      text: 'Hello from Gemini Interactions!',
      usage: { promptTokens: 25, completionTokens: 15, totalTokens: 40 },
    })
    expect(h.clientOptions).toEqual({
      apiKey: 'AIza-secret',
      httpOptions: { timeout: 5000 },
    })
    expect(h.createCalls[0]).toEqual({
      model: 'gemini-3.5-flash-lite',
      system_instruction: 'Be concise.',
      input: [
        { type: 'user_input', content: [{ type: 'text', text: 'Hi\n\nNeed help' }] },
        { type: 'model_output', content: [{ type: 'text', text: 'Sure' }] },
        { type: 'user_input', content: [{ type: 'text', text: 'Thanks' }] },
      ],
      generation_config: { max_output_tokens: 1024 },
      store: false,
      stream: false,
    })
  })

  it('passes a plain string input for a single user message', async () => {
    h.createResult = {
      id: 'int_124',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: 'OK' }] }],
      usage: { total_input_tokens: 5, total_output_tokens: 1, total_tokens: 6 },
    }

    const res = await generateGemini({
      apiKey: 'AIza-secret',
      model: 'gemini-3.5-flash-lite',
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'ping' }],
      timeoutMs: 5000,
    })

    expect(res.text).toBe('OK')
    expect(h.createCalls[0].input).toBe('ping')
  })

  it('maps HTTP 400 API_KEY_INVALID to invalid_key (401)', async () => {
    h.createError = {
      status: 400,
      error: {
        code: 400,
        message: 'API key not valid. Please pass a valid API key.',
        status: 'INVALID_ARGUMENT',
        details: [{ reason: 'API_KEY_INVALID' }],
      },
    }

    await expect(
      generateGemini({
        apiKey: 'bad-key',
        model: 'gemini-3.5-flash-lite',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'invalid_key', status: 401 })
  })

  it('maps HTTP 429 / RESOURCE_EXHAUSTED to rate_limited', async () => {
    h.createError = {
      status: 429,
      error: {
        code: 429,
        message: 'Quota exceeded',
        status: 'RESOURCE_EXHAUSTED',
      },
    }

    await expect(
      generateGemini({
        apiKey: 'AIza-secret',
        model: 'gemini-3.5-flash-lite',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'rate_limited', status: 502 })
  })

  it('maps HTTP 404 to unsupported_model', async () => {
    h.createError = {
      status: 404,
      message: 'models/gemini-unknown is not found',
    }

    await expect(
      generateGemini({
        apiKey: 'AIza-secret',
        model: 'gemini-unknown',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'unsupported_model', status: 502 })
  })

  it('throws empty_response when interaction returns no text', async () => {
    h.createResult = {
      id: 'int_empty',
      status: 'failed',
      errors: [{ message: 'Safety filter triggered' }],
    }

    await expect(
      generateGemini({
        apiKey: 'AIza-secret',
        model: 'gemini-3.5-flash-lite',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'empty_response' })
  })

  it('maps APIConnectionTimeoutError to timeout (504)', async () => {
    h.createError = { name: 'APIConnectionTimeoutError', message: 'Request timed out' }

    await expect(
      generateGemini({
        apiKey: 'AIza-secret',
        model: 'gemini-3.5-flash-lite',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'timeout', status: 504 })
  })
})

describe('listGeminiModels', () => {
  it('filters to Gemini text-generation models and strips models/ prefix', async () => {
    h.listItems = [
      {
        name: 'models/gemini-3.5-flash-lite',
        displayName: 'Gemini 3.5 Flash-Lite',
        supportedActions: ['generateContent', 'createInteraction'],
      },
      {
        name: 'models/gemini-3.5-flash',
        displayName: 'Gemini 3.5 Flash',
        supportedActions: ['generateContent'],
      },
      {
        name: 'models/gemini-embedding-001',
        displayName: 'Gemini Embedding 001',
        supportedActions: ['embedContent'],
      },
      {
        name: 'models/imagen-3.0-generate-002',
        displayName: 'Imagen 3',
        supportedActions: ['predict'],
      },
      {
        name: 'models/gemini-3.8-flash-tts',
        displayName: 'Gemini 3.8 Flash TTS',
        supportedActions: ['generateContent'],
      },
    ]

    const models = await listGeminiModels('AIza-secret', 5000)
    expect(models).toEqual([
      { id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite' },
      { id: 'gemini-3.5-flash', displayName: 'Gemini 3.5 Flash' },
    ])
    expect(h.listCalls[0]).toEqual({ config: { pageSize: 100 } })
  })
})
