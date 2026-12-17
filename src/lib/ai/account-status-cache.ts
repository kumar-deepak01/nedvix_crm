export interface AiAccountStatus {
  autoReplyOn: boolean
}

export interface AiAccountConfigSummary {
  configured: boolean
  isActive: boolean
  autoReplyEnabled: boolean
  autoReplyOn: boolean
  maxPerConversation: number
  locked: boolean
}

export const AI_ACCOUNT_STATUS_TTL_MS = 30_000

const statusCache = new Map<string, { status: AiAccountStatus; expiresAt: number }>()
const summaryCache = new Map<string, { summary: AiAccountConfigSummary; expiresAt: number }>()

export function invalidateAiAccountStatus(accountId?: string): void {
  if (accountId) {
    statusCache.delete(accountId)
    summaryCache.delete(accountId)
  } else {
    statusCache.clear()
    summaryCache.clear()
  }
}

export async function fetchAiAccountStatus(
  accountId: string,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<AiAccountStatus> {
  const cached = statusCache.get(accountId)
  if (cached && cached.expiresAt > now()) return cached.status
  try {
    const res = await fetchImpl('/api/ai/config', { cache: 'no-store' })
    if (!res.ok) return { autoReplyOn: false }
    const j = await res.json()
    const status = {
      autoReplyOn: !!(j?.configured && j?.is_active && j?.auto_reply_enabled),
    }
    statusCache.set(accountId, { status, expiresAt: now() + AI_ACCOUNT_STATUS_TTL_MS })
    return status
  } catch {
    return { autoReplyOn: false }
  }
}

export async function fetchAiAccountConfigSummary(
  accountId: string,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<AiAccountConfigSummary> {
  const cached = summaryCache.get(accountId)
  if (cached && cached.expiresAt > now()) return cached.summary

  try {
    const res = await fetchImpl('/api/ai/config', { cache: 'no-store' })
    const j = await res.json().catch(() => null)
    if (!res.ok) {
      return {
        configured: false,
        isActive: false,
        autoReplyEnabled: false,
        autoReplyOn: false,
        maxPerConversation: 3,
        locked: res.status === 403 && j?.code === 'FEATURE_LOCKED',
      }
    }
    const configured = Boolean(j?.configured)
    const isActive = Boolean(j?.is_active)
    const autoReplyEnabled = Boolean(j?.auto_reply_enabled)
    const summary: AiAccountConfigSummary = {
      configured,
      isActive,
      autoReplyEnabled,
      autoReplyOn: configured && isActive && autoReplyEnabled,
      maxPerConversation: Number(j?.auto_reply_max_per_conversation ?? 3),
      locked: false,
    }
    summaryCache.set(accountId, { summary, expiresAt: now() + AI_ACCOUNT_STATUS_TTL_MS })
    return summary
  } catch {
    return {
      configured: false,
      isActive: false,
      autoReplyEnabled: false,
      autoReplyOn: false,
      maxPerConversation: 3,
      locked: false,
    }
  }
}
