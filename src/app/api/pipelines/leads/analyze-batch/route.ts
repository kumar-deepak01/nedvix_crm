import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { DATE_RANGE_PRESETS, resolveDateRangeBounds, type DateRangePreset } from '@/lib/pipelines/date-range'
import { checkAiClassificationQuota, runAiLeadClassificationForDeal } from '@/lib/pipelines/ai-classifier'

const batchSchema = z.object({
  pipelineId: z.string().uuid(),
  dealIds: z.array(z.string().uuid()).max(50).optional(),
  dateRange: z.enum(DATE_RANGE_PRESETS).default('today'),
  fromDate: z.string().nullable().optional(),
  toDate: z.string().nullable().optional(),
  timeZone: z.string().optional(),
  preview: z.boolean().default(true),
  confirmed: z.boolean().optional(),
})

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const raw = await request.json().catch(() => null)
    const parsed = batchSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid batch analyze request' },
        { status: 400 },
      )
    }

    const input = parsed.data
    const { data: settings } = await ctx.supabase
      .from('lead_intelligence_settings')
      .select(
        'is_enabled, classification_mode, ai_classification_enabled, ai_daily_limit, ai_monthly_limit',
      )
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    const cfg = settings as {
      is_enabled?: boolean
      classification_mode?: string
      ai_classification_enabled?: boolean
      ai_daily_limit?: number
      ai_monthly_limit?: number
    } | null

    if (!cfg?.is_enabled || !cfg?.ai_classification_enabled || cfg.classification_mode === 'rule_based') {
      return NextResponse.json(
        { error: 'Enable AI classification (Hybrid or Full AI mode) in Lead Intelligence Settings first.' },
        { status: 409 },
      )
    }

    let query = ctx.supabase
      .from('deals')
      .select('id, conversation_id, created_at')
      .eq('account_id', ctx.accountId)
      .eq('pipeline_id', input.pipelineId)
      .eq('status', 'open')
      .not('conversation_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(25)

    if (input.dealIds && input.dealIds.length > 0) {
      query = query.in('id', input.dealIds)
    } else {
      const bounds = resolveDateRangeBounds({
        preset: input.dateRange as DateRangePreset,
        timeZone: input.timeZone ?? 'UTC',
        fromDate: input.fromDate,
        toDate: input.toDate,
      })
      if (bounds.startIso) query = query.gte('created_at', bounds.startIso)
      if (bounds.endIso) query = query.lte('created_at', bounds.endIso)
    }

    const { data: deals, error: dealsErr } = await query
    if (dealsErr) {
      return NextResponse.json({ error: dealsErr.message }, { status: 500 })
    }

    const eligibleDeals = (deals ?? []) as Array<{ id: string }>
    const dailyLimit = cfg.ai_daily_limit ?? 100
    const monthlyLimit = cfg.ai_monthly_limit ?? 2000
    const quota = await checkAiClassificationQuota(ctx.supabase, ctx.accountId, dailyLimit, monthlyLimit)

    if (input.preview || input.confirmed !== true) {
      return NextResponse.json({
        preview: true,
        eligibleCount: eligibleDeals.length,
        mode: cfg.classification_mode,
        estimatedRequests: eligibleDeals.length,
        dailyLimit,
        monthlyLimit,
        dailyRemaining: Math.max(0, dailyLimit - quota.dailyUsed),
        monthlyRemaining: Math.max(0, monthlyLimit - quota.monthlyUsed),
      })
    }

    const admin = supabaseAdmin()
    const results: Array<{ dealId: string; status: string; reason?: string }> = []
    for (const d of eligibleDeals) {
      const r = await runAiLeadClassificationForDeal(admin, {
        accountId: ctx.accountId,
        dealId: d.id,
        mode: 'manual',
        actorUserId: ctx.userId,
      })
      results.push({ dealId: d.id, status: r.status, reason: r.reason })
      if (r.reason === 'daily_quota_exhausted' || r.reason === 'monthly_quota_exhausted') {
        break
      }
    }

    return NextResponse.json({
      preview: false,
      processedCount: results.length,
      results,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
