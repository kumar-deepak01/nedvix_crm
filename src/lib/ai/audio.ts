import { downloadMedia, getMediaUrl } from '@/lib/whatsapp/meta-api'
import type { AiProvider } from './types'

export const MAX_INBOUND_AUDIO_BYTES = 10 * 1024 * 1024 // 10 MB
const AUDIO_FETCH_TIMEOUT_MS = 10_000

const SUPPORTED_AUDIO_MIME_TYPES = new Set([
  'audio/ogg',
  'audio/opus',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/aac',
  'audio/wav',
  'audio/webm',
  'audio/flac',
  'audio/aiff',
])

const MIME_ALIASES: Record<string, string> = {
  'audio/x-wav': 'audio/wav',
  'audio/x-m4a': 'audio/m4a',
  'audio/m4a': 'audio/m4a',
  'audio/mp4': 'audio/mp4',
  'audio/oga': 'audio/ogg',
}

export interface InboundAudioPayload {
  mediaId: string
  mimeType: string
  mediaUrl?: string | null
  preloadedBuffer?: Buffer
  preloadedMimeType?: string
}

export interface InMemoryAudio {
  base64: string
  mimeType: string
}

/**
 * Only Gemini currently supports native multimodal audio understanding
 * in this CRM without adding external transcription APIs.
 */
export function supportsAudioUnderstanding(provider: AiProvider): boolean {
  return provider === 'gemini'
}

/**
 * Normalize a WhatsApp audio MIME type (e.g. "audio/ogg; codecs=opus")
 * and verify it is in the supported audio format set.
 */
export function normalizeAudioMimeType(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const base = raw.split(';')[0]?.trim().toLowerCase()
  if (!base) return null
  const canonical = MIME_ALIASES[base] ?? base
  return SUPPORTED_AUDIO_MIME_TYPES.has(canonical) ? canonical : null
}

/**
 * Fetch incoming WhatsApp audio bytes temporarily into memory without
 * writing transcripts or extra audio copies to disk/storage/DB.
 */
export async function fetchInboundAudioInMemory(args: {
  mediaId: string
  mimeType: string
  mediaUrl?: string | null
  accessToken: string
  preloadedBuffer?: Buffer
  preloadedMimeType?: string
}): Promise<InMemoryAudio | null> {
  const normalizedMime = normalizeAudioMimeType(
    args.preloadedMimeType ?? args.mimeType,
  )
  if (!normalizedMime) {
    console.warn('[ai audio] unsupported audio mime type:', args.mimeType)
    return null
  }

  if (
    args.preloadedBuffer &&
    args.preloadedBuffer.byteLength > 0 &&
    args.preloadedBuffer.byteLength <= MAX_INBOUND_AUDIO_BYTES
  ) {
    return {
      base64: args.preloadedBuffer.toString('base64'),
      mimeType: normalizedMime,
    }
  }

  let buffer: Buffer | null = null

  // Prefer the already-mirrored durable URL when available to avoid an
  // extra Meta getMediaUrl round-trip; fall back to Meta Media API.
  if (args.mediaUrl && /^https?:\/\//i.test(args.mediaUrl)) {
    try {
      const res = await fetch(args.mediaUrl, {
        signal: AbortSignal.timeout(AUDIO_FETCH_TIMEOUT_MS),
      })
      if (res.ok) {
        const contentLen = Number(res.headers.get('content-length') ?? '0')
        if (contentLen > MAX_INBOUND_AUDIO_BYTES) {
          console.warn('[ai audio] audio exceeds max size:', contentLen)
          return null
        }
        buffer = Buffer.from(await res.arrayBuffer())
      }
    } catch {
      // Fall through to Meta download
    }
  }

  if (!buffer) {
    try {
      const info = await getMediaUrl({
        mediaId: args.mediaId,
        accessToken: args.accessToken,
      })
      if (info.fileSize && info.fileSize > MAX_INBOUND_AUDIO_BYTES) {
        console.warn('[ai audio] Meta audio exceeds max size:', info.fileSize)
        return null
      }
      const downloaded = await downloadMedia({
        downloadUrl: info.url,
        accessToken: args.accessToken,
      })
      buffer = downloaded.buffer
    } catch (err) {
      console.warn(
        '[ai audio] failed to download audio:',
        err instanceof Error ? err.message : err,
      )
      return null
    }
  }

  if (!buffer || buffer.byteLength === 0) return null
  if (buffer.byteLength > MAX_INBOUND_AUDIO_BYTES) {
    console.warn('[ai audio] downloaded audio exceeds max size:', buffer.byteLength)
    return null
  }

  return {
    base64: buffer.toString('base64'),
    mimeType: normalizedMime,
  }
}
