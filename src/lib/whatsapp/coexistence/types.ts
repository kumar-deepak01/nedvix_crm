export type WhatsAppConnectionType = 'manual_api' | 'coexistence'

export type CoexistenceStatus =
  | 'pending'
  | 'syncing'
  | 'active'
  | 'disconnected'
  | 'error'

export type CoexistenceSyncStatus =
  | 'pending'
  | 'requested'
  | 'completed'
  | 'declined'
  | 'failed'
  | 'manual_recovery'

export type MessageSource = 'cloud_api' | 'app_echo' | 'history_import'

export interface CoexistenceConnectionPublic {
  id: string
  account_id: string
  status: CoexistenceStatus
  waba_id: string
  phone_number_id: string
  display_phone_number: string | null
  business_id: string | null
  is_on_biz_app: boolean
  platform_type: string | null
  onboarded_at: string | null
  sync_deadline_at: string | null
  contacts_sync_requested_at: string | null
  history_sync_requested_at: string | null
  contacts_sync_status: CoexistenceSyncStatus
  history_sync_status: CoexistenceSyncStatus
  contacts_sync_request_id: string | null
  history_sync_request_id: string | null
  history_progress: number
  last_webhook_at: string | null
  disconnected_reason: string | null
  disconnected_by: string | null
  last_error: string | null
  created_at: string
  updated_at: string
}

export const COEXISTENCE_SYNC_WINDOW_MS = 24 * 60 * 60 * 1000

export const EMBEDDED_SIGNUP_ERRORS: Record<string, string> = {
  '3441069':
    'This phone number is already associated with another WhatsApp account or incompatible Cloud API setup. Use a different WhatsApp Business App number.',
  '3441077':
    "This number can't be connected yet. Keep using it in the WhatsApp Business app and try again later, or use a different number.",
}

export const HISTORY_DECLINED_CODE = 2593109
export const UNSUPPORTED_COEX_MESSAGE_CODE = 131060

export class CoexistenceError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'CoexistenceError'
    this.code = code
    this.status = status
  }
}
