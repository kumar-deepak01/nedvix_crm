import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { simulateRules } from '@/lib/pipelines/rules-engine'
import type { LeadIntelligenceRule, PipelineStage } from '@/types'

const simulateSchema = z.object({
  messageText: z.string().max(4000),
  triggerEvent: z
    .enum([
      'customer_message',
      'new_enquiry',
      'appointment_created',
      'appointment_confirmed',
      'appointment_rescheduled',
      'appointment_cancelled',
      'appointment_completed',
      'appointment_no_show',
      'flow_completed',
      'flow_button_clicked',
      'flow_list_selected',
      'lead_reengaged',
    ])
    .default('customer_message'),
  pipelineId: z.string().uuid().optional(),
  stageId: z.string().uuid().nullable().optional(),
  temperature: z.enum(['hot', 'warm', 'cold', 'unclassified']).default('unclassified'),
  score: z.number().int().min(0).max(100).nullable().default(null),
})

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('viewer')
    const raw = await request.json().catch(() => null)
    const parsed = simulateSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid simulation input' },
        { status: 400 },
      )
    }

    const input = parsed.data
    const [rulesRes, stagesRes] = await Promise.all([
      ctx.supabase
        .from('lead_intelligence_rules')
        .select('*')
        .eq('account_id', ctx.accountId)
        .order('priority', { ascending: true }),
      input.pipelineId
        ? ctx.supabase
            .from('pipeline_stages')
            .select('id, pipeline_id, name, position, color, is_won, is_lost, sla_hours, created_at, pipelines!inner(account_id)')
            .eq('pipeline_id', input.pipelineId)
            .eq('pipelines.account_id', ctx.accountId)
            .order('position', { ascending: true })
        : Promise.resolve({ data: [] }),
    ])

    const rules = (rulesRes.data ?? []) as LeadIntelligenceRule[]
    const stages = (stagesRes.data ?? []) as PipelineStage[]

    const result = simulateRules({
      messageText: input.messageText,
      triggerEvent: input.triggerEvent,
      currentTemperature: input.temperature,
      currentScore: input.score,
      currentStageId: input.stageId ?? null,
      stages,
      rules,
    })

    const followups: Array<{
      ruleName: string
      title: string
      delayMinutes: number
      priority: string
    }> = []
    const notifications: Array<{
      ruleName: string
      notifyAssignedAgent: boolean
      notifyAdmins: boolean
    }> = []
    const whatsappFollowups: Array<{
      ruleName: string
      delayMinutes: number
      templateName: string | null
      messageText: string | null
    }> = []

    for (const m of result.matchedRules) {
      const actions = m.rule?.actions
      if (!actions) continue
      if (actions.create_followup?.title) {
        followups.push({
          ruleName: m.ruleName,
          title: actions.create_followup.title,
          delayMinutes: Number(actions.create_followup.delay_minutes ?? 0),
          priority: actions.create_followup.priority ?? 'medium',
        })
      }
      if (actions.notify_assigned_agent || actions.notify_admins) {
        notifications.push({
          ruleName: m.ruleName,
          notifyAssignedAgent: Boolean(actions.notify_assigned_agent),
          notifyAdmins: Boolean(actions.notify_admins),
        })
      }
      if (
        actions.send_whatsapp_followup &&
        (actions.send_whatsapp_followup.template_name ||
          actions.send_whatsapp_followup.message_text)
      ) {
        whatsappFollowups.push({
          ruleName: m.ruleName,
          delayMinutes: Number(actions.send_whatsapp_followup.delay_minutes ?? 0),
          templateName: actions.send_whatsapp_followup.template_name ?? null,
          messageText: actions.send_whatsapp_followup.message_text ?? null,
        })
      }
    }

    return NextResponse.json({
      simulation: {
        ...result,
        followups,
        notifications,
        whatsappFollowups,
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
