import type { SupabaseClient } from '@supabase/supabase-js'
import { encrypt } from '@/lib/whatsapp/encryption'
import {
  listWabaPhoneNumbers,
  subscribeWabaToApp,
} from '@/lib/whatsapp/meta-api'
import { phoneNumberBelongsToWaba } from '@/lib/whatsapp/waba-pairing'
import {
  exchangeEmbeddedSignupCode,
  getCoexistencePhoneStatus,
} from './meta-client'
import {
  COEXISTENCE_SYNC_WINDOW_MS,
  CoexistenceError,
  type CoexistenceConnectionPublic,
} from './types'

export const COEXISTENCE_PUBLIC_COLUMNS =
  'id, account_id, status, waba_id, phone_number_id, display_phone_number, business_id, is_on_biz_app, platform_type, onboarded_at, sync_deadline_at, contacts_sync_requested_at, history_sync_requested_at, contacts_sync_status, history_sync_status, contacts_sync_request_id, history_sync_request_id, history_progress, last_webhook_at, disconnected_reason, disconnected_by, last_error, created_at, updated_at'

export interface CompleteCoexistenceInput {
  accountId: string
  userId: string
  code: string
  wabaId: string
  phoneNumberId: string
  businessId?: string | null
}

export interface CompleteCoexistenceResult {
  connection: CoexistenceConnectionPublic
  requiresSwitchConfirmation: boolean
  activatedImmediately: boolean
}

/**
 * Server-side completion of Meta Embedded Signup for Coexistence:
 * 1. Exchanges auth `code` using server `META_APP_ID` + `META_APP_SECRET`.
 * 2. Verifies WABA phone ownership & subscribes app to WABA.
 * 3. Verifies `is_on_biz_app` / `platform_type` via Graph API.
 * 4. NEVER calls `/register` or `/deregister`.
 * 5. Encrypts token with AES-256-GCM and stores in `whatsapp_coexistence_connections`.
 * 6. Activates in `whatsapp_config` ONLY if no active/manual connection exists;
 *    otherwise returns `requiresSwitchConfirmation: true` so the user confirms first.
 */
