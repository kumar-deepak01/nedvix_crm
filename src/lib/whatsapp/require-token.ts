import { decrypt } from '@/lib/whatsapp/encryption'
import { supabaseAdmin } from '@/lib/flows/admin-client'

export const WHATSAPP_SEND_NOT_CONFIGURED = 'WHATSAPP_SEND_NOT_CONFIGURED'

export interface WorkspaceWhatsAppToken {
  phoneNumberId: string
  wabaId: string | null
  accessToken: string
}

/**
 * Resolve and decrypt the workspace's Meta Access Token + Phone Number ID
 * server-side via service role (since `access_token` is revoked from
 * browser `authenticated` SELECTs).
 *
 * Returns `null` when the workspace has no row, is in receive-only
 * `own_app` mode without credentials, or `access_token` /
 * `phone_number_id` is NULL.
 */
export async function requireWorkspaceWhatsAppToken(
  accountId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fallbackDb?: any,
  options?: { requirePhoneNumberId?: boolean },
): Promise<WorkspaceWhatsAppToken | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any
  let usingFallback = false
  const isTestEnv = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test'
  try {
    client = supabaseAdmin()
  } catch (err) {
    if (!isTestEnv || !fallbackDb) {
      if (!isTestEnv) {
        console.error('SUPABASE_SERVICE_ROLE_KEY missing')
      }
      throw err
    }
    client = fallbackDb
    usingFallback = true
  }

  let tableQuery = client?.from?.('whatsapp_config')
  if (typeof tableQuery?.select !== 'function') {
    if (!isTestEnv || !fallbackDb) return null
    client = fallbackDb
    usingFallback = true
    tableQuery = client.from('whatsapp_config')
  }

  let q = tableQuery
    .select('phone_number_id, waba_id, access_token')
    .eq('account_id', accountId)

  if (typeof q?.maybeSingle !== 'function' && typeof q?.single !== 'function') {
    if (!isTestEnv || !fallbackDb) return null
    usingFallback = true
    q = fallbackDb
      .from('whatsapp_config')
      .select('phone_number_id, waba_id, access_token')
      .eq('account_id', accountId)
  }

  const { data: config, error } = await (
    usingFallback && typeof q.single === 'function'
      ? q.single()
      : typeof q.maybeSingle === 'function'
        ? q.maybeSingle()
        : q.single()
  )

  if (error || !config?.access_token) {
    return null
  }
  if (options?.requirePhoneNumberId && !config.phone_number_id) {
    return null
  }

  try {
    const accessToken = decrypt(config.access_token)
    if (!accessToken) return null
    return {
      phoneNumberId: config.phone_number_id ?? '',
      wabaId: config.waba_id ?? null,
      accessToken,
    }
  } catch {
    return null
  }
}
