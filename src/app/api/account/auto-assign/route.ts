import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

export async function GET() {
  try {
    const ctx = await getCurrentAccount()
    const { data, error } = await ctx.supabase
      .from('accounts')
      .select('auto_assign_enabled')
      .eq('id', ctx.accountId)
      .maybeSingle()

    if (error) {
      return NextResponse.json({ error: 'Failed to load auto-assign setting' }, { status: 500 })
    }

    return NextResponse.json({
      auto_assign_enabled: Boolean(data?.auto_assign_enabled),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole('admin')

    const limit = checkRateLimit(`admin:autoAssign:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as
      | { auto_assign_enabled?: unknown }
      | null
    if (typeof body?.auto_assign_enabled !== 'boolean') {
      return NextResponse.json(
        { error: 'auto_assign_enabled must be a boolean' },
        { status: 400 },
      )
    }

    // Written via service_role because migration 064 blocks direct
    // browser (`authenticated`) updates to `accounts.auto_assign_enabled`.
    const { data, error } = await supabaseAdmin()
      .from('accounts')
      .update({ auto_assign_enabled: body.auto_assign_enabled })
      .eq('id', ctx.accountId)
      .select('auto_assign_enabled')
      .single()

    if (error) {
      return NextResponse.json({ error: 'Failed to update auto-assign setting' }, { status: 500 })
    }

    return NextResponse.json({
      auto_assign_enabled: Boolean(data?.auto_assign_enabled),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
