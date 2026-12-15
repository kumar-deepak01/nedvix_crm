import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

const TRIGGER_EVENTS = [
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
] as const

const ruleConditionsSchema = z.object({
  keywords: z.array(z.string().trim().min(1)).optional(),
  exact_phrases: z.array(z.string().trim().min(1)).optional(),
  whole_word: z.boolean().optional(),
  excluded_keywords: z.array(z.string().trim().min(1)).optional(),
  spelling_variations: z.array(z.string().trim().min(1)).optional(),
  stage_ids: z.array(z.string().uuid()).optional(),
  temperatures: z.array(z.enum(['hot', 'warm', 'cold', 'unclassified'])).optional(),
  min_score: z.number().int().min(0).max(100).nullable().optional(),
  max_score: z.number().int().min(0).max(100).nullable().optional(),
  flow_id: z.string().uuid().nullable().optional(),
  node_key: z.string().trim().max(120).nullable().optional(),
  reply_id: z.string().trim().max(120).nullable().optional(),
})

const ruleActionsSchema = z.object({
  set_temperature: z.enum(['hot', 'warm', 'cold', 'unclassified']).optional(),
  set_score: z.number().int().min(0).max(100).nullable().optional(),
  score_delta: z.number().int().min(-100).max(100).nullable().optional(),
  move_stage_id: z.string().uuid().nullable().optional(),
  allow_backward_stage: z.boolean().optional(),
  create_followup: z
    .object({
      title: z.string().trim().min(1).max(200),
      reason: z.string().trim().max(400).nullable().optional(),
      delay_minutes: z.number().int().min(0).max(43200).optional(),
      priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
    })
    .nullable()
    .optional(),
  notify_assigned_agent: z.boolean().optional(),
  notify_admins: z.boolean().optional(),
  send_whatsapp_followup: z
    .object({
      delay_minutes: z.number().int().min(0).max(43200).optional(),
      template_name: z.string().trim().max(120).nullable().optional(),
      template_language: z.string().trim().max(20).nullable().optional(),
      message_text: z.string().trim().max(1024).nullable().optional(),
    })
    .nullable()
    .optional(),
})

const createRuleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(400).nullable().optional(),
  trigger_event: z.enum(TRIGGER_EVENTS).default('customer_message'),
  condition_logic: z.enum(['AND', 'OR']).default('OR'),
  conditions: ruleConditionsSchema.default({}),
  actions: ruleActionsSchema.default({}),
  priority: z.number().int().min(1).max(10000).default(100),
  stop_on_match: z.boolean().default(true),
  is_active: z.boolean().default(true),
  is_greeting_rule: z.boolean().default(false),
})

export async function GET() {
  try {
    const ctx = await requireRole('viewer')
    const { data, error } = await ctx.supabase
      .from('lead_intelligence_rules')
      .select('*')
      .eq('account_id', ctx.accountId)
      .order('priority', { ascending: true })
      .order('created_at', { ascending: true })

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ rules: data ?? [] })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const raw = await request.json().catch(() => null)
    const parsed = createRuleSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid rule payload' },
        { status: 400 },
      )
    }

    const input = parsed.data
    if (input.actions.move_stage_id) {
      const { data: stage } = await ctx.supabase
        .from('pipeline_stages')
        .select('id, pipelines!inner(account_id)')
        .eq('id', input.actions.move_stage_id)
        .eq('pipelines.account_id', ctx.accountId)
        .maybeSingle()
      if (!stage) {
        return NextResponse.json({ error: 'Target stage does not belong to this organization' }, { status: 400 })
      }
    }

    const { data, error } = await ctx.supabase
      .from('lead_intelligence_rules')
      .insert({
        account_id: ctx.accountId,
        ...input,
      })
      .select('*')
      .single()

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ rule: data }, { status: 201 })
  } catch (error) {
    return toErrorResponse(error)
  }
}
