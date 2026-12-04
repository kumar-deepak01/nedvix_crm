import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateGemini, listGeminiModels } from './gemini'

function okResponse(json: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => json,
  } as unknown as Response
}

function errResponse(status: number, json: unknown): Response {
  return {
    ok: false,
    status,
    json: async () => json,
  } as unknown as Response
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => vi.unstubAllGlobals())

describe('generateGemini', () => {
  it('calls generateContent with x-goog-api-key header and normalizes usage', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        candidates: [
          {
            content: {
              parts: [
                { text: 'internal reasoning', thought: true },
                { text: 'Hello from Gemini!' },
              ],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 25,
          candidatesTokenCount: 10,
          thoughtsTokenCount: 5,
          totalTokenCount: 40,
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await generateGemini({
      apiKey: 'AIza-secret',
      model: 'gemini-2.5-flash',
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
      text: 'Hello from Gemini!',
      usage: { promptTokens: 25, completionTokens: 15, totalTokens: 40 },
    })

    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    )
    expect(url).not.toContain('AIza-secret')
    expect(opts.headers['x-goog-api-key']).toBe('AIza-secret')

    const body = JSON.parse(opts.body)
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'Be concise.' }] })
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'Hi\n\nNeed help' }] },
      { role: 'model', parts: [{ text: 'Sure' }] },
      { role: 'user', parts: [{ text: 'Thanks' }] },
    ])
  })

  it('maps HTTP 400 API_KEY_INVALID to invalid_key (401)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        errResponse(400, {
          error: {
            code: 400,
            message: 'API key not valid. Please pass a valid API key.',
            status: 'INVALID_ARGUMENT',
            details: [{ reason: 'API_KEY_INVALID' }],
          },
        }),
      ),
    )

    await expect(
      generateGemini({
        apiKey: 'bad-key',
        model: 'gemini-2.5-flash',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'invalid_key', status: 401 })
  })

  it('maps HTTP 429 / RESOURCE_EXHAUSTED to rate_limited', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        errResponse(429, {
          error: {
            code: 429,
            message: 'Quota exceeded',
            status: 'RESOURCE_EXHAUSTED',
          },
        }),
      ),
    )

    await expect(
      generateGemini({
        apiKey: 'AIza-secret',
        model: 'gemini-2.5-flash',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'rate_limited', status: 502 })
  })

  it('maps HTTP 404 to unsupported_model', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        errResponse(404, {
          error: {
            code: 404,
            message: 'models/gemini-unknown is not found',
            status: 'NOT_FOUND',
          },
        }),
      ),
    )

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

  it('throws empty_response when candidates are blocked or empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        okResponse({
          candidates: [{ finishReason: 'SAFETY' }],
        }),
      ),
    )

    await expect(
      generateGemini({
        apiKey: 'AIza-secret',
        model: 'gemini-2.5-flash',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'empty_response' })
  })

  it('maps TimeoutError to timeout (504)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')),
    )

    await expect(
      generateGemini({
        apiKey: 'AIza-secret',
        model: 'gemini-2.5-flash',
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ code: 'timeout', status: 504 })
  })
})

describe('listGeminiModels', () => {
  it('filters to Gemini generateContent models and strips models/ prefix', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        models: [
          {
            name: 'models/gemini-2.5-flash',
            displayName: 'Gemini 2.5 Flash',
            supportedGenerationMethods: ['generateContent', 'countTokens'],
          },
          {
            name: 'models/gemini-2.5-pro',
            displayName: 'Gemini 2.5 Pro',
            supportedGenerationMethods: ['generateContent'],
          },
          {
            name: 'models/gemini-embedding-001',
            displayName: 'Gemini Embedding 001',
            supportedGenerationMethods: ['embedContent'],
          },
          {
            name: 'models/imagen-3.0-generate-002',
            displayName: 'Imagen 3',
            supportedGenerationMethods: ['predict'],
          },
          {
            name: 'models/gemini-2.5-flash-preview-tts',
            displayName: 'Gemini 2.5 Flash TTS',
            supportedGenerationMethods: ['generateContent'],
          },
        ],
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const models = await listGeminiModels('AIza-secret', 5000)
    expect(models).toEqual([
      { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
    ])
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100')
    expect(opts.headers['x-goog-api-key']).toBe('AIza-secret')
  })
})
