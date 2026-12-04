import { MetaApiError, assertNotCoexistenceRegistration } from '@/lib/whatsapp/meta-api'

const COEX_GRAPH_VERSION = process.env.META_COEXISTENCE_API_VERSION || 'v21.0'
const COEX_GRAPH_BASE = `https://graph.facebook.com/${COEX_GRAPH_VERSION}`

export interface CoexistencePhoneStatus {
  id: string
  display_phone_number?: string
  verified_name?: string
  is_on_biz_app?: boolean
  platform_type?: string
}

export interface SmbAppDataSyncResult {
  request_id: string
}

async function parseGraphJson<T>(res: Response, fallbackMsg: string): Promise<T> {
  const json = (await res.json().catch(() => null)) as
    | (T & {
        error?: {
          message?: string
          code?: number
          error_subcode?: number
          type?: string
          fbtrace_id?: string
          error_data?: { details?: string }
        }
      })
    | null

  if (!res.ok || !json || json.error) {
    const e = json?.error
    throw new MetaApiError(e?.message || fallbackMsg, {
      code: e?.code ?? null,
      subcode: e?.error_subcode ?? null,
      type: e?.type ?? null,
      fbtraceId: e?.fbtrace_id ?? null,
      httpStatus: res.status,
      details: e?.error_data?.details ?? null,
    })
  }
  return json
}

/**
 * Exchange Embedded Signup authorization `code` for a business token
 * server-side using `META_APP_ID` and `META_APP_SECRET`.
 * Never log or expose the returned access token.
 */
export async function exchangeEmbeddedSignupCode(args: {
  code: string
  appId: string
  appSecret: string
}): Promise<{ accessToken: string }> {
  const url = new URL(`${COEX_GRAPH_BASE}/oauth/access_token`)
  url.searchParams.set('client_id', args.appId)
  url.searchParams.set('client_secret', args.appSecret)
  url.searchParams.set('code', args.code)

  const res = await fetch(url.toString(), { method: 'GET' })
  const data = await parseGraphJson<{ access_token?: string }>(
    res,
    `Failed to exchange Embedded Signup code (${res.status})`,
  )
  if (!data.access_token) {
    throw new MetaApiError('Meta OAuth exchange did not return an access_token', {
      httpStatus: 502,
    })
  }
  return { accessToken: data.access_token }
}

/**
 * Verify phone number Coexistence state:
 * `GET /{phone_number_id}?fields=is_on_biz_app,platform_type,display_phone_number,verified_name`
 */
export async function getCoexistencePhoneStatus(args: {
  phoneNumberId: string
  accessToken: string
}): Promise<CoexistencePhoneStatus> {
  const url = `${COEX_GRAPH_BASE}/${encodeURIComponent(args.phoneNumberId)}?fields=is_on_biz_app,platform_type,display_phone_number,verified_name`
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${args.accessToken}` },
  })
  return parseGraphJson<CoexistencePhoneStatus>(
    res,
    `Failed to fetch phone Coexistence status (${res.status})`,
  )
}

/**
 * Trigger one-shot Coexistence sync:
 * `POST /{phone_number_id}/smb_app_data`
 *   - sync_type: 'smb_app_state_sync' (contacts)
 *   - sync_type: 'history' (up to 180 days)
 */
export async function triggerSmbAppDataSync(args: {
  phoneNumberId: string
  accessToken: string
  syncType: 'smb_app_state_sync' | 'history'
}): Promise<SmbAppDataSyncResult> {
  assertNotCoexistenceRegistration('coexistence', 'register')
  const url = `${COEX_GRAPH_BASE}/${encodeURIComponent(args.phoneNumberId)}/smb_app_data`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${args.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      sync_type: args.syncType,
    }),
  })
  const data = await parseGraphJson<{ request_id?: string }>(
    res,
    `Failed to trigger ${args.syncType} (${res.status})`,
  )
  return { request_id: data.request_id ?? '' }
}
