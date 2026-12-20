import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { executeScheduledLeadJob, type ScheduledJobRow } from '@/lib/pipelines/followups'
import { runFollowupReminderSweep, runLeadDecaySweep } from '@/lib/pipelines/aging-and-decay'
import { recoverMissedInboundMessages } from '@/lib/pipelines/recovery'
import { processPendingMetaConversionEvents } from '@/lib/integrations/meta-ads/delivery'
import { processPendingBusinessEvents } from '@/lib/integrations/conversion-engine/engine'
import { processIntegrationActionLogs } from '@/lib/integrations/core/worker'
import { isAccountModuleEnabled } from '@/lib/platform/entitlements'

function safeEqual(aRaw: string | null, bRaw: string | undefined): boolean {
  if (!aRaw || !bRaw) return false
  const a = Buffer.from(aRaw, 'utf8')
  const b = Buffer.from(bRaw, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * Supports:
 *   1. `x-cron-secret: <AUTOMATION_CRON_SECRET>` (external scheduler / existing CRM pattern)
 *   2. `Authorization: Bearer <CRON_SECRET>` (Vercel Cron standard header)
 */
function verifyCronSecret(request: Request): boolean {
  const customHeader = request.headers.get('x-cron-secret')
  if (safeEqual(customHeader, process.env.AUTOMATION_CRON_SECRET)) {
    return true
  }

  const authHeader = request.headers.get('authorization')
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim()
    if (safeEqual(token, process.env.CRON_SECRET)) {
      return true
    }
  }

  return false
}

export async function GET(request: Request) {
  if (!process.env.AUTOMATION_CRON_SECRET && !process.env.CRON_SECRET) {
    return NextResponse.json(
      { error: 'Cron secret is not configured (set AUTOMATION_CRON_SECRET or CRON_SECRET)' },
      { status: 500 },
    )
  }
  if (!verifyCronSecret(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const now = new Date()
  let jobsClaimed = 0
  let jobsCompleted = 0
  let jobsSkipped = 0
  let jobsRescheduled = 0
  let jobsFailed = 0

  const db = supabaseAdmin()
  try {
    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_lead_scheduled_jobs',
      { p_limit: 50, p_lock_seconds: 120 },
    )

    if (!claimErr && Array.isArray(claimed)) {
      jobsClaimed = claimed.length
      for (const job of claimed as ScheduledJobRow[]) {
        if (!(await isAccountModuleEnabled(job.account_id, 'pipelines'))) {
          jobsSkipped += 1
          continue
        }
        const res = await executeScheduledLeadJob(db, job, now)
        if (res.outcome === 'completed') jobsCompleted += 1
        else if (res.outcome === 'skipped') jobsSkipped += 1
        else if (res.outcome === 'rescheduled') jobsRescheduled += 1
        else jobsFailed += 1
      }
    }

    const [decay, reminders, recovery, businessEvents, metaConversions, integrationJobs] = await Promise.all([
      runLeadDecaySweep(db, now),
      runFollowupReminderSweep(db, now),
      recoverMissedInboundMessages(db, now),
      processPendingBusinessEvents(db, now),
      processPendingMetaConversionEvents(db, now),
      processIntegrationActionLogs(db, now, 25),
    ])

    return NextResponse.json({
      ok: true,
      jobsClaimed,
      jobsCompleted,
      jobsSkipped,
      jobsRescheduled,
      jobsFailed,
      decay,
      reminders,
      recovery,
      businessEvents,
      metaConversions,
      integrationJobs,
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Lead intelligence cron failed' },
      { status: 500 },
    )
  }
}
