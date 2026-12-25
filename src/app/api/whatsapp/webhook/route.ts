import { NextResponse, after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption'
import { getMediaUrl, downloadMedia, markMessageAsRead } from '@/lib/whatsapp/meta-api'
import { createPerfTracker, type PerfTracker } from '@/lib/whatsapp/perf'
import { mirrorInboundMedia } from '@/lib/whatsapp/mirror-inbound-media'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import {
  hasUsableIdentity,
  identityDisplayName,
  resolveInboundIdentity,
  type WaContactPayload,
  type WaIdentity,
} from '@/lib/whatsapp/wa-identity'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound'
import {
  captureWhatsAppAdAttribution,
  type WhatsAppReferralPayload,
} from '@/lib/integrations/meta-ads/attribution'
import {
  parseAppSecrets,
  verifyMetaWebhookSignatureWithSecrets,
  verifyTokenMatches,
} from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import {
  resumeAwaitingReply,
  runAutomationsForTrigger,
  runAutomationsForTriggersBatch,
} from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { loadAiConfig } from '@/lib/ai/config'
import { applyPayrollWhatsAppStatus } from '@/lib/billing/whatsapp-salary'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import {
  applyBroadcastRecipientStatus,
  flagBroadcastReply,
} from '@/lib/whatsapp/broadcast-recipient-webhook'
import {
  handleTemplateWebhookChange,
  isTemplateWebhookField,
} from '@/lib/whatsapp/template-webhook'
import {
  handleAccountUpdateWebhook,
  handleHistoryWebhook,
  handleMessageEditOrRevoke,
  handleSmbAppStateSync,
  handleSmbMessageEchoes,
} from '@/lib/whatsapp/coexistence/webhook-handlers'
import { applyMessageStatus } from '@/lib/whatsapp/message-status-sync'
import { maybeAutoAssignConversation } from '@/lib/whatsapp/auto-assign'
import { processInboundLeadIntelligence } from '@/lib/pipelines/lead-processor'
import { getAccountLockedModules } from '@/lib/platform/entitlements'
import { isAccountActiveForBackground } from '@/lib/platform/lifecycle'
import type { CrmModuleId } from '@/lib/platform/modules'
import {
  MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
  planInboundExecutionGroups,
  runBoundedConcurrentGroups,
} from '@/lib/whatsapp/webhook-concurrency'
import { scheduleAiVoiceCallForEnquiry } from '@/lib/integrations/ai-voice/service'

// The `after()` callback in POST runs within this route's max duration.
// Inbound processing can fan out to per-media Meta verification calls, so
// give it headroom beyond the platform default (Vercel clamps this to the
// plan's ceiling). Tune as needed.
export const maxDuration = 60

// Lazy-initialized to avoid build-time crash when env vars are missing
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
  }
  return _adminClient
}

interface WhatsAppMessage {
  id: string
  /**
   * Sender's phone number. **Optional since Meta's username rollout** —
   * a sender who has adopted a WhatsApp username and has no recent
   * interaction history with this business arrives with no phone number
   * at all, identified only by `from_user_id` (issue #519). See
   * `@/lib/whatsapp/wa-identity`.
   */
  from?: string
  /** Sender's business-scoped user ID (BSUID). */
  from_user_id?: string
  /** Sender's portfolio-level BSUID. */
  from_parent_user_id?: string
  timestamp: string
  type: string
  text?: { body: string }
  image?: { id: string; mime_type: string; caption?: string }
  video?: { id: string; mime_type: string; caption?: string }
  document?: { id: string; mime_type: string; filename?: string; caption?: string }
  audio?: { id: string; mime_type: string }
  sticker?: { id: string; mime_type: string }
  location?: { latitude: number; longitude: number; name?: string; address?: string }
  reaction?: { message_id: string; emoji: string }
  /**
   * Set when the customer taps a button or list row on an interactive
   * message we sent. `button_reply.id` / `list_reply.id` is whatever id
   * we put on the button/row when sending — the Flows engine uses this
   * to advance the per-contact run.
   */
  interactive?: {
    type: 'button_reply' | 'list_reply'
    button_reply?: { id: string; title: string }
    list_reply?: { id: string; title: string; description?: string }
  }
  /**
   * Set when the customer taps a QUICK_REPLY button on a *template*
   * message — a broadcast, or any template send. Meta uses a different
   * envelope from `interactive` above: `type: 'button'`, the label in
   * `button.text`, and the payload configured on the template's button
   * in `button.payload` (Meta's own template editor doesn't ask for a
   * payload and mirrors the label into it).
   */
  button?: { text?: string; payload?: string }
  /** Present when the customer swipe-replies to one of our messages. */
  context?: { id: string }
  /** Present when the customer arrives via a Click-to-WhatsApp ad. */
  referral?: WhatsAppReferralPayload
  /**
   * Why Meta could not hand this message over. Set on a `type:
   * 'unsupported'` delivery — a view-once photo, a poll, a disappearing
   * message, or anything sent from an old or unofficial WhatsApp build.
   * The content is NOT included on such a delivery and cannot be fetched
   * afterwards, so this reason is the only thing there is to keep.
   */
  errors?: MetaError[]
}

/**
 * One entry of an `errors` array, as Meta sends it. Appears on a failed
 * *status* (why our outbound message bounced) and on an inbound *message*
 * Meta could not hand over — a `type: 'unsupported'` delivery carries the
 * reason here and no content at all.
 */
interface MetaError {
  code: number
  title: string
  message?: string
  error_data?: { details?: string }
  href?: string
}

interface WhatsAppWebhookEntry {
  id: string
  changes: Array<{
    value: {
      messaging_product: string
      metadata: {
        display_phone_number: string
        phone_number_id: string
      }
      contacts?: Array<{
        profile: { name?: string; username?: string }
        /** Absent for a username-only sender — see WhatsAppMessage.from. */
        wa_id?: string
        user_id?: string
        parent_user_id?: string
      }>
      messages?: WhatsAppMessage[]
      statuses?: Array<{
        id: string
        status: string
        timestamp: string
        recipient_id: string
        /**
         * Only present when `status === 'failed'`. Meta's reason for the
         * failure — `code` is a stable numeric error code (e.g. 131049),
         * `title` a short label, `error_data.details` the human-readable
         * explanation. See #535.
         */
        errors?: MetaError[]
      }>
    }
    field: string
  }>
}

