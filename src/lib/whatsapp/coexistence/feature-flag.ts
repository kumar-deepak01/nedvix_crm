import type { SupabaseClient } from '@supabase/supabase-js'

export interface CoexistenceAvailability {
  enabled: boolean
  appId: string | null
  configId: string | null
  configured: boolean
}

/**
 * Feature flag `coexistence_enabled` (default OFF).
 * Checks the workspace's `accounts.coexistence_enabled` column (or the
 * optional `COEXISTENCE_ENABLED=true` global override), plus verifies
 * that `META_APP_ID` and `META_ES_CONFIG_ID` are configured on the server.
 */
export async function getCoexistenceAvailability(
  db: SupabaseClient,
  accountId: string,
): Promise<CoexistenceAvailability> {
  const appId = process.env.META_APP_ID?.trim() || null
  const configId = process.env.META_ES_CONFIG_ID?.trim() || null
  const configured = Boolean(appId && configId && process.env.META_APP_SECRET?.trim())

  if (process.env.COEXISTENCE_ENABLED === 'true') {
    return { enabled: configured, appId, configId, configured }
  }

  const { data } = await db
    .from('accounts')
    .select('coexistence_enabled')
    .eq('id', accountId)
    .maybeSingle()

  const workspaceEnabled = Boolean(
    (data as { coexistence_enabled?: boolean } | null)?.coexistence_enabled,
  )

  return {
    enabled: workspaceEnabled && configured,
    appId: workspaceEnabled ? appId : null,
    configId: workspaceEnabled ? configId : null,
    configured,
  }
}
