import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { getCoexistenceAvailability } from '@/lib/whatsapp/coexistence/feature-flag'
import { COEXISTENCE_PUBLIC_COLUMNS } from '@/lib/whatsapp/coexistence/complete'

/**
 * GET /api/whatsapp/coexistence/status
 * Returns feature-flag availability, public Coexistence connection state
 * (never tokens), active connection_type, and whether a Manual API backup
 * exists for rollback.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()

    const availability = await getCoexistenceAvailability(supabase, accountId)

    const [{ data: coex }, { data: activeConfig }, { data: backup }] =
      await Promise.all([
        supabase
          .from('whatsapp_coexistence_connections')
          .select(COEXISTENCE_PUBLIC_COLUMNS)
          .eq('account_id', accountId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from('whatsapp_config')
          .select('connection_type, phone_number_id, status')
          .eq('account_id', accountId)
          .maybeSingle(),
        supabase
          .from('whatsapp_connection_backups')
          .select('phone_number_id, waba_id, updated_at')
          .eq('account_id', accountId)
          .maybeSingle(),
      ])

    return NextResponse.json({
      availability,
      connection: coex ?? null,
      activeConfig: activeConfig ?? null,
      hasManualBackup: Boolean(backup),
      manualBackup: backup ?? null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
