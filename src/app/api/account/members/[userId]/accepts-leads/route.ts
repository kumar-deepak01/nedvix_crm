import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { canManageMembers } from '@/lib/auth/roles'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const ctx = await getCurrentAccount()
    const { userId } = await params

    if (ctx.role === 'viewer') {
      return NextResponse.json({ error: 'Viewers cannot receive leads' }, { status: 403 })
    }
    if (!canManageMembers(ctx.role) && ctx.userId !== userId) {
      return NextResponse.json(
        { error: 'You can only update your own lead preference' },
        { status: 403 },
      )
    }

    const limit = checkRateLimit(`member:acceptsLeads:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as
      | { accepts_leads?: unknown }
      | null
    if (typeof body?.accepts_leads !== 'boolean') {
      return NextResponse.json({ error: 'accepts_leads must be a boolean' }, { status: 400 })
    }

    // Updated via service_role so admin/owner can toggle teammates without
    // loosening `profiles_update` RLS (which restricts browser writes to self).
    const { data, error } = await supabaseAdmin()
      .from('profiles')
      .update({ accepts_leads: body.accepts_leads })
      .eq('account_id', ctx.accountId)
      .eq('user_id', userId)
      .select('user_id, accepts_leads')
      .maybeSingle()

    if (error) {
      return NextResponse.json({ error: 'Failed to update lead preference' }, { status: 500 })
    }
    if (!data) {
      return NextResponse.json({ error: 'Member not found' }, { status: 404 })
    }

    return NextResponse.json({
      user_id: data.user_id,
      accepts_leads: Boolean(data.accepts_leads),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
