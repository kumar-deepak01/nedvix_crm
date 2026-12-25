import { randomUUID } from 'node:crypto'
import { supabaseAdmin } from './admin-client'
import { isAccountModuleEnabled } from '@/lib/platform/entitlements'
import type { CrmModuleId } from '@/lib/platform/modules'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { buildHandoffSummary } from './handoff'
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import {
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import {
  requireWorkspaceWhatsAppToken,
  WHATSAPP_SEND_NOT_CONFIGURED,
} from '@/lib/whatsapp/require-token'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import type { PerfTracker } from '@/lib/whatsapp/perf'
import type { AiConfig } from './types'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import { formatContactAppointmentsForAi } from '@/lib/calendar/notifications'
import {
  fetchInboundAudioInMemory,
  normalizeAudioMimeType,
  supportsAudioUnderstanding,
  type InboundAudioPayload,
} from './audio'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string
  /** Request-scoped preloaded values from the inbound webhook to avoid
   *  redundant DB queries and decryptions. */
  preloadedConfig?: AiConfig | null
  hasActiveAutoResponders?: boolean
  preloadedWaCreds?: { phoneNumberId: string; accessToken: string } | null
  preloadedContact?: { id: string; phone: string | null; wa_user_id: string | null }
  inboundAudio?: InboundAudioPayload
  perf?: PerfTracker
  /** Request-scoped account lifecycle & locked-modules snapshot bound to accountId. */
  preloadedAccess?: {
    accountId: string
    active: boolean
    lockedModules: ReadonlySet<CrmModuleId>
  }
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
function logAiDiagnostic(
  correlationId: string,
  accountId: string,
  conversationId: string,
  reason:
    | 'ACCOUNT_RESTRICTED_OR_FEATURE_LOCKED'
    | 'AI_CONFIG_NOT_FOUND'
    | 'AI_DISABLED'
    | 'HAS_ACTIVE_AUTO_RESPONDERS'
    | 'CONVERSATION_NOT_FOUND'
    | 'CONVERSATION_ASSIGNED'
    | 'CONVERSATION_PAUSED'
    | 'REPLY_LIMIT_REACHED'
    | 'WHATSAPP_SEND_NOT_CONFIGURED'
    | 'HUMAN_HANDOFF_ACTIVE'
    | 'EMPTY_PROVIDER_RESPONSE'
    | 'NEWER_INBOUND_SUPERSEDED'
    | 'REPLY_SLOT_NOT_CLAIMED'
    | 'PROVIDER_REQUEST_FAILED'
    | 'WHATSAPP_SEND_FAILED'
    | 'AI_REPLY_SENT',
  extra?: Record<string, unknown>,
) {
  const payload = {
    correlationId,
    accountId,
    conversationId,
    reason,
    ...(extra ?? {}),
  }
  if (
    reason === 'PROVIDER_REQUEST_FAILED' ||
    reason === 'WHATSAPP_SEND_FAILED' ||
    reason === 'EMPTY_PROVIDER_RESPONSE'
  ) {
    console.error('[ai-auto-reply]', JSON.stringify(payload))
  } else {
    console.info('[ai-auto-reply]', JSON.stringify(payload))
  }
}

export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
    preloadedConfig,
    hasActiveAutoResponders,
    preloadedWaCreds,
    preloadedContact,
    inboundAudio,
    perf,
    preloadedAccess,
  } = args

  const correlationId = inboundMessageId ?? randomUUID().slice(0, 8)

  try {
    const db = supabaseAdmin()
    let typingPromise: Promise<void> = Promise.resolve()

    try {
      // Run entitlement check, independent eligibility checks & conversation history fetch in
      // parallel instead of sequential round-trips.
    const [moduleEnabled, config, hasAutoResponders, convRes, waCreds, messages] =
      await (perf
        ? perf.measure('ai.eligibility_and_context', () =>
            Promise.all([
              preloadedAccess !== undefined &&
              preloadedAccess.accountId === accountId
                ? Promise.resolve(
                    preloadedAccess.active &&
                      !preloadedAccess.lockedModules.has('agents'),
                  )
                : isAccountModuleEnabled(accountId, 'agents'),
              preloadedConfig !== undefined
                ? Promise.resolve(preloadedConfig)
                : loadAiConfig(db, accountId),
              hasActiveAutoResponders !== undefined
                ? Promise.resolve(hasActiveAutoResponders)
                : db
                    .from('automations')
                    .select('id')
                    .eq('account_id', accountId)
                    .eq('is_active', true)
                    .in('trigger_type', ['new_message_received', 'keyword_match'])
                    .limit(1)
                    .then(({ data }) => Boolean(data && data.length > 0)),
              db
                .from('conversations')
                .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
                .eq('id', conversationId)
                .maybeSingle(),
              preloadedWaCreds !== undefined
                ? Promise.resolve(preloadedWaCreds)
                : requireWorkspaceWhatsAppToken(accountId, db, {
                    requirePhoneNumberId: true,
                  }),
              buildConversationContext(db, conversationId),
            ]),
          )
        : Promise.all([
            preloadedAccess !== undefined &&
            preloadedAccess.accountId === accountId
              ? Promise.resolve(
                  preloadedAccess.active &&
                    !preloadedAccess.lockedModules.has('agents'),
                )
              : isAccountModuleEnabled(accountId, 'agents'),
            preloadedConfig !== undefined
              ? Promise.resolve(preloadedConfig)
              : loadAiConfig(db, accountId),
            hasActiveAutoResponders !== undefined
              ? Promise.resolve(hasActiveAutoResponders)
              : db
                  .from('automations')
                  .select('id')
                  .eq('account_id', accountId)
                  .eq('is_active', true)
                  .in('trigger_type', ['new_message_received', 'keyword_match'])
                  .limit(1)
                  .then(({ data }) => Boolean(data && data.length > 0)),
            db
              .from('conversations')
              .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
              .eq('id', conversationId)
              .maybeSingle(),
            preloadedWaCreds !== undefined
              ? Promise.resolve(preloadedWaCreds)
              : requireWorkspaceWhatsAppToken(accountId, db, {
                  requirePhoneNumberId: true,
                }),
            buildConversationContext(db, conversationId),
          ]))

    if (!moduleEnabled) {
      logAiDiagnostic(
        correlationId,
        accountId,
        conversationId,
        'ACCOUNT_RESTRICTED_OR_FEATURE_LOCKED',
      )
      return
    }

    if (!config) {
      logAiDiagnostic(correlationId, accountId, conversationId, 'AI_CONFIG_NOT_FOUND')
      return
    }
    if (!config.autoReplyEnabled) {
      logAiDiagnostic(correlationId, accountId, conversationId, 'AI_DISABLED')
      return
    }
    if (hasAutoResponders) {
      logAiDiagnostic(correlationId, accountId, conversationId, 'HAS_ACTIVE_AUTO_RESPONDERS')
      return
    }

    const { data: conv, error: convErr } = convRes
    if (convErr || !conv) {
      logAiDiagnostic(correlationId, accountId, conversationId, 'CONVERSATION_NOT_FOUND')
      return
    }
    if (conv.ai_autoreply_disabled) {
      logAiDiagnostic(correlationId, accountId, conversationId, 'CONVERSATION_PAUSED')
      return // handed off / turned off here
    }
    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound).
    if (conv.ai_reply_count >= config.autoReplyMaxPerConversation) {
      logAiDiagnostic(correlationId, accountId, conversationId, 'REPLY_LIMIT_REACHED', {
        replyCount: conv.ai_reply_count,
        maxReplies: config.autoReplyMaxPerConversation,
      })
      return
    }

    // Skip before spending LLM tokens or consuming a reply-cap slot when
    // the workspace is in receive-only mode (no access token).
    if (!waCreds) {
      console.warn(`[ai auto-reply] skipped: ${WHATSAPP_SEND_NOT_CONFIGURED}`)
      logAiDiagnostic(correlationId, accountId, conversationId, 'WHATSAPP_SEND_NOT_CONFIGURED')
      return
    }

    if (!inboundAudio && messages.length === 0) return

    if (inboundAudio) {
      if (!supportsAudioUnderstanding(config.provider)) {
        console.warn(
          `[ai auto-reply] skipped audio: provider ${config.provider} does not support audio understanding`,
        )
        return
      }
      if (!normalizeAudioMimeType(inboundAudio.mimeType)) {
        console.warn(
          `[ai auto-reply] skipped unsupported audio format: ${inboundAudio.mimeType}`,
        )
        return
      }
    }

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      return
    }

    // Every gate has passed — we're committed to attempting a reply, so
    // start the typing indicator concurrently without blocking context
    // preparation or AI generation; awaited in `finally` before exit.
    typingPromise = inboundMessageId
      ? showTypingIndicator(
          db,
          accountId,
          inboundMessageId,
          preloadedWaCreds ?? undefined,
          perf,
        )
      : Promise.resolve()

    const latestText = latestUserMessage(messages)
    const knowledgePromise = (
      latestText.trim()
        ? perf
          ? perf.measure('ai.knowledge', () =>
              retrieveKnowledge(db, accountId, config, latestText),
            )
          : retrieveKnowledge(db, accountId, config, latestText)
        : Promise.resolve([] as string[])
    ).catch((err) => {
      console.warn('[ai auto-reply] knowledge retrieval failed (continuing):', err)
      return [] as string[]
    })

    const appointmentPromise = (
      perf
        ? perf.measure('ai.calendar_appointments', () =>
            formatContactAppointmentsForAi(db, accountId, contactId),
          )
        : formatContactAppointmentsForAi(db, accountId, contactId)
    ).catch(() => null)

    const audioPromise = inboundAudio
      ? (perf
          ? perf.measure(
              'ai.audio_fetch',
              () =>
                fetchInboundAudioInMemory({
                  mediaId: inboundAudio.mediaId,
                  mimeType: inboundAudio.mimeType,
                  mediaUrl: inboundAudio.mediaUrl,
                  accessToken: waCreds.accessToken,
                  preloadedBuffer: inboundAudio.preloadedBuffer,
                  preloadedMimeType: inboundAudio.preloadedMimeType,
                }),
              { reusedBuffer: Boolean(inboundAudio.preloadedBuffer) },
            )
          : fetchInboundAudioInMemory({
              mediaId: inboundAudio.mediaId,
              mimeType: inboundAudio.mimeType,
              mediaUrl: inboundAudio.mediaUrl,
              accessToken: waCreds.accessToken,
              preloadedBuffer: inboundAudio.preloadedBuffer,
              preloadedMimeType: inboundAudio.preloadedMimeType,
            }))
      : Promise.resolve(undefined)

    const [knowledge, appointmentContext, inMemoryAudio] = await Promise.all([
      knowledgePromise,
      appointmentPromise,
      audioPromise,
    ])

    if (inboundAudio && !inMemoryAudio) {
      console.warn('[ai auto-reply] skipped audio: failed to load audio into memory')
      return
    }

    const combinedKnowledge = appointmentContext
      ? [...(knowledge ?? []), appointmentContext]
      : knowledge

    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge: combinedKnowledge,
    })

    const { text, handoff, usage } = await (perf
      ? perf.measure('ai.generate_reply', () =>
          generateReply({
            config,
            systemPrompt,
            messages,
            ...(inMemoryAudio ? { inboundAudio: inMemoryAudio } : {}),
          }),
        )
      : generateReply({
          config,
          systemPrompt,
          messages,
          ...(inMemoryAudio ? { inboundAudio: inMemoryAudio } : {}),
        }))

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    // Logged regardless of handoff — the provider call happened either
    // way.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })

    if (handoff) {
      // The model can't (or shouldn't) answer — stop auto-replying on
      // this thread and hand it to a human. We (a) pause the bot here
      // (sticky until re-enabled), (b) route the conversation to the
      // configured handoff agent — null leaves it in the shared queue —
      // and (c) leave a short internal note so whoever picks it up has
      // context. Assigning fires the `on_conversation_assigned` trigger,
      // which notifies the agent.
      const summary = buildHandoffSummary({
        messages,
        replyCount: conv.ai_reply_count ?? 0,
      })
      await db
        .from('conversations')
        .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
        .eq('id', conversationId)
      // Only set the assignee when a target is configured AND the thread
      // isn't already owned — never stomp an existing human assignment.
      if (config.handoffAgentId) {
        await db
          .from('conversations')
          .update({ assigned_agent_id: config.handoffAgentId })
          .eq('id', conversationId)
          .is('assigned_agent_id', null)
      }
      logAiDiagnostic(correlationId, accountId, conversationId, 'HUMAN_HANDOFF_ACTIVE')
      return
    }

    if (!text.trim()) {
      console.warn(
        `[ai auto-reply] provider returned empty text without handoff for conversation ${conversationId}`,
      )
      logAiDiagnostic(correlationId, accountId, conversationId, 'EMPTY_PROVIDER_RESPONSE', {
        provider: config.provider,
        model: config.model,
      })
      return
    }

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      logAiDiagnostic(correlationId, accountId, conversationId, 'NEWER_INBOUND_SUPERSEDED')
      return
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    const claimCall = async () =>
      await db.rpc('claim_ai_reply_slot', {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      })
    const { data: claimed, error: claimErr } = await (perf
      ? perf.measure('ai.claim_reply_slot', claimCall)
      : claimCall())
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return
    }
    if (claimed !== true) {
      logAiDiagnostic(correlationId, accountId, conversationId, 'REPLY_SLOT_NOT_CLAIMED', {
        maxReplies: config.autoReplyMaxPerConversation,
      })
      return
    }

    const sendArgs = {
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text,
      aiGenerated: true,
      ...(preloadedWaCreds ? { preloadedCreds: preloadedWaCreds } : {}),
      ...(preloadedContact ? { preloadedContact } : {}),
    }
    const sendResult = await (perf
      ? perf.measure('ai.outbound_send', () => engineSendText(sendArgs))
      : engineSendText(sendArgs))
    if (sendResult && typeof sendResult === 'object' && 'skipped' in sendResult && sendResult.skipped) {
      logAiDiagnostic(correlationId, accountId, conversationId, 'WHATSAPP_SEND_FAILED', {
        skipped: true,
      })
    } else {
      logAiDiagnostic(correlationId, accountId, conversationId, 'AI_REPLY_SENT', {
        provider: config.provider,
        model: config.model,
      })
    }
    } finally {
      await typingPromise
    }
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
    logAiDiagnostic(correlationId, accountId, conversationId, 'PROVIDER_REQUEST_FAILED', {
      error: err instanceof Error ? err.message.slice(0, 160) : 'unknown_error',
    })
  }
}

async function hasNewerInbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return data[0].message_id !== inboundMessageId
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  inboundMessageId: string,
  preloadedCreds?: { phoneNumberId: string; accessToken: string },
  perf?: PerfTracker,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = preloadedCreds
      ? preloadedCreds
      : await loadAccountMetaCredentials(db, accountId)
    const call = () =>
      sendTypingIndicator({
        phoneNumberId,
        accessToken,
        messageId: inboundMessageId,
      })
    await (perf ? perf.measure('ai.typing_indicator', call) : call())
  } catch (err) {
    console.warn('[ai auto-reply] typing indicator failed (continuing):', err)
  }
}
