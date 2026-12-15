import type { Deal, LeadFollowup, PipelineStage } from '@/types'
import type { SalesIntelligenceResult } from './analytics-engine'

export type ExportReportType =
  | 'leads'
  | 'temperature'
  | 'agents'
  | 'followups'
  | 'conversion'
  | 'sources'

/**
 * RFC-4180 CSV escaping + formula injection neutralization.
 * Prefixes leading `=`, `+`, `-`, `@`, `\t`, `\r` with a single quote.
 */
export function escapeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) return ''
  let s = String(raw)
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

export function rowsToCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [headers.map(escapeCsvCell).join(',')]
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','))
  }
  return lines.join('\r\n')
}

export function buildPipelineCsvExport(args: {
  reportType: ExportReportType
  deals: Deal[]
  stages: PipelineStage[]
  followups: LeadFollowup[]
  intelligence: SalesIntelligenceResult
}): string {
  const stageMap = new Map(args.stages.map((s) => [s.id, s.name]))

  switch (args.reportType) {
    case 'leads':
      return rowsToCsv(
        [
          'Deal ID',
          'Title',
          'Contact Name',
          'Contact Phone',
          'Stage',
          'Status',
          'Temperature',
          'Score',
          'Source',
          'Assigned Agent',
          'Value',
          'Currency',
          'Created At',
        ],
        args.deals.map((d) => [
          d.id,
          d.title,
          d.contact?.name ?? '',
          d.contact?.phone ?? '',
          stageMap.get(d.stage_id) ?? '',
          d.status ?? 'open',
          d.lead_temperature ?? 'unclassified',
          d.lead_score ?? '',
          d.source ?? 'unknown',
          d.assignee?.full_name ?? d.assignee?.email ?? 'Unassigned',
          d.value ?? 0,
          d.currency ?? '',
          d.created_at,
        ]),
      )

    case 'temperature':
      return rowsToCsv(
        ['Temperature', 'Deal Count', 'Share (%)'],
        (['hot', 'warm', 'cold', 'unclassified'] as const).map((temp) => {
          const count = args.intelligence.distributions.temperature[temp]
          const total = args.intelligence.kpis.totalLeads
          const share = total > 0 ? ((count / total) * 100).toFixed(1) : '0.0'
          return [temp, count, share]
        }),
      )

    case 'agents':
      return rowsToCsv(
        [
          'Agent',
          'Assigned Leads',
          'Open Leads',
          'Hot',
          'Warm',
          'Cold',
          'Won',
          'Lost',
          'Conversion Rate (%)',
          'Follow-ups Completed',
          'Overdue Follow-ups',
          'Avg First Response (min)',
          'Avg Conversion Duration (hrs)',
        ],
        args.intelligence.agentPerformance.map((a) => [
          a.name,
          a.assignedLeads,
          a.openLeads,
          a.hotLeads,
          a.warmLeads,
          a.coldLeads,
          a.wonDeals,
          a.lostDeals,
          a.conversionRate,
          a.followupsCompleted,
          a.overdueFollowups,
          a.avgFirstResponseMinutes ?? '',
          a.avgConversionDurationHours ?? '',
        ]),
      )

    case 'followups':
      return rowsToCsv(
        [
          'Follow-up ID',
          'Title',
          'Deal Title',
          'Contact',
          'Status',
          'Priority',
          'Due At',
          'Overdue',
          'Source',
          'Completed At',
        ],
        args.followups.map((f) => [
          f.id,
          f.title,
          f.deal?.title ?? '',
          f.contact?.name ?? f.contact?.phone ?? '',
          f.status,
          f.priority,
          f.due_at,
          f.is_overdue ? 'Yes' : 'No',
          f.creation_source,
          f.completed_at ?? '',
        ]),
      )

    case 'conversion':
      return rowsToCsv(
        [
          'Stage',
          'Entered Leads',
          'Progressed Leads',
          'Current Leads',
          'Conversion Rate (%)',
          'Drop-off Count',
          'Drop-off Rate (%)',
          'Avg Stage Duration (hrs)',
        ],
        args.intelligence.funnel.stages.map((s) => [
          s.name,
          s.enteredCount,
          s.progressedCount,
          s.currentCount,
          s.conversionRate,
          s.dropOffCount,
          s.dropOffRate,
          s.avgDurationHours ?? '',
        ]),
      )

    case 'sources':
      return rowsToCsv(
        [
          'Source',
          'Total Leads',
          'Qualified Leads',
          'Hot Leads',
          'Won Deals',
          'Conversion Rate (%)',
          'Verified Won Revenue',
        ],
        args.intelligence.sourcePerformance.map((s) => [
          s.source,
          s.leadsCount,
          s.qualifiedCount,
          s.hotCount,
          s.wonCount,
          s.conversionRate,
          s.revenue,
        ]),
      )
  }
}
