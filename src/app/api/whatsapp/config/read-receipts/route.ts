import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

function supabaseAdmin() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  )
}

export async function GET() {
  try {
    const ctx = await requireRole('viewer')
    const { data, error } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('id, auto_read_receipts')
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (error) {
      // Safe fallback if migration 070 is pending on the target DB
      return NextResponse.json({
        configured: true,
        auto_read_receipts: true,
      })
    }

    return NextResponse.json({
      configured: Boolean(data),
      auto_read_receipts: data?.auto_read_receipts !== false,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as {
      auto_read_receipts?: unknown
    } | null

    if (typeof body?.auto_read_receipts !== 'boolean') {
      return NextResponse.json(
        { error: 'auto_read_receipts must be a boolean' },
        { status: 400 },
      )
    }

    const { data, error } = await supabaseAdmin()
      .from('whatsapp_config')
      .update({
        auto_read_receipts: body.auto_read_receipts,
        updated_at: new Date().toISOString(),
      })
      .eq('account_id', ctx.accountId)
      .select('id, auto_read_receipts')
      .maybeSingle()

    if (error) {
      console.error('[whatsapp/config/read-receipts] update failed:', error.message)
      return NextResponse.json(
        { error: 'Failed to update read receipt setting' },
        { status: 500 },
      )
    }

    if (!data) {
      return NextResponse.json(
        { error: 'WhatsApp is not configured for this workspace' },
        { status: 404 },
      )
    }

    return NextResponse.json({
      auto_read_receipts: data.auto_read_receipts !== false,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