// GET - Webhook verification
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const mode = searchParams.get('hub.mode')
    const challenge = searchParams.get('hub.challenge')
    const verifyToken = searchParams.get('hub.verify_token')

    if (mode !== 'subscribe' || !challenge || !verifyToken) {
      return NextResponse.json(
        { error: 'Missing verification parameters' },
        { status: 400 }
      )
    }

    // Fetch all whatsapp configs to check verify tokens
    const { data: configs, error: configError } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('id, verify_token')

    if (configError || !configs) {
      console.error('Error fetching configs for verification:', configError)
      return NextResponse.json(
        { error: 'Verification failed' },
        { status: 403 }
      )
    }

    // Check if any config's verify_token matches. Also collect the
    // matching row so we can opportunistically upgrade its token to
    // GCM if it was still in the legacy CBC format.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let matchedConfig: any = null
    for (const config of configs) {
      if (!config.verify_token) continue
      try {
        if (verifyTokenMatches(decrypt(config.verify_token), verifyToken)) {
          matchedConfig = config
          break
        }
      } catch {
        // Malformed / wrong-key token row — skip it and keep checking.
      }
    }

    if (matchedConfig) {
      // Fire-and-forget GCM upgrade. Safe to run on every subscribe
      // since it's a no-op once the column is already GCM.
      if (isLegacyFormat(matchedConfig.verify_token)) {
        void supabaseAdmin()
          .from('whatsapp_config')
          .update({ verify_token: encrypt(verifyToken) })
          .eq('id', matchedConfig.id)
          .then(({ error }: { error: unknown }) => {
            if (error) {
              console.warn(
                '[webhook] verify_token GCM upgrade failed:',
                (error as { message?: string })?.message ?? error,
              )
            }
          })
      }
      // Best-effort stamp webhook_verified_at on the matched row.
      void supabaseAdmin()
        .from('whatsapp_config')
        .update({ webhook_verified_at: new Date().toISOString() })
        .eq('id', matchedConfig.id)
        .then(({ error }: { error: unknown }) => {
          if (error) {
            console.warn('[webhook] webhook_verified_at update failed')
          }
        })

      // Return challenge as plain text
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    const envVerifyTokens = [
      process.env.WEBHOOK_VERIFY_TOKEN,
      process.env.WHATSAPP_VERIFY_TOKEN,
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    if (envVerifyTokens.some((tok) => verifyTokenMatches(tok.trim(), verifyToken))) {
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    return NextResponse.json(
      { error: 'Verification token mismatch' },
      { status: 403 }
    )
  } catch (error) {
    console.error('Error in webhook GET verification:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

function extractPhoneNumberIdLight(rawBody: string): string | null {
  try {
    const parsed = JSON.parse(rawBody) as {
      entry?: { changes?: { value?: { metadata?: { phone_number_id?: unknown } } }[] }[]
    }
    const id = parsed?.entry?.[0]?.changes?.[0]?.value?.metadata?.phone_number_id
    return typeof id === 'string' && id.trim() ? id.trim() : null
  } catch {
    return null
  }
}

const TEN_MINUTES_MS = 10 * 60 * 1000
const ONE_MINUTE_MS = 60 * 1000

function isStaleOrNull(iso: string | null | undefined, windowMs: number): boolean {
  if (!iso) return true
  const ms = Date.parse(iso)
  return !Number.isFinite(ms) || Date.now() - ms >= windowMs
}

// POST - Receive messages
export async function POST(request: Request) {
  // Read raw body first so we can HMAC-verify the exact bytes Meta
  // signed. request.json() would re-encode and break the signature.
  const perf = createPerfTracker('whatsapp_webhook')
  const rawBody = await perf.measure('read_body', () => readCappedBody(request))
  if (rawBody === null) {
    console.warn('[webhook] rejected oversized payload')
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }
  const signature = request.headers.get('x-hub-signature-256')
  const envSecrets = parseAppSecrets(process.env.META_APP_SECRET)
  const phoneNumberId = extractPhoneNumberIdLight(rawBody)
  const admin = supabaseAdmin()

  let knownRow: {
    id: string
    app_secret: string | null
    last_signature_failure_at: string | null
  } | null = null

  if (phoneNumberId) {
    const { data } = await admin
      .from('whatsapp_config')
      .select('id, app_secret, last_signature_failure_at')
      .eq('phone_number_id', phoneNumberId)
      .maybeSingle()
    knownRow = data ?? null
  }

  let signatureValid = false

  if (knownRow) {
    const candidates: string[] = []
    if (knownRow.app_secret) {
      try {
        const dec = decrypt(knownRow.app_secret)
        if (dec) candidates.push(dec)
      } catch {
        // Ignore decrypt error on row secret
      }
    }
    candidates.push(...envSecrets)
    signatureValid = verifyMetaWebhookSignatureWithSecrets(
      rawBody,
      signature,
      candidates,
    ).valid

    if (!signatureValid) {
      if (isStaleOrNull(knownRow.last_signature_failure_at, TEN_MINUTES_MS)) {
        try {
          await admin
            .from('whatsapp_config')
            .update({ last_signature_failure_at: new Date().toISOString() })
            .eq('id', knownRow.id)
        } catch {
          // best-effort
        }
      }
      console.warn('[webhook] rejected request with invalid signature')
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
    }
  } else {
    const unclaimedRows: { id: string; secret: string }[] = []
    if (phoneNumberId) {
      const { data: rows } = await admin
        .from('whatsapp_config')
        .select('id, app_secret')
        .eq('connection_mode', 'own_app')
        .is('phone_number_id', null)
        .not('app_secret', 'is', null)
        .limit(200)

      for (const r of rows ?? []) {
        if (!r.app_secret) continue
        try {
          const dec = decrypt(r.app_secret)
          if (dec) unclaimedRows.push({ id: r.id, secret: dec })
        } catch {
          // Ignore decrypt failures
        }
      }
    }

    const allSecrets = [
      ...envSecrets,
      ...unclaimedRows.map((u) => u.secret),
    ]
    const result = verifyMetaWebhookSignatureWithSecrets(rawBody, signature, allSecrets)
    if (!result.valid) {
      console.warn('[webhook] rejected request with invalid signature')
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
    }

    const matchedEnv = result.matchedIndices.some((i) => i < envSecrets.length)
    const matchedUnclaimed = result.matchedIndices
      .filter((i) => i >= envSecrets.length)
      .map((i) => unclaimedRows[i - envSecrets.length])

    if (!matchedEnv) {
      if (matchedUnclaimed.length > 1) {
        console.warn('[webhook] ambiguous signature matched multiple unclaimed own_app rows; rejecting')
        return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
      }
      if (matchedUnclaimed.length === 1 && phoneNumberId) {
        const claimId = matchedUnclaimed[0].id
        const { data: claimed, error: claimErr } = await admin
          .from('whatsapp_config')
          .update({
            phone_number_id: phoneNumberId,
            status: 'connected',
            updated_at: new Date().toISOString(),
          })
          .eq('id', claimId)
          .is('phone_number_id', null)
          .select('id')
          .maybeSingle()

        if (claimErr || !claimed) {
          console.warn('[webhook] failed to atomically claim phone_number_id for own_app row')
          return NextResponse.json({ error: 'Conflict claiming phone number' }, { status: 409 })
        }
      }
    }
    signatureValid = true
  }

  if (!signatureValid) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: { entry?: WhatsAppWebhookEntry[] }
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Process AFTER the response so we ack Meta within their ~20s timeout
  // (a slow ack triggers Meta retries + duplicate inserts), while still
  // guaranteeing the work runs to completion.
  //
  // This MUST use `after()` rather than a detached `processWebhook(body)`
  // promise: on serverless platforms (we run on Vercel) the function can
  // be frozen or terminated the moment the response is sent, so a floating
  // promise's DB writes are not guaranteed to finish. That dropped a
  // non-deterministic *subset* of inbound messages — contacts/conversations
  // were created but the message insert never landed, leaving conversations
  // that show in the inbox with an empty thread, and no logs to explain it
  // (see issue #301). `after()` hands the callback to the runtime, which
  // keeps the function alive until it resolves (within the route's
  // maxDuration).
  perf.mark('signature_verified')

  after(async () => {
    try {
      await processWebhook(body, perf)
    } catch (error) {
      console.error('Error processing webhook:', error)
    } finally {
      perf.finish()
    }
  })

  return NextResponse.json({ status: 'received' }, { status: 200 })
}

async function resolveAccountForPhoneNumber(
  phoneNumberId: string | undefined
): Promise<string | null> {
  if (!phoneNumberId) return null
  const { data, error } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', phoneNumberId)

  if (error) {
    console.error('Error resolving account for status update:', phoneNumberId, error)
    return null
  }
  if (!data || data.length !== 1) {
    console.error(
      `Status update for phone_number_id ${phoneNumberId} matched ${data?.length ?? 0} configs; message statuses skipped`
    )
    return null
  }
  return data[0].account_id
}

function metaTimestampToIso(timestamp: string): string | null {
  const seconds = Number.parseInt(timestamp, 10)
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null
}

async function processWebhook(
  body: { entry?: WhatsAppWebhookEntry[] },
  perf?: PerfTracker,
) {
  if (!body.entry) return

  for (const entry of body.entry) {
    for (const change of entry.changes) {
      // Template-lifecycle events (status / quality / components
      // updates from Meta) come in on a different change.field and
      // have a different value shape — route them through the
      // dedicated handler. Skip the messaging branches below so we
      // don't try to read message-shaped fields off a template event.
      // `entry.id` is the WABA id for template events — the handler
      // needs it to resolve the owning account when the template has
      // no local row yet (#534).
      if (isTemplateWebhookField(change.field)) {
        await handleTemplateWebhookChange(
          {
            field: change.field,
            value: change.value as unknown,
            wabaId: entry.id,
          },
          supabaseAdmin(),
        )
        continue
      }

      if (change.field === 'smb_message_echoes') {
        await handleSmbMessageEchoes(
          supabaseAdmin(),
          change.value as unknown as Record<string, unknown>,
        )
        continue
      }
      if (change.field === 'smb_app_state_sync') {
        await handleSmbAppStateSync(
          supabaseAdmin(),
          change.value as unknown as Record<string, unknown>,
        )
        continue
      }
      if (change.field === 'history') {
        await handleHistoryWebhook(
          supabaseAdmin(),
          change.value as unknown as Record<string, unknown>,
          entry.id,
        )
        continue
      }
      if (change.field === 'account_update') {
        await handleAccountUpdateWebhook(
          supabaseAdmin(),
          change.value as unknown as Record<string, unknown>,
          entry.id,
        )
        continue
      }

      const value = change.value
      const hasInboundMessages = Boolean(value.messages && value.contacts)
      const phoneNumberId = value.metadata?.phone_number_id

      // Scope whatsapp_config lookup strictly to this single change block
      // so mixed statuses+messages share 1 lookup without carrying stale
      // config across separate change blocks.
      let changeConfigPromise: Promise<{
        data: Record<string, unknown>[] | null
        error: { message: string } | null
      }> | null = null
      const getChangeConfigs = () => {
        if (!changeConfigPromise) {
          changeConfigPromise = Promise.resolve(
            supabaseAdmin()
              .from('whatsapp_config')
              .select('*')
              .eq('phone_number_id', phoneNumberId),
          )
        }
        return changeConfigPromise
      }

      // Process status updates sequentially BEFORE inbound messages in this change
      // so broadcast reply attribution (sent_at) and broadcast_recipients aggregate
      // counts remain strictly consistent.
      if (value.statuses) {
        const statusList = value.statuses
        const statusCount = statusList.length
        const runStatuses = async () => {
          let statusAccountId: string | null = null
          if (phoneNumberId && hasInboundMessages) {
            const { data: cfgRows, error: cfgErr } = await getChangeConfigs()
            if (!cfgErr && cfgRows && cfgRows.length === 1) {
              statusAccountId = String(cfgRows[0].account_id)
            }
          } else {
            statusAccountId = await resolveAccountForPhoneNumber(phoneNumberId)
          }

          for (const status of statusList) {
            try {
              await handleStatusUpdate(status, statusAccountId)
            } catch (err) {
              console.error('[webhook] status update failed:', status.id, err)
            }
          }
        }
        await (perf
          ? perf.measure('status_updates', runStatuses, { count: statusCount })
          : runStatuses())
      }

      // Handle incoming messages
      if (!hasInboundMessages) continue

      const { data: configRows, error: configError } = await getChangeConfigs()

      if (configError) {
        console.error(
          'Error fetching whatsapp_config for phone_number_id:',
          phoneNumberId,
          configError
        )
        continue
      }

      if (!configRows || configRows.length === 0) {
        console.error('No config found for phone_number_id:', phoneNumberId)
        continue
      }

      if (configRows.length > 1) {
        console.error(
          `Multiple configs (${configRows.length}) found for phone_number_id:`,
          phoneNumberId,
          '— inbound message dropped. Resolve duplicates so each number maps to a single account.',
          'Account owners:',
          configRows.map((r) => `${r.account_id} (admin ${r.user_id})`)
        )
        continue
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const config = configRows[0] as any

      const lastInboundUpdatePromise = isStaleOrNull(config.last_inbound_at, ONE_MINUTE_MS)
        ? Promise.resolve(
            supabaseAdmin()
              .from('whatsapp_config')
              .update({ last_inbound_at: new Date().toISOString() })
              .eq('id', config.id),
          ).catch(() => {
            // best-effort
          })
        : Promise.resolve()

      const decryptedAccessToken = config.access_token
        ? decrypt(config.access_token)
        : null

      const inboundMessages = value.messages!
      const inboundContacts = value.contacts!
      const itemsWithIdentity = inboundMessages.map((message, i) => {
        const contact = inboundContacts[i] || inboundContacts[0]
        return {
          message,
          contact,
          accountId: config.account_id as string,
          identity: resolveInboundIdentity(message, contact),
        }
      })
      const customerGroups = planInboundExecutionGroups(
        itemsWithIdentity,
        MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
      )

      const processMessagesPromise = runBoundedConcurrentGroups(
        customerGroups,
        MAX_WEBHOOK_CUSTOMER_CONCURRENCY,
        async (group) => {
          for (const item of group) {
            try {
              await processMessage(
                item.message,
                item.contact,
                // Tenancy — drives every contact / conversation lookup
                // and the engines' active-row dispatch.
                config.account_id,
                // Audit / sender-of-record — used as the user_id on row
                // inserts that need it for NOT NULL FK compliance. Always
                // the admin who saved the WhatsApp config.
                config.user_id,
                decryptedAccessToken,
                // Default ON: the column is NOT NULL DEFAULT TRUE, but a row
                // read before migration 039 lands would have it undefined,
                // and losing attachments is the failure mode worth avoiding.
                config.mirror_inbound_media !== false,
                phoneNumberId,
                perf,
                config.auto_read_receipts !== false,
              )
            } catch (err) {
              console.error(
                '[webhook] inbound message processing failed:',
                item.message.id,
                err,
              )
            }
          }
        },
        (err) => {
          console.error('[webhook] customer group processing failed:', err)
        },
      )

      const settled = await Promise.allSettled([
        lastInboundUpdatePromise,
        processMessagesPromise,
      ])
      for (const outcome of settled) {
        if (outcome.status === 'rejected') {
          console.error('[webhook] inbound change branch failed:', outcome.reason)
        }
      }
    }
  }
}

async function handleStatusUpdate(
  status: {
    id: string
    status: string
    timestamp: string
    recipient_id: string
    errors?: MetaError[]
  },
  accountId: string | null
) {
  // Meta's reason for a failed send (#535). Only read on `failed`; a
  // later non-failed status for the same wamid leaves the error
  // columns alone rather than clearing them, so the reason survives.
  const failure =
    status.status === 'failed' && status.errors?.[0]
      ? {
          code: status.errors[0].code,
          title: status.errors[0].title,
          details: status.errors[0].error_data?.details ?? null,
        }
      : null

  if (failure) {
    console.warn(
      `WhatsApp message ${status.id} failed: [${failure.code}] ${failure.title}` +
        (failure.details ? ` — ${failure.details}` : '')
    )
  }

  const admin = supabaseAdmin()
  const occurredAtIso = metaTimestampToIso(status.timestamp) ?? new Date().toISOString()

  // Run the three disjoint DB status mirrors in parallel (messages,
  // broadcast_recipients, payroll_whatsapp_deliveries) using allSettled so
  // all started mirrors are always awaited and one failure never abandons siblings.
  const [msgResult, broadcastResult, payrollResult] = await Promise.allSettled([
    accountId
      ? applyMessageStatus(admin, accountId, {
          wamid: status.id,
          status: status.status,
          failure,
          statusAt: metaTimestampToIso(status.timestamp),
        })
      : Promise.resolve([]),
    applyBroadcastRecipientStatus(admin, {
      whatsappMessageId: status.id,
      status: status.status,
      occurredAt: new Date(parseInt(status.timestamp) * 1000).toISOString(),
      failure,
    }),
    applyPayrollWhatsAppStatus(admin, {
      wamid: status.id,
      status: status.status,
      occurredAt: occurredAtIso,
      accountId,
      failure,
    }),
  ])

  if (msgResult.status === 'rejected') {
    console.error('[webhook] applyMessageStatus failed:', msgResult.reason)
  }
  if (broadcastResult.status === 'rejected') {
    console.error('[webhook] applyBroadcastRecipientStatus failed:', broadcastResult.reason)
  }
  if (payrollResult.status === 'rejected') {
    console.debug('[webhook] applyPayrollWhatsAppStatus skipped:', payrollResult.reason)
  }
  const advancedMessages = msgResult.status === 'fulfilled' ? msgResult.value : []

  // 3) Webhook fan-out for messages we store (inbox / API sends).
  //    Runs last so a slow subscriber can't delay the mirrors above.
  if (!accountId) return
  for (const advanced of advancedMessages) {
    await dispatchWebhookEvent(
      supabaseAdmin(),
      accountId,
      'message.status_updated',
      {
        whatsapp_message_id: status.id,
        conversation_id: advanced.conversation_id,
        status: status.status,
      }
    )
  }
}

/**
 * Flip the contact's most recent broadcast recipient row to `replied`
 * when it was sent within the reply window and isn't already replied.
 *
 * Runs on a best-effort basis — failures here must not break the
 * main inbound-message flow, so errors are swallowed with a log.
 */
async function flagBroadcastReplyIfAny(accountId: string, contactId: string) {
  try {
    await flagBroadcastReply(supabaseAdmin(), accountId, contactId)
  } catch (err) {
    console.error('flagBroadcastReplyIfAny failed:', err)
  }
}

/**
 * Resolve a Meta-side message_id into the matching internal UUID, scoped
 * to one conversation. Returns null when we never received the parent
 * (e.g. a swipe-reply to a message older than this CRM install).
 */
async function lookupInternalIdByMetaId(
  metaId: string,
  conversationId: string
): Promise<string | null> {
  const { data, error } = await supabaseAdmin()
    .from('messages')
    .select('id')
    .eq('message_id', metaId)
    .eq('conversation_id', conversationId)
    .maybeSingle()
  if (error) {
    console.error('[webhook] lookupInternalIdByMetaId failed:', error.message)
    return null
  }
  return data?.id ?? null
}

/**
 * Persist an inbound reaction. WhatsApp reactions are not new messages —
 * they're per-(target, actor) state. We upsert / delete on
 * `message_reactions`, never write a row into `messages`.
 *
 * Best-effort: a missing parent (we never received it) is logged and
 * skipped so the webhook still acks 200 to Meta.
 */
async function handleReaction(
  message: WhatsAppMessage,
  conversationId: string,
  contactId: string
) {
  const reaction = message.reaction
  if (!reaction?.message_id) return

  const targetInternalId = await lookupInternalIdByMetaId(
    reaction.message_id,
    conversationId
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] reaction target message not found; skipping',
      reaction.message_id
    )
    return
  }

  // Empty emoji = removal (per Meta's Cloud API spec).
  if (!reaction.emoji) {
    const { error: delError } = await supabaseAdmin()
      .from('message_reactions')
      .delete()
      .eq('message_id', targetInternalId)
      .eq('actor_type', 'customer')
      .eq('actor_id', contactId)
    if (delError) {
      console.error('[webhook] reaction delete failed:', delError.message)
    }
    return
  }

  const { error: upsertError } = await supabaseAdmin()
    .from('message_reactions')
    .upsert(
      {
        message_id: targetInternalId,
        conversation_id: conversationId,
        actor_type: 'customer',
        actor_id: contactId,
        emoji: reaction.emoji,
      },
      { onConflict: 'message_id,actor_type,actor_id' }
    )
  if (upsertError) {
    console.error('[webhook] reaction upsert failed:', upsertError.message)
  }
}

async function processMessage(
  message: WhatsAppMessage,
  contact: WaContactPayload | undefined,
  // Tenancy. Resolved from the matched whatsapp_config row; every
  // contact / conversation / message row created downstream is
  // stamped with this so any member of the account can see it.
  accountId: string,
  // Sender-of-record for inserts that need a NOT NULL user_id FK
  // (contacts, conversations). Always the admin who saved the
  // WhatsApp config; the choice is arbitrary post-017 but stable.
  configOwnerUserId: string,
  accessToken: string | null,
  // Per-account opt-out for the inbound-media mirror (migration 039).
  // See parseMessageContent for what it turns off.
  mirrorMedia: boolean,
  phoneNumberId?: string,
  perf?: PerfTracker,
  autoReadReceipts = true,
) {
  // Phone number OR business-scoped user ID — Meta sends only the
  // latter for a sender who has adopted a WhatsApp username (#519).
  const identity = resolveInboundIdentity(message, contact)
  if (!hasUsableIdentity(identity)) {
    // Neither key present. Creating a row anyway would mean an
    // unreachable contact that can never be matched again, so drop the
    // delivery loudly instead of silently accumulating them.
    console.error(
      '[webhook] inbound message carries neither a phone number nor a BSUID; skipping:',
      message.id
    )
    return
  }

  // Trigger instant read receipt (blue ticks) immediately after webhook
  // authentication, tenant identification, and message validation —
  // before contact/conversation resolution, media downloads, DB writes,
  // Flows, Automations, or AI. Runs concurrently and never blocks or throws.
  const shouldSendInstantRead =
    autoReadReceipts &&
    Boolean(phoneNumberId && accessToken) &&
    Boolean(message.id) &&
    message.type !== 'reaction' &&
    typeof markMessageAsRead === 'function'

  const instantReadPromise = shouldSendInstantRead
    ? (perf
        ? perf.measure('instant_read_receipt', () =>
            markMessageAsRead({
              phoneNumberId: phoneNumberId!,
              accessToken: accessToken!,
              messageId: message.id,
            }),
          )
        : markMessageAsRead({
            phoneNumberId: phoneNumberId!,
            accessToken: accessToken!,
            messageId: message.id,
          })
      ).catch((err) => {
        console.warn('[webhook] instant markMessageAsRead failed (continuing):', err)
      })
    : Promise.resolve()

  try {
    // Find or create contact & conversation
    const contactOutcome = await (perf
      ? perf.measure('contact_resolution', () =>
          findOrCreateContact(accountId, configOwnerUserId, identity),
        )
      : findOrCreateContact(accountId, configOwnerUserId, identity))
    if (!contactOutcome) return
    const contactRecord = contactOutcome.contact

    const convResult = await (perf
      ? perf.measure('conversation_resolution', () =>
          findOrCreateConversation(accountId, configOwnerUserId, contactRecord.id),
        )
      : findOrCreateConversation(accountId, configOwnerUserId, contactRecord.id))
    if (!convResult) return
    const conversation = convResult.conversation

    // Start conversation.created webhook concurrently so it doesn't delay
    // message persistence / Inbox Realtime; awaited before message.received.
    const convCreatedPromise = convResult.created
      ? dispatchWebhookEvent(supabaseAdmin(), accountId, 'conversation.created', {
          conversation_id: conversation.id,
          contact_id: contactRecord.id,
        })
      : Promise.resolve()

    // Reactions short-circuit here — they aren't messages. We never insert
    // into `messages`, never bump unread_count, never update last_message_text.
    // Done before parseMessageContent so the media-URL fetch is skipped.
    if (message.type === 'reaction') {
      await Promise.all([
        convCreatedPromise,
        handleReaction(message, conversation.id, contactRecord.id),
      ])
      return
    }

    if (
      await handleMessageEditOrRevoke(
        supabaseAdmin(),
        accountId,
        message as unknown as Record<string, unknown>,
      )
    ) {
      await convCreatedPromise
      return
    }

    // Parse message content and resolve optional swipe-reply parent in parallel.
    const [parsedContent, replyToInternalId] = await Promise.all([
      parseMessageContent(
        message,
        accessToken,
        mirrorMedia ? { accountId } : null,
      ),
      message.context?.id
        ? lookupInternalIdByMetaId(message.context.id, conversation.id).then((id) => {
            if (!id) {
              console.warn(
                '[webhook] reply context parent not found:',
                message.context!.id,
              )
            }
            return id
          })
        : Promise.resolve(null),
    ])

    const {
      contentText,
      mediaUrl,
      mediaType,
      interactiveReplyId,
      errorCode,
      errorTitle,
      errorDetails,
      preloadedAudioBuffer,
    } = parsedContent

  // Insert message — field names MUST match the messages table schema
  // (see supabase/migrations/001_initial_schema.sql):
  //   conversation_id, sender_type, content_type, content_text,
  //   media_url, media_type, template_name, message_id, status,
  //   created_at

  // The messages.content_type CHECK constraint (widened in migration 010
  // to add 'interactive' for button/list taps) allows:
  //   text, image, document, audio, video, location, template, interactive
  // Map incoming WhatsApp types that aren't in that list to the closest
  // allowed value so the INSERT doesn't fail with a constraint error.
  const ALLOWED_CONTENT_TYPES = new Set([
    'text', 'image', 'document', 'audio', 'video',
    'location', 'template', 'interactive',
  ])
  const contentType = ALLOWED_CONTENT_TYPES.has(message.type)
    ? message.type
    : message.type === 'sticker'
      ? 'image'         // stickers are images
      : message.type === 'button'
        ? 'interactive' // template quick-reply tap (issue #478)
        : 'text'        // reaction, unknown → text fallback

  const receivedAt = new Date(parseInt(message.timestamp) * 1000).toISOString()

  // Idempotent insert. Meta retries webhook deliveries (a slow ack, a
  // transient 5xx), and each retry replays the exact same message.id. The
  // unique index on (conversation_id, message_id) added in migration 037
  // makes a replay conflict; `ignoreDuplicates` turns that into an ON
  // CONFLICT DO NOTHING, and the `.select()` then returns the inserted row
  // ONLY on a genuine first insert — an empty result means this delivery
  // was a replay. This is the single idempotency boundary that must sit
  // BEFORE the unread bump and all downstream fan-out below (issue #367).
  const { data: insertedRows, error: msgError } = await (perf
    ? perf.measure('message_upsert', () =>
        supabaseAdmin()
          .from('messages')
          .upsert(
            {
              conversation_id: conversation.id,
              sender_type: 'customer',
              content_type: contentType,
              content_text: contentText,
              media_url: mediaUrl,
              media_type: mediaType,
              message_id: message.id,
              status: 'delivered',
              created_at: receivedAt,
              reply_to_message_id: replyToInternalId,
              interactive_reply_id: interactiveReplyId,
              error_code: errorCode,
              error_title: errorTitle,
              error_details: errorDetails,
            },
            { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
          )
          .select('id'),
      )
    : supabaseAdmin()
        .from('messages')
        .upsert(
          {
            conversation_id: conversation.id,
            sender_type: 'customer',
            content_type: contentType,
            content_text: contentText,
            media_url: mediaUrl,
            media_type: mediaType,
            message_id: message.id,
            status: 'delivered',
            created_at: receivedAt,
            reply_to_message_id: replyToInternalId,
            interactive_reply_id: interactiveReplyId,
            error_code: errorCode,
            error_title: errorTitle,
            error_details: errorDetails,
          },
          { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
        )
        .select('id'))

  if (msgError) {
    console.error('Error inserting message:', msgError)
    return
  }

  // Replayed delivery: the message already exists, so acknowledge it as a
  // no-op. Returning here is what keeps a retry from double-bumping unread,
  // re-advancing flows, re-firing automations, re-invoking AI handling, and
  // re-dispatching public webhooks (issue #367).
  if (!insertedRows || insertedRows.length === 0) {
    console.info(
      '[webhook] duplicate inbound message ignored (idempotent replay):',
      message.id
    )
    return
  }

  const [
    isFirstInboundMessage,
    bumpResult,
    ,
    ,
    aiConfig,
  ] = await Promise.all([
    claimFirstInboundMessage(supabaseAdmin(), conversation, receivedAt),
    supabaseAdmin().rpc('bump_conversation_on_inbound', {
      p_conversation_id: conversation.id,
      p_last_message_text: contentText || `[${message.type}]`,
    }),
    reopenClosedConversation(supabaseAdmin(), conversation),
    flagBroadcastReplyIfAny(accountId, contactRecord.id),
    loadAiConfig(supabaseAdmin(), accountId).catch(() => undefined),
  ])
  perf?.mark('post_insert_updates')

  if (bumpResult?.error) {
    console.error('Error updating conversation:', bumpResult.error)
  }

  // Automatic round-robin lead assignment (default OFF per workspace).
  // Runs before flows/automations/AI so they see any new assignment,
  // and never throws or blocks message processing.
  await maybeAutoAssignConversation({
    admin: supabaseAdmin(),
    accountId,
    conversationId: conversation.id,
    contactId: contactRecord.id,
    contactLabel: contactRecord.name || identityDisplayName(identity) || 'A contact',
    currentAssignedAgentId: conversation.assigned_agent_id ?? null,
  })

  const inboundText = contentText ?? message.text?.body ?? ''

  // ============================================================
  // Flow runner dispatch.
  // ============================================================
  const flowResult = await (perf
    ? perf.measure('flows_dispatch', () =>
        dispatchInboundToFlows({
          accountId,
          userId: configOwnerUserId,
          contactId: contactRecord.id,
          conversationId: conversation.id,
          message:
            interactiveReplyId
              ? {
                  kind: 'interactive_reply',
                  reply_id: interactiveReplyId,
                  reply_title: contentText ?? '',
                  meta_message_id: message.id,
                }
              : {
                  kind: 'text',
                  text: contentText ?? message.text?.body ?? '',
                  meta_message_id: message.id,
                },
          isFirstInboundMessage,
        }),
      )
    : dispatchInboundToFlows({
        accountId,
        userId: configOwnerUserId,
        contactId: contactRecord.id,
        conversationId: conversation.id,
        message:
          interactiveReplyId
            ? {
                kind: 'interactive_reply',
                reply_id: interactiveReplyId,
                reply_title: contentText ?? '',
                meta_message_id: message.id,
              }
            : {
                kind: 'text',
                text: contentText ?? message.text?.body ?? '',
                meta_message_id: message.id,
              },
        isFirstInboundMessage,
      }))
  const flowConsumed = flowResult.consumed

  const automationConsumed = flowConsumed
    ? false
    : await resumeAwaitingReply({
        accountId,
        contactId: contactRecord.id,
        context: {
          message_text: inboundText,
          conversation_id: conversation.id,
          interactive_reply_id: interactiveReplyId ?? undefined,
        },
      })
  const contentConsumed = flowConsumed || automationConsumed

  const automationTriggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
    | 'interactive_reply'
  )[] = []
  if (!contentConsumed) {
    automationTriggers.push('new_message_received', 'keyword_match')
    if (interactiveReplyId) {
      automationTriggers.push('interactive_reply')
    }
  }
  if (contactOutcome.wasCreated) automationTriggers.unshift('new_contact_created')
  if (isFirstInboundMessage) automationTriggers.unshift('first_inbound_message')

  let hasActiveAutoResponders: boolean | undefined
  if (typeof runAutomationsForTriggersBatch === 'function') {
    const batchRes = await (perf
      ? perf.measure('automations_dispatch', () =>
          runAutomationsForTriggersBatch({
            accountId,
            triggerTypes: automationTriggers,
            contactId: contactRecord.id,
            skipOwnershipCheck: true,
            context: {
              message_text: inboundText,
              conversation_id: conversation.id,
              interactive_reply_id: interactiveReplyId ?? undefined,
            },
          }),
        )
      : runAutomationsForTriggersBatch({
          accountId,
          triggerTypes: automationTriggers,
          contactId: contactRecord.id,
          skipOwnershipCheck: true,
          context: {
            message_text: inboundText,
            conversation_id: conversation.id,
            interactive_reply_id: interactiveReplyId ?? undefined,
          },
        }))
    if (!contentConsumed) {
      hasActiveAutoResponders = batchRes.hasActiveAutoResponders
    }
  } else {
    for (const triggerType of automationTriggers) {
      await runAutomationsForTrigger({
        accountId,
        triggerType,
        contactId: contactRecord.id,
        context: {
          message_text: inboundText,
          conversation_id: conversation.id,
          interactive_reply_id: interactiveReplyId ?? undefined,
        },
      }).catch((err) => console.error('[automations] dispatch failed:', err))
    }
  }

  // AI auto-reply. Runs for plain-text or voice/audio inbound that the
  // deterministic flow runner did NOT consume (flows win over the LLM),
  // and only when the account has enabled it. Awaited inside `after()`.
  const isVoiceOrAudio = message.type === 'audio' && Boolean(message.audio?.id)
  if (
    !contentConsumed &&
    !interactiveReplyId &&
    (inboundText.trim() || isVoiceOrAudio)
  ) {
    await dispatchInboundToAiReply({
      accountId,
      conversationId: conversation.id,
      contactId: contactRecord.id,
      configOwnerUserId,
      inboundMessageId: message.id,
      ...(aiConfig !== undefined ? { preloadedConfig: aiConfig } : {}),
      ...(hasActiveAutoResponders !== undefined ? { hasActiveAutoResponders } : {}),
      ...(phoneNumberId && accessToken
        ? { preloadedWaCreds: { phoneNumberId, accessToken } }
        : {}),
      preloadedContact: {
        id: contactRecord.id,
        phone: contactRecord.phone ?? null,
        wa_user_id: contactRecord.wa_user_id ?? null,
      },
      ...(isVoiceOrAudio
        ? {
            inboundAudio: {
              mediaId: message.audio!.id,
              mimeType: message.audio!.mime_type || mediaType || 'audio/ogg',
              mediaUrl,
              ...(preloadedAudioBuffer
                ? {
                    preloadedBuffer: preloadedAudioBuffer.buffer,
                    preloadedMimeType: preloadedAudioBuffer.mimeType,
                  }
                : {}),
            },
          }
        : {}),
      perf,
    })
  }

  // Ensure conversation.created settles before message.received.
  await convCreatedPromise
  // Resolve post-AI authorization freshly AFTER dispatchInboundToAiReply finishes
  // so any suspension or entitlement revocation occurring during Gemini generation
  // is enforced at this boundary, while sharing the concurrent snapshot across
  // Lead Intelligence and AI Voice Calling in the same Promise.all fan-out.
  let postAiAccessPromise: Promise<{
    accountId: string
    active: boolean
    lockedModules: ReadonlySet<CrmModuleId>
  }> | null = null
  const getPostAiAccess = () => {
    if (!postAiAccessPromise) {
      postAiAccessPromise = Promise.all([
        isAccountActiveForBackground(accountId),
        getAccountLockedModules(accountId),
      ]).then(([active, lockedModules]) => ({
        accountId,
        active,
        lockedModules,
      }))
    }
    return postAiAccessPromise
  }
  await Promise.all([
    dispatchWebhookEvent(supabaseAdmin(), accountId, 'message.received', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
      whatsapp_message_id: message.id,
      content_type: contentType,
      text: contentText,
    }),
    message.referral && typeof captureWhatsAppAdAttribution === 'function'
      ? captureWhatsAppAdAttribution({
          admin: supabaseAdmin(),
          accountId,
          contactId: contactRecord.id,
          conversationId: conversation.id,
          whatsappMessageId: message.id,
          referral: message.referral,
          receivedAt: new Date(receivedAt),
        }).catch((err) => {
          console.warn('[meta-ads] webhook attribution hook failed (continuing):', err)
        })
      : Promise.resolve(),
    inboundText.trim() && typeof processInboundLeadIntelligence === 'function'
      ? getPostAiAccess()
          .then((preloadedAccess) =>
            processInboundLeadIntelligence({
              admin: supabaseAdmin(),
              accountId,
              userId: configOwnerUserId,
              contactId: contactRecord.id,
              contactLabel:
                contactRecord.name || identityDisplayName(identity) || 'WhatsApp Lead',
              conversationId: conversation.id,
              whatsappMessageId: message.id,
              messageText: inboundText,
              receivedAt,
              preloadedAccess,
            }),
          )
          .catch((err) => {
            console.warn('[lead-intel] hook failed (continuing):', err)
          })
      : Promise.resolve(),
    typeof scheduleAiVoiceCallForEnquiry === 'function'
      ? getPostAiAccess()
          .then((preloadedAccess) =>
            scheduleAiVoiceCallForEnquiry({
              admin: supabaseAdmin(),
              accountId,
              contactId: contactRecord.id,
              conversationId: conversation.id,
              phoneNumber: contactRecord.phone,
              contactName:
                contactRecord.name || identityDisplayName(identity) || 'WhatsApp Lead',
              consentVerified: Boolean(
                (contactRecord as { calling_consent?: boolean }).calling_consent,
              ),
              consentSource:
                (contactRecord as { calling_consent_source?: string | null })
                  .calling_consent_source ?? 'whatsapp_enquiry',
              doNotCall: Boolean(
                (contactRecord as { do_not_call?: boolean }).do_not_call,
              ),
              enquiryAt: new Date(receivedAt),
              preloadedActive: preloadedAccess.active,
            }),
          )
          .catch((err) => {
            console.warn('[ai-voice] enquiry schedule hook failed (continuing):', err)
          })
      : Promise.resolve(),
  ])
  } finally {
    // Guarantee instant read receipt settles inside `after()` even on
    // early returns (reactions, duplicates, etc.).
    await instantReadPromise
  }
}

async function parseMessageContent(
  message: WhatsAppMessage,
  accessToken: string | null,
  // Tenancy + opt-out for the media mirror. Null disables mirroring
  // entirely, which is what the account-level toggle does.
  mirror: { accountId: string } | null
): Promise<{
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
  /**
   * For interactive button / list replies: the stable id of the tapped
   * option (whatever we put on the button when sending). Used by the
   * Flows engine to advance the per-contact run; persisted to
   * `messages.interactive_reply_id` so the inbox bubble can render the
   * tap with the right affordance. Null for everything else.
   */
  interactiveReplyId: string | null
  /**
   * Meta's account of a message it could not hand over, from the
   * `errors[0]` on a `type: 'unsupported'` delivery. All three are null
   * for every type we understand. Persisted to `messages.error_code` /
   * `error_title` / `error_details` — the columns migration 042 added for
   * failed outbound statuses, which hold the same shape of data.
   */
  errorCode: number | null
  errorTitle: string | null
  errorDetails: string | null
  preloadedAudioBuffer?: { buffer: Buffer; mimeType: string }
}> {
  // getMediaUrl signature is (mediaId, accessToken) — earlier code had
  // the args swapped, so every verification hit an invalid Meta URL and
  // fell through to the catch block, leaving mediaUrl as null. That's
  // why images showed up as empty bubbles in the inbox.
  //
  // Beyond verifying, this is where inbound media gets COPIED into the
  // `chat-media` bucket (issue #466). Meta deletes media ~30 days after
  // receipt, so the `/api/whatsapp/media/<id>` proxy URL we used to
  // store is a pointer with an expiry date on it — every inbound
  // attachment silently became "Photo unavailable" a month later.
  // Mirroring stores a durable public URL instead.
  //
  // The mirror is strictly best-effort. `mirrorInboundMedia` swallows
  // its own failures and returns null, and we fall back to the proxy
  // URL — a webhook that throws would have Meta retry the delivery and
  // re-run everything downstream, which is a far worse outcome than an
  // attachment that expires.
  const verifyAndBuildUrl = async (
    mediaId: string,
    fileName?: string | null,
    onBufferDownloaded?: (downloaded: { buffer: Buffer; mimeType: string }) => void,
  ): Promise<string | null> => {
    if (!accessToken) {
      return null
    }
    try {
      const info = await getMediaUrl({ mediaId, accessToken })

      if (mirror) {
        const mirrored = await mirrorInboundMedia({
          storage: supabaseAdmin().storage,
          accountId: mirror.accountId,
          mediaId,
          downloadUrl: info.url,
          accessToken,
          mimeType: info.mimeType,
          fileSize: info.fileSize,
          fileName,
          messageTimestamp: message.timestamp,
          onBufferDownloaded,
        })
        if (mirrored) return mirrored
      }

      return `/api/whatsapp/media/${mediaId}`
    } catch (error) {
      console.error(
        `Failed to verify media ${mediaId} with Meta:`,
        error instanceof Error ? error.message : error
      )
      return null
    }
  }

  // Default shape — each case overrides only the fields it cares about.
  // Keeps the new `interactiveReplyId` field DRY across every return site.
  const empty: {
    contentText: string | null
    mediaUrl: string | null
    mediaType: string | null
    interactiveReplyId: string | null
    errorCode: number | null
    errorTitle: string | null
    errorDetails: string | null
  } = {
    contentText: null,
    mediaUrl: null,
    mediaType: null,
    interactiveReplyId: null,
    // Only the `unsupported` fallback below fills these in; every other
    // type leaves them null, exactly as before.
    errorCode: null,
    errorTitle: null,
    errorDetails: null,
  }

  switch (message.type) {
    case 'text':
      return { ...empty, contentText: message.text?.body || null }

    case 'image':
      if (message.image?.id) {
        return {
          ...empty,
          contentText: message.image.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.image.id),
          mediaType: message.image.mime_type,
        }
      }
      return empty

    case 'video':
      if (message.video?.id) {
        return {
          ...empty,
          contentText: message.video.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.video.id),
          mediaType: message.video.mime_type,
        }
      }
      return empty

    case 'document':
      if (message.document?.id) {
        return {
          ...empty,
          contentText:
            message.document.caption || message.document.filename || null,
          // The sender's own filename becomes the mirrored object's
          // name, so saving the attachment yields `invoice.pdf` even
          // when a caption displaced the filename in content_text.
          mediaUrl: await verifyAndBuildUrl(
            message.document.id,
            message.document.filename
          ),
          mediaType: message.document.mime_type,
        }
      }
      return empty

    case 'audio':
      if (message.audio?.id) {
        let preloadedAudioBuffer: { buffer: Buffer; mimeType: string } | undefined
        const mediaUrl = await verifyAndBuildUrl(
          message.audio.id,
          undefined,
          (downloaded) => {
            preloadedAudioBuffer = downloaded
          },
        )
        return {
          ...empty,
          mediaUrl,
          mediaType: message.audio.mime_type,
          preloadedAudioBuffer,
        }
      }
      return empty

    case 'sticker':
      // Stickers are images under the hood. Treat them as such so the
      // MessageBubble renders the <img>. The caller maps the DB
      // content_type to 'image' for the CHECK constraint.
      if (message.sticker?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.sticker.id),
          mediaType: message.sticker.mime_type,
        }
      }
      return empty

    case 'location':
      if (message.location) {
        const loc = message.location
        const locationText = [loc.name, loc.address, `${loc.latitude},${loc.longitude}`]
          .filter(Boolean)
          .join(' - ')
        return { ...empty, contentText: locationText }
      }
      return empty

    case 'reaction':
      return { ...empty, contentText: message.reaction?.emoji || null }

    case 'interactive': {
      // The customer tapped a reply button or a list row on a message
      // we previously sent. Meta delivers `interactive.button_reply` for
      // 3-button messages and `interactive.list_reply` for list messages.
      // Use the human-readable title as contentText so the inbox bubble
      // renders the tap legibly ("Existing customer"), and stash the
      // stable id separately so the Flows engine can route on it.
      const reply =
        message.interactive?.button_reply ?? message.interactive?.list_reply
      if (reply?.id) {
        return {
          ...empty,
          contentText: reply.title || reply.id,
          interactiveReplyId: reply.id,
        }
      }
      return { ...empty, contentText: '[Interactive reply]' }
    }

    case 'button': {
      // Quick-reply tap on a TEMPLATE message. Meta delivers these under
      // their own `button` envelope rather than `interactive` above, so
      // without this case they fell through to `default` and landed in
      // the inbox as "[Unsupported message type: button]" with a null
      // interactiveReplyId — which also meant the Flows engine and the
      // `interactive_reply` automation trigger never saw the tap, so
      // nothing chained off a broadcast reply (issue #478).
      //
      // `payload` is the stable value (the analogue of
      // `button_reply.id`); `text` is the visible label. Prefer the
      // payload for routing and the label for display, each falling
      // back to the other since a template may carry only one.
      const payload = message.button?.payload || null
      const label = message.button?.text || null
      return {
        ...empty,
        contentText: label || payload,
        interactiveReplyId: payload || label,
      }
    }

    default: {
      // Meta hands over `type: 'unsupported'` when WhatsApp itself cannot
      // represent what the customer sent — a view-once photo, a poll, a
      // disappearing message, or anything from an old or unofficial build.
      // No content comes with it and there is no endpoint to fetch it
      // later, so `errors[0]` is the only account of what happened. It was
      // dropped here, leaving agents with a bare "[Unsupported message
      // type: unsupported]" and nothing to act on. Keep the reason both in
      // the visible text and in the same three columns a failed outbound
      // status uses, so it is readable and queryable (issue #535 added
      // them for exactly this kind of loss).
      const reason = message.errors?.[0]
      const detail =
        reason?.error_data?.details || reason?.message || reason?.title
      return {
        ...empty,
        contentText: detail
          ? `[Unsupported message type: ${message.type} — ${detail}]`
          : `[Unsupported message type: ${message.type}]`,
        errorCode: reason?.code ?? null,
        errorTitle: reason?.title ?? null,
        errorDetails: reason?.error_data?.details ?? reason?.message ?? null,
      }
    }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ContactRow = any

interface ContactOutcome {
  contact: ContactRow
  /** True when this call created the row; drives new_contact_created
   *  automation dispatch in processMessage. */
  wasCreated: boolean
}

/**
 * Look a contact up by BSUID. Exact match on the column backing
 * migration 040's unique index — no fuzzy matching, because a BSUID is
 * an opaque identifier with exactly one correct spelling.
 */
async function findContactByWaUserId(
  accountId: string,
  waUserId: string
): Promise<ContactRow | null> {
  const { data, error } = await supabaseAdmin()
    .from('contacts')
    .select('*')
    .eq('account_id', accountId)
    .eq('wa_user_id', waUserId)
    .maybeSingle()

  if (error) {
    console.error('[webhook] BSUID contact lookup failed:', error.message)
    return null
  }
  return data ?? null
}

/**
 * Fields worth writing back onto a contact we just matched, given what
 * this delivery told us. Returns null when nothing changed, so the
 * common case costs no UPDATE.
 *
 * The BSUID backfill is the important one: it stamps the id onto a
 * contact we have only ever known by phone, so the NEXT message from
 * that person — which may well arrive with no phone number at all —
 * still resolves to this same row instead of forking a new one.
 * Likewise a phone backfill upgrades a BSUID-only contact the moment
 * Meta discloses the number, making them reachable by every existing
 * phone-based code path.
 */
function contactIdentityPatch(
  existing: ContactRow,
  identity: WaIdentity
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {}

  // Only ever from a label Meta actually supplied. `identityDisplayName`
  // falls back to the phone number / BSUID, which is the right choice
  // for a brand-new row but would clobber an agent's hand-edited name
  // on every inbound message from a contact with no WhatsApp profile
  // name.
  const name = identity.name || identity.waUsername
  if (name && name !== existing.name) patch.name = name

  if (identity.waUserId && identity.waUserId !== existing.wa_user_id) {
    patch.wa_user_id = identity.waUserId
  }
  if (
    identity.waParentUserId &&
    identity.waParentUserId !== existing.wa_parent_user_id
  ) {
    patch.wa_parent_user_id = identity.waParentUserId
  }
  if (identity.waUsername && identity.waUsername !== existing.wa_username) {
    patch.wa_username = identity.waUsername
  }
  // Only ever fills a blank. An existing number is left alone — the
  // send path's variant retry already owns correcting it, and Meta's
  // formatting differences are not a reason to rewrite it.
  if (identity.phone && !normalizePhone(existing.phone ?? '')) {
    patch.phone = identity.phone
  }

  return Object.keys(patch).length > 0 ? patch : null
}

async function findOrCreateContact(
  accountId: string,
  configOwnerUserId: string,
  identity: WaIdentity
): Promise<ContactOutcome | null> {
  // BSUID first when we have one. It's stable per (user, business
  // portfolio) and, unlike the phone number, Meta will keep sending it
  // — so it's the key that survives a customer adopting a username.
  let existingContact: ContactRow | null = identity.waUserId
    ? await findContactByWaUserId(accountId, identity.waUserId)
    : null

  // Fall back to the phone. The same helper backs the manual contact form
  // and CSV import, so all three paths agree on what "same number"
  // means (issue #212).
  if (!existingContact && identity.phone) {
    existingContact = await findExistingContact(
      supabaseAdmin(),
      accountId,
      identity.phone,
    )
  }

  if (existingContact) {
    const patch = contactIdentityPatch(existingContact, identity)
    if (patch) {
      const { data: updated, error: updateError } = await supabaseAdmin()
        .from('contacts')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', existingContact.id)
        .select()
        .maybeSingle()

      if (updateError) {
        // A BSUID backfill can lose a race with a concurrent delivery
        // that already claimed it for another row. Not fatal — the
        // message still belongs to the contact we matched.
        console.error(
          '[webhook] contact identity backfill failed:',
          updateError.message
        )
      } else if (updated) {
        existingContact = updated
      }
    }
    return { contact: existingContact, wasCreated: false }
  }

  // Create new contact. account_id is the tenancy column;
  // user_id is the NOT NULL FK audit column (no inbound message
  // has a single "user who created" it — we attribute to the
  // WhatsApp config owner as a stable default).
  //
  // `phone` stays NOT NULL in the schema, so a BSUID-only sender is
  // stored with '' — which migration 022's partial unique index
  // tolerates, and migration 040's BSUID index is what keeps them
  // unique instead.
  const { data: newContact, error: createError } = await supabaseAdmin()
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      phone: identity.phone,
      name: identityDisplayName(identity),
      wa_user_id: identity.waUserId,
      wa_parent_user_id: identity.waParentUserId,
      wa_username: identity.waUsername,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery (or another path)
    // created this contact between our lookup and insert, and a unique
    // index (022's phone, or 040's BSUID) rejected the duplicate.
    // Re-resolve the existing row instead of dropping the message.
    if (isUniqueViolation(createError)) {
      const raced = identity.waUserId
        ? await findContactByWaUserId(accountId, identity.waUserId)
        : null
      if (raced) return { contact: raced, wasCreated: false }
      if (identity.phone) {
        const racedByPhone = await findExistingContact(
          supabaseAdmin(),
          accountId,
          identity.phone
        )
        if (racedByPhone) return { contact: racedByPhone, wasCreated: false }
      }
    }
    console.error('Error creating contact:', createError)
    return null
  }

  return { contact: newContact, wasCreated: true }
}

