import { NextResponse } from 'next/server'
import { requireModule, toErrorResponse } from '@/lib/auth/account'
import { loadPipelineSalesIntelligence } from '@/lib/pipelines/analytics-loader'

export async function GET(request: Request) {
  try {
    const ctx = await requireModule('pipelines', 'viewer')
    const url = new URL(request.url)
    const pipelineId = url.searchParams.get('pipelineId')
    if (!pipelineId) {
      return NextResponse.json({ error: 'pipelineId is required' }, { status: 400 })
    }

    const loaded = await loadPipelineSalesIntelligence(ctx, {
      pipelineId,
      dateRange: url.searchParams.get('dateRange'),
      fromDate: url.searchParams.get('from'),
      toDate: url.searchParams.get('to'),
      timeZone: url.searchParams.get('tz'),
      compare: url.searchParams.get('compare') === 'true',
      assignedTo: url.searchParams.get('assignedTo'),
      source: url.searchParams.get('source'),
      stageId: url.searchParams.get('stageId'),
    })

    if (!loaded) {
      return NextResponse.json({ error: 'Pipeline not found' }, { status: 404 })
    }

    return NextResponse.json({ intelligence: loaded.intelligence })
  } catch (error) {
    return toErrorResponse(error)
  }
}