export async function completeCoexistenceOnboarding(
  adminDb: SupabaseClient,
  input: CompleteCoexistenceInput,
): Promise<CompleteCoexistenceResult> {
  const appId = process.env.META_APP_ID?.trim()
  const appSecret = process.env.META_APP_SECRET?.trim()
  if (!appId || !appSecret) {
    throw new CoexistenceError(
      'meta_not_configured',
      'META_APP_ID and META_APP_SECRET must be configured on the server.',
      500,
    )
  }

  // Prevent claiming a phone_number_id already owned by another workspace
  const { data: otherConfig } = await adminDb
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', input.phoneNumberId)
    .neq('account_id', input.accountId)
    .maybeSingle()

  if (otherConfig) {
    throw new CoexistenceError(
      'number_claimed_by_other_workspace',
      'This WhatsApp phone number is already connected to another workspace.',
      409,
    )
  }

  const { data: otherCoex } = await adminDb
    .from('whatsapp_coexistence_connections')
    .select('account_id')
    .eq('phone_number_id', input.phoneNumberId)
    .neq('account_id', input.accountId)
    .maybeSingle()

  if (otherCoex) {
    throw new CoexistenceError(
      'number_claimed_by_other_workspace',
      'This WhatsApp phone number is already connected to another workspace.',
      409,
    )
  }

  // 1. Exchange code server-side
  const { accessToken } = await exchangeEmbeddedSignupCode({
    code: input.code,
    appId,
    appSecret,
  })

  // 2. Verify phone_number_id belongs to waba_id
  const wabaNumbers = await listWabaPhoneNumbers({
    wabaId: input.wabaId,
    accessToken,
  })
  if (!phoneNumberBelongsToWaba(wabaNumbers, input.phoneNumberId)) {
    throw new CoexistenceError(
      'waba_phone_mismatch',
      'The selected phone number does not belong to the verified WhatsApp Business Account.',
      400,
    )
  }

  // 3. Subscribe app to WABA (never /register)
  await subscribeWabaToApp({ wabaId: input.wabaId, accessToken })

  // 4. Verify Coexistence status (is_on_biz_app & platform_type)
  const phoneStatus = await getCoexistencePhoneStatus({
    phoneNumberId: input.phoneNumberId,
    accessToken,
  })

  if (!phoneStatus.is_on_biz_app || phoneStatus.platform_type !== 'CLOUD_API') {
    throw new CoexistenceError(
      'not_coexistence_eligible',
      `Number is not in Coexistence state (is_on_biz_app=${String(phoneStatus.is_on_biz_app)}, platform_type=${String(phoneStatus.platform_type)}).`,
      400,
    )
  }

  const now = new Date()
  const deadline = new Date(now.getTime() + COEXISTENCE_SYNC_WINDOW_MS)
  const encryptedToken = encrypt(accessToken)

  const { data: existingCoex } = await adminDb
    .from('whatsapp_coexistence_connections')
    .select('id, onboarded_at, sync_deadline_at')
    .eq('account_id', input.accountId)
    .eq('phone_number_id', input.phoneNumberId)
    .maybeSingle()

  const rowPayload = {
    account_id: input.accountId,
    created_by: input.userId,
    status: 'syncing',
    waba_id: input.wabaId,
    phone_number_id: input.phoneNumberId,
    display_phone_number: phoneStatus.display_phone_number ?? null,
    business_id: input.businessId ?? null,
    is_on_biz_app: Boolean(phoneStatus.is_on_biz_app),
    platform_type: phoneStatus.platform_type ?? null,
    access_token: encryptedToken,
    onboarded_at: existingCoex?.onboarded_at ?? now.toISOString(),
    sync_deadline_at: existingCoex?.sync_deadline_at ?? deadline.toISOString(),
    disconnected_reason: null,
    disconnected_by: null,
    last_error: null,
    updated_at: now.toISOString(),
  }

  const { data: savedCoex, error: saveErr } = existingCoex
    ? await adminDb
        .from('whatsapp_coexistence_connections')
        .update(rowPayload)
        .eq('id', existingCoex.id)
        .select(COEXISTENCE_PUBLIC_COLUMNS)
        .single()
    : await adminDb
        .from('whatsapp_coexistence_connections')
        .insert(rowPayload)
        .select(COEXISTENCE_PUBLIC_COLUMNS)
        .single()

  if (saveErr || !savedCoex) {
    throw new CoexistenceError(
      'db_error',
      'Failed to save Coexistence connection.',
      500,
    )
  }

  const { data: existingConfig } = await adminDb
    .from('whatsapp_config')
    .select('id, connection_type, status')
    .eq('account_id', input.accountId)
    .maybeSingle()

  // Only auto-activate when workspace has NO existing whatsapp_config row
  // (or is already on this coexistence connection). Otherwise require confirmation!
  const hasExistingManual =
    existingConfig && existingConfig.connection_type === 'manual_api'

  if (!hasExistingManual) {
    const configPayload = {
      user_id: input.userId,
      account_id: input.accountId,
      phone_number_id: input.phoneNumberId,
      waba_id: input.wabaId,
      access_token: encryptedToken,
      connection_type: 'coexistence',
      coexistence_connection_id: savedCoex.id,
      status: 'connected',
      connected_at: now.toISOString(),
      subscribed_apps_at: now.toISOString(),
      last_registration_error: null,
      updated_at: now.toISOString(),
    }

    if (existingConfig) {
      await adminDb
        .from('whatsapp_config')
        .update(configPayload)
        .eq('id', existingConfig.id)
    } else {
      await adminDb.from('whatsapp_config').insert(configPayload)
    }
  }

  return {
    connection: savedCoex as CoexistenceConnectionPublic,
    requiresSwitchConfirmation: Boolean(hasExistingManual),
    activatedImmediately: !hasExistingManual,
  }
}