async function findOrCreateConversation(
  accountId: string,
  configOwnerUserId: string,
  contactId: string,
) {
  // Look for an existing conversation in this account, oldest-first.
  //
  // We deliberately do NOT use `.single()` here. `.single()` errors on
  // *both* 0 rows and ≥2 rows, and the old code treated any error as
  // "none found" and inserted a new row. So once two conversations
  // existed for a contact (from a race — Meta retries a delivery, or a
  // batch fans out to concurrent runs), every subsequent inbound
  // message errored on the lookup and created yet another conversation,
  // snowballing into a wall of duplicate chats (issue #363).
  //
  // Ordering oldest-first and taking one row makes the lookup resolve to
  // the same canonical survivor the dedup migration (036) keeps, so any
  // pre-existing duplicates converge instead of compounding.
  const { data: existingRows, error: findError } = await supabaseAdmin()
    .from('conversations')
    .select('*')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('created_at', { ascending: true })
    .limit(1)

  if (findError) {
    console.error('Error finding conversation:', findError)
    return null
  }

  if (existingRows && existingRows.length > 0) {
    return { conversation: existingRows[0], created: false }
  }

  // Create new conversation. Same tenancy + audit split as
  // findOrCreateContact above.
  const { data: newConv, error: createError } = await supabaseAdmin()
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      contact_id: contactId,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery created the
    // conversation between our lookup and insert, and the unique index
    // (migration 036) rejected the duplicate. Re-resolve the winning
    // row instead of dropping the message — mirrors findOrCreateContact.
    if (isUniqueViolation(createError)) {
      const { data: raced } = await supabaseAdmin()
        .from('conversations')
        .select('*')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .order('created_at', { ascending: true })
        .limit(1)
      if (raced && raced.length > 0) {
        return { conversation: raced[0], created: false }
      }
    }
    console.error('Error creating conversation:', createError)
    return null
  }

  return { conversation: newConv, created: true }
}
