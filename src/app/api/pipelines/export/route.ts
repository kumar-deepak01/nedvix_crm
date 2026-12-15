import { NextResponse } from 'next/server'
import { requireModule, toErrorResponse } from '@/lib/auth/account'
import { loadPipelineSalesIntelligence } from '@/lib/pipelines/analytics-loader'
import { buildPipelineCsvExport, type ExportReportType } from '@/lib/pipelines/csv-export'

const VALID_REPORTS = new Set<ExportReportType>([
  'leads',
  'temperature',
  'agents',
  'followups',
  'conversion',
  'sources',
])

export async function GET(request: Request) {
  try {
    const ctx = await requireModule('pipelines', 'viewer')
    const url = new URL(request.url)
    const pipelineId = url.searchParams.get('pipelineId')
    const report = (url.searchParams.get('report') ?? 'leads') as ExportReportType

    if (!pipelineId) {
      return NextResponse.json({ error: 'pipelineId is required' }, { status: 400 })
    }
    if (!VALID_REPORTS.has(report)) {
      return NextResponse.json({ error: 'Invalid report type' }, { status: 400 })
    }

    const loaded = await loadPipelineSalesIntelligence(ctx, {
      pipelineId,
      dateRange: url.searchParams.get('dateRange'),
      fromDate: url.searchParams.get('from'),
      toDate: url.searchParams.get('to'),
      timeZone: url.searchParams.get('tz'),
      compare: false,
      assignedTo: url.searchParams.get('assignedTo'),
      source: url.searchParams.get('source'),
      stageId: url.searchParams.get('stageId'),
    })

    if (!loaded) {
      return NextResponse.json({ error: 'Pipeline not found' }, { status: 404 })
    }

    // Filter deals & follow-ups to the selected period for period-consistent exports
    const { startIso, endIso } = loaded.intelligence.period
    const startMs = startIso ? Date.parse(startIso) : null
    const endMs = endIso ? Date.parse(endIso) : null
    const inPeriod = (iso: string) => {
      const ms = Date.parse(iso)
      if (!Number.isFinite(ms)) return false
      if (startMs !== null && ms < startMs) return false
      if (endMs !== null && ms > endMs) return false
      return true
    }

    const csv = buildPipelineCsvExport({
      reportType: report,
      deals: loaded.deals.filter((d) => inPeriod(d.created_at)),
      stages: loaded.stages,
      followups: loaded.followups.filter((f) => inPeriod(f.due_at)),
      intelligence: loaded.intelligence,
    })

    const filename = `pipeline-${report}-${new Date().toISOString().slice(0, 10)}.csv`
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
