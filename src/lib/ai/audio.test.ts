import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  fetchInboundAudioInMemory,
  MAX_INBOUND_AUDIO_BYTES,
  normalizeAudioMimeType,
  supportsAudioUnderstanding,
} from './audio'

const metaMocks = vi.hoisted(() => ({
  getMediaUrl: vi.fn(),
  downloadMedia: vi.fn(),
}))

vi.mock('@/lib/whatsapp/meta-api', () => ({
  getMediaUrl: metaMocks.getMediaUrl,
  downloadMedia: metaMocks.downloadMedia,
}))

const genaiMocks = vi.hoisted(() => ({
  createInteraction: vi.fn(),
}))

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    interactions = {
      create: genaiMocks.createInteraction,
    }
  },
}))

import { generateGemini } from './providers/gemini'

describe('WhatsApp inbound audio helpers', () => {
  const origFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = origFetch
    vi.clearAllMocks()
  })

  it('normalizes supported WhatsApp audio MIME types and rejects unsupported ones', () => {
    expect(normalizeAudioMimeType('audio/ogg; codecs=opus')).toBe('audio/ogg')
    expect(normalizeAudioMimeType('audio/opus')).toBe('audio/opus')
    expect(normalizeAudioMimeType('audio/mpeg')).toBe('audio/mpeg')
    expect(normalizeAudioMimeType('audio/x-wav')).toBe('audio/wav')
    expect(normalizeAudioMimeType('audio/mp4')).toBe('audio/mp4')
    expect(normalizeAudioMimeType('audio/amr')).toBeNull()
    expect(normalizeAudioMimeType('')).toBeNull()
  })

  it('only enables audio understanding for Gemini', () => {
    expect(supportsAudioUnderstanding('gemini')).toBe(true)
    expect(supportsAudioUnderstanding('openai')).toBe(false)
    expect(supportsAudioUnderstanding('anthropic')).toBe(false)
    expect(supportsAudioUnderstanding('openai_compatible')).toBe(false)
  })

  it('loads mirrored HTTPS audio into memory without calling Meta getMediaUrl', async () => {
    const sample = Buffer.from('ogg-audio-bytes')
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-length': String(sample.byteLength) }),
      arrayBuffer: async () => sample.buffer.slice(sample.byteOffset, sample.byteOffset + sample.byteLength),
    }) as unknown as typeof fetch

    const res = await fetchInboundAudioInMemory({
      mediaId: 'med-1',
      mimeType: 'audio/ogg; codecs=opus',
      mediaUrl: 'https://cdn.example.com/audio.ogg',
      accessToken: 'tok-1',
    })

    expect(res).toEqual({
      base64: sample.toString('base64'),
      mimeType: 'audio/ogg',
    })
    expect(metaMocks.getMediaUrl).not.toHaveBeenCalled()
  })

  it('falls back to Meta Media API when mediaUrl is relative and enforces size limit', async () => {
    const sample = Buffer.from('meta-audio')
    metaMocks.getMediaUrl.mockResolvedValue({
      url: 'https://lookaside.fbsbx.com/med',
      mimeType: 'audio/ogg',
      fileSize: sample.byteLength,
    })
    metaMocks.downloadMedia.mockResolvedValue({
      buffer: sample,
      contentType: 'audio/ogg',
    })

    const res = await fetchInboundAudioInMemory({
      mediaId: 'med-2',
      mimeType: 'audio/ogg',
      mediaUrl: '/api/whatsapp/media/med-2',
      accessToken: 'tok-2',
    })
    expect(res?.base64).toBe(sample.toString('base64'))

    // Oversized audio is safely rejected
    metaMocks.getMediaUrl.mockResolvedValue({
      url: 'https://lookaside.fbsbx.com/huge',
      mimeType: 'audio/ogg',
      fileSize: MAX_INBOUND_AUDIO_BYTES + 1,
    })
    const oversized = await fetchInboundAudioInMemory({
      mediaId: 'med-3',
      mimeType: 'audio/ogg',
      mediaUrl: null,
      accessToken: 'tok-2',
    })
    expect(oversized).toBeNull()
  })

  it('passes AudioContent to Gemini Interactions API when inboundAudio is provided', async () => {
    genaiMocks.createInteraction.mockResolvedValue({
      output_text: 'Namaste! Main aapki kaise madad kar sakta hoon?',
      usage: { total_input_tokens: 100, total_output_tokens: 20, total_tokens: 120 },
    })

    const result = await generateGemini({
      apiKey: 'gem-key',
      model: 'gemini-3.5-flash-lite',
      systemPrompt: 'Helpful CRM assistant',
      messages: [],
      timeoutMs: 30_000,
      inboundAudio: { base64: 'YWJj', mimeType: 'audio/ogg' },
    })

    expect(result.text).toBe('Namaste! Main aapki kaise madad kar sakta hoon?')
    const callArg = genaiMocks.createInteraction.mock.calls[0][0]
    expect(callArg.store).toBe(false)
    expect(Array.isArray(callArg.input)).toBe(true)
    const lastTurn = callArg.input[callArg.input.length - 1]
    expect(lastTurn.type).toBe('user_input')
    expect(lastTurn.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'text' }),
        expect.objectContaining({
          type: 'audio',
          data: 'YWJj',
          mime_type: 'audio/ogg',
        }),
      ]),
    )
  })
})
