import type {
  LeadFollowupPriority,
  LeadRuleTriggerEvent,
  LeadTemperature,
} from '@/types'

export interface PipelineTemplateStageDef {
  name: string
  color: string
  is_won?: boolean
  is_lost?: boolean
}

export interface PipelineTemplateRuleDef {
  name: string
  trigger_event: LeadRuleTriggerEvent
  keywords: string[]
  excluded_keywords?: string[]
  set_temperature?: LeadTemperature
  score_delta?: number
  target_stage_name?: string
  priority: number
  followup?: {
    title: string
    delay_minutes: number
    priority: LeadFollowupPriority
  }
  notify_assigned_agent?: boolean
  notify_admins?: boolean
}

export interface PipelineTemplateDef {
  id: string
  industry: string
  name: string
  description: string
  isCustom?: boolean
  stages: PipelineTemplateStageDef[]
  suggestedRules: PipelineTemplateRuleDef[]
}

export const PIPELINE_TEMPLATES: PipelineTemplateDef[] = [
  {
    id: 'education_admission',
    industry: 'Education & Coaching',
    name: 'Education & Admission',
    description:
      'Track student enquiries from counselling and demo classes through admission confirmation.',
    stages: [
      { name: 'New Enquiry', color: '#3b82f6' },
      { name: 'Counselling Pending', color: '#6366f1' },
      { name: 'Qualified Lead', color: '#eab308' },
      { name: 'Demo Booked', color: '#f97316' },
      { name: 'Demo Attended', color: '#8b5cf6' },
      { name: 'Admission Follow-up', color: '#06b6d4' },
      { name: 'Admission Confirmed', color: '#22c55e', is_won: true },
      { name: 'Lost / Not Interested', color: '#64748b', is_lost: true },
    ],
    suggestedRules: [
      {
        name: 'Demo Class Request',
        trigger_event: 'customer_message',
        keywords: [
          'book demo',
          'demo class',
          'trial class',
          'demo chahiye',
          'demo lena hai',
          'डेमो चाहिए',
        ],
        excluded_keywords: ['cancel', 'not interested', 'nahi chahiye'],
        set_temperature: 'hot',
        score_delta: 25,
        // Demo interest qualifies the lead; Demo Booked requires a verified booking event
        target_stage_name: 'Qualified Lead',
        priority: 10,
        followup: {
          title: 'Call student to confirm demo slot',
          delay_minutes: 60,
          priority: 'high',
        },
        notify_assigned_agent: true,
        notify_admins: true,
      },
      {
        name: 'Demo Appointment Booked',
        trigger_event: 'appointment_created',
        keywords: [],
        set_temperature: 'hot',
        score_delta: 15,
        target_stage_name: 'Demo Booked',
        priority: 12,
        notify_assigned_agent: true,
      },
      {
        name: 'Demo Attended',
        trigger_event: 'appointment_completed',
        keywords: [],
        set_temperature: 'hot',
        score_delta: 20,
        target_stage_name: 'Demo Attended',
        priority: 14,
        followup: {
          title: 'Follow up for admission decision after demo',
          delay_minutes: 120,
          priority: 'high',
        },
        notify_assigned_agent: true,
      },
      {
        name: 'Fees & Course Details Enquiry',
        trigger_event: 'customer_message',
        keywords: ['fees', 'fee structure', 'course details', 'batch', 'syllabus', 'kitna'],
        set_temperature: 'warm',
        score_delta: 15,
        target_stage_name: 'Qualified Lead',
        priority: 25,
        followup: {
          title: 'Share course brochure & fee details',
          delay_minutes: 120,
          priority: 'medium',
        },
        notify_assigned_agent: true,
      },
    ],
  },
  {
    id: 'sales_business',
    industry: 'B2B & General Sales',
    name: 'Sales & Business',
    description:
      'Classic deal pipeline from initial contact and qualification to proposal, negotiation, and close.',
    stages: [
      { name: 'New Lead', color: '#3b82f6' },
      { name: 'Contacted', color: '#6366f1' },
      { name: 'Qualified', color: '#eab308' },
      { name: 'Proposal Sent', color: '#f97316' },
      { name: 'Negotiation', color: '#8b5cf6' },
      { name: 'Won', color: '#22c55e', is_won: true },
      { name: 'Lost', color: '#64748b', is_lost: true },
    ],
    suggestedRules: [
      {
        name: 'Purchase & Quote Ready',
        trigger_event: 'customer_message',
        keywords: ['buy', 'order', 'proposal', 'quotation', 'send invoice', 'payment link'],
        excluded_keywords: ['cancel', 'refund'],
        set_temperature: 'hot',
        score_delta: 30,
        target_stage_name: 'Proposal Sent',
        priority: 10,
        followup: {
          title: 'Send formal proposal and follow up',
          delay_minutes: 60,
          priority: 'high',
        },
        notify_assigned_agent: true,
      },
      {
        name: 'Pricing Enquiry',
        trigger_event: 'customer_message',
        keywords: ['price', 'pricing', 'cost', 'charges', 'rate', 'kitna'],
        set_temperature: 'warm',
        score_delta: 15,
        target_stage_name: 'Qualified',
        priority: 25,
        followup: {
          title: 'Qualify budget and timeline',
          delay_minutes: 240,
          priority: 'medium',
        },
      },
    ],
  },
  {
    id: 'healthcare_clinics',
    industry: 'Healthcare & Clinics',
    name: 'Healthcare & Clinics',
    description:
      'Manage patient enquiries, consultations, clinic visits, and post-visit treatment follow-ups.',
    stages: [
      { name: 'New Enquiry', color: '#3b82f6' },
      { name: 'Consultation Pending', color: '#6366f1' },
      { name: 'Appointment Booked', color: '#f97316' },
      { name: 'Visited', color: '#8b5cf6' },
      { name: 'Treatment Follow-up', color: '#06b6d4' },
      { name: 'Completed', color: '#22c55e', is_won: true },
      { name: 'Lost', color: '#64748b', is_lost: true },
    ],
    suggestedRules: [
      {
        name: 'Appointment Booking Request',
        trigger_event: 'customer_message',
        keywords: ['appointment', 'book slot', 'doctor', 'consultation', 'checkup', 'timings'],
        excluded_keywords: ['cancel'],
        set_temperature: 'hot',
        score_delta: 25,
        target_stage_name: 'Consultation Pending',
        priority: 10,
        followup: {
          title: 'Confirm doctor availability and book appointment',
          delay_minutes: 30,
          priority: 'high',
        },
        notify_assigned_agent: true,
      },
      {
        name: 'Missed Clinic Visit Follow-up',
        trigger_event: 'appointment_no_show',
        keywords: [],
        set_temperature: 'warm',
        score_delta: -5,
        target_stage_name: 'Consultation Pending',
        priority: 20,
        followup: {
          title: 'Call patient to reschedule missed consultation',
          delay_minutes: 60,
          priority: 'high',
        },
        notify_assigned_agent: true,
      },
    ],
  },
  {
    id: 'real_estate',
    industry: 'Real Estate',
    name: 'Real Estate',
    description:
      'Track property buyers from requirement discovery and site visits to negotiation and deal closure.',
    stages: [
      { name: 'New Enquiry', color: '#3b82f6' },
      { name: 'Requirements Collected', color: '#6366f1' },
      { name: 'Qualified', color: '#eab308' },
      { name: 'Site Visit Booked', color: '#f97316' },
      { name: 'Site Visited', color: '#8b5cf6' },
      { name: 'Negotiation', color: '#ec4899' },
      { name: 'Deal Closed', color: '#22c55e', is_won: true },
      { name: 'Lost', color: '#64748b', is_lost: true },
    ],
    suggestedRules: [
      {
        name: 'Site Visit Request',
        trigger_event: 'customer_message',
        keywords: ['site visit', 'visit', 'property tour', 'location', 'bhk', 'plot', 'flat'],
        excluded_keywords: ['not interested', 'cancel'],
        set_temperature: 'hot',
        score_delta: 25,
        target_stage_name: 'Site Visit Booked',
        priority: 10,
        followup: {
          title: 'Confirm site visit date & send location pin',
          delay_minutes: 60,
          priority: 'high',
        },
        notify_assigned_agent: true,
      },
    ],
  },
  {
    id: 'digital_marketing_services',
    industry: 'Agencies & Services',
    name: 'Digital Marketing & Services',
    description:
      'Manage agency leads through discovery calls, requirement gathering, proposals, and onboarding.',
    stages: [
      { name: 'New Enquiry', color: '#3b82f6' },
      { name: 'Discovery Call', color: '#6366f1' },
      { name: 'Requirements Collected', color: '#eab308' },
      { name: 'Proposal Sent', color: '#f97316' },
      { name: 'Negotiation', color: '#8b5cf6' },
      { name: 'Client Onboarded', color: '#22c55e', is_won: true },
      { name: 'Lost', color: '#64748b', is_lost: true },
    ],
    suggestedRules: [
      {
        name: 'Discovery Call / Retainer Enquiry',
        trigger_event: 'customer_message',
        keywords: ['agency', 'marketing', 'seo', 'website', 'ads', 'retainer', 'proposal'],
        set_temperature: 'warm',
        score_delta: 20,
        target_stage_name: 'Discovery Call',
        priority: 15,
        followup: {
          title: 'Schedule 15-min discovery call',
          delay_minutes: 120,
          priority: 'medium',
        },
        notify_assigned_agent: true,
      },
    ],
  },
  {
    id: 'ecommerce_retail',
    industry: 'E-commerce & Retail',
    name: 'E-commerce & Retail',
    description:
      'Convert product enquiries into confirmed payments and completed orders.',
    stages: [
      { name: 'New Enquiry', color: '#3b82f6' },
      { name: 'Product Interested', color: '#eab308' },
      { name: 'Order Pending', color: '#f97316' },
      { name: 'Payment Confirmed', color: '#14b8a6' },
      { name: 'Order Completed', color: '#22c55e', is_won: true },
      { name: 'Lost', color: '#64748b', is_lost: true },
    ],
    suggestedRules: [
      {
        name: 'Order / COD / Payment Intent',
        trigger_event: 'customer_message',
        keywords: ['order', 'buy', 'cod', 'cash on delivery', 'upi', 'payment', 'kharidna'],
        excluded_keywords: ['cancel', 'refund', 'return'],
        set_temperature: 'hot',
        score_delta: 30,
        target_stage_name: 'Order Pending',
        priority: 10,
        followup: {
          title: 'Send checkout / payment confirmation link',
          delay_minutes: 30,
          priority: 'high',
        },
        notify_assigned_agent: true,
      },
    ],
  },
  {
    id: 'custom_pipeline',
    industry: 'Custom',
    name: 'Custom Pipeline',
    description:
      'Start with a clean customizable stage list and tailor every stage name and color to your workflow.',
    isCustom: true,
    stages: [
      { name: 'New Lead', color: '#3b82f6' },
      { name: 'In Progress', color: '#eab308' },
      { name: 'Won', color: '#22c55e', is_won: true },
      { name: 'Lost', color: '#64748b', is_lost: true },
    ],
    suggestedRules: [],
  },
]

export interface TriggerEventOption {
  value: LeadRuleTriggerEvent
  label: string
  description: string
  supportsKeywords: boolean
  isFlowEvent: boolean
}

export const TRIGGER_EVENT_OPTIONS: TriggerEventOption[] = [
  {
    value: 'customer_message',
    label: 'Customer sends a message',
    description: 'Runs whenever a customer sends a WhatsApp message.',
    supportsKeywords: true,
    isFlowEvent: false,
  },
  {
    value: 'new_enquiry',
    label: 'New WhatsApp enquiry arrives',
    description: 'Runs when a brand-new lead/enquiry starts.',
    supportsKeywords: true,
    isFlowEvent: false,
  },
  {
    value: 'appointment_created',
    label: 'Appointment booked',
    description: 'Runs when a calendar appointment is scheduled.',
    supportsKeywords: false,
    isFlowEvent: false,
  },
  {
    value: 'appointment_confirmed',
    label: 'Appointment confirmed',
    description: 'Runs when an appointment status is confirmed.',
    supportsKeywords: false,
    isFlowEvent: false,
  },
  {
    value: 'appointment_completed',
    label: 'Appointment completed',
    description: 'Runs after an appointment is marked completed.',
    supportsKeywords: false,
    isFlowEvent: false,
  },
  {
    value: 'appointment_cancelled',
    label: 'Appointment cancelled',
    description: 'Runs when an appointment is cancelled.',
    supportsKeywords: false,
    isFlowEvent: false,
  },
  {
    value: 'appointment_rescheduled',
    label: 'Appointment rescheduled',
    description: 'Runs when an appointment date or time is moved.',
    supportsKeywords: false,
    isFlowEvent: false,
  },
  {
    value: 'appointment_no_show',
    label: 'Appointment no-show',
    description: 'Runs when a customer misses a scheduled appointment.',
    supportsKeywords: false,
    isFlowEvent: false,
  },
  {
    value: 'flow_completed',
    label: 'Flow completed',
    description: 'Runs when an automated WhatsApp flow finishes.',
    supportsKeywords: false,
    isFlowEvent: true,
  },
  {
    value: 'flow_button_clicked',
    label: 'Flow button clicked',
    description: 'Runs when a customer taps an interactive button in a flow.',
    supportsKeywords: true,
    isFlowEvent: true,
  },
  {
    value: 'flow_list_selected',
    label: 'Flow list option selected',
    description: 'Runs when a customer picks an item from a flow list.',
    supportsKeywords: true,
    isFlowEvent: true,
  },
  {
    value: 'lead_reengaged',
    label: 'Customer re-engaged',
    description: 'Runs when an inactive cold lead replies again.',
    supportsKeywords: true,
    isFlowEvent: false,
  },
]

export type DurationUnit = 'minutes' | 'hours' | 'days'

export function minutesToDurationParts(totalMinutes: number): {
  value: number
  unit: DurationUnit
} {
  const safe = Math.max(0, Math.round(totalMinutes || 0))
  if (safe > 0 && safe % 1440 === 0) {
    return { value: safe / 1440, unit: 'days' }
  }
  if (safe > 0 && safe % 60 === 0) {
    return { value: safe / 60, unit: 'hours' }
  }
  return { value: safe, unit: 'minutes' }
}

export function durationPartsToMinutes(value: number, unit: DurationUnit): number {
  const safe = Math.max(0, Math.round(Number(value) || 0))
  if (unit === 'days') return safe * 1440
  if (unit === 'hours') return safe * 60
  return safe
}

export function formatDurationLabel(totalMinutes: number): string {
  const { value, unit } = minutesToDurationParts(totalMinutes)
  if (value === 0) return 'Immediately'
  const singular = unit.slice(0, -1)
  return `After ${value} ${value === 1 ? singular : unit}`
}

export function getTriggerEventMeta(event: LeadRuleTriggerEvent): TriggerEventOption {
  return (
    TRIGGER_EVENT_OPTIONS.find((o) => o.value === event) ?? TRIGGER_EVENT_OPTIONS[0]
  )
}

export function buildRuleSummary(args: {
  triggerEvent: LeadRuleTriggerEvent
  keywords: string[]
  exactPhrases: string[]
  excludedKeywords: string[]
  conditionLogic: 'AND' | 'OR'
  temperature: LeadTemperature | 'none'
  scoreDelta: string
  stageName: string | null
  followupTitle: string
  followupDelayMinutes: number
  notifyAssignedAgent: boolean
  notifyAdmins: boolean
  waEnabled: boolean
}): string {
  const eventLabel = getTriggerEventMeta(args.triggerEvent).label
  const parts: string[] = [`When "${eventLabel}"`]

  const terms = [...args.keywords, ...args.exactPhrases]
  if (terms.length > 0) {
    const joined = terms.slice(0, 4).map((t) => `"${t}"`).join(args.conditionLogic === 'AND' ? ' AND ' : ' OR ')
    const extra = terms.length > 4 ? ` (+${terms.length - 4} more)` : ''
    parts.push(`and message matches ${joined}${extra}`)
  }
  if (args.excludedKeywords.length > 0) {
    parts.push(`excluding ${args.excludedKeywords.slice(0, 3).map((t) => `"${t}"`).join(', ')}`)
  }

  const actions: string[] = []
  if (args.temperature !== 'none') {
    actions.push(`mark lead ${args.temperature.toUpperCase()}`)
  }
  const deltaNum = Number(args.scoreDelta)
  if (args.scoreDelta.trim() !== '' && Number.isFinite(deltaNum) && deltaNum !== 0) {
    actions.push(`${deltaNum > 0 ? '+' : ''}${Math.round(deltaNum)} score`)
  }
  if (args.stageName) {
    actions.push(`move to "${args.stageName}"`)
  }
  if (args.followupTitle.trim()) {
    actions.push(`create follow-up "${args.followupTitle.trim()}" (${formatDurationLabel(args.followupDelayMinutes).toLowerCase()})`)
  }
  if (args.notifyAssignedAgent || args.notifyAdmins) {
    const who = [
      args.notifyAssignedAgent ? 'assigned agent' : null,
      args.notifyAdmins ? 'admins' : null,
    ].filter(Boolean).join(' & ')
    actions.push(`notify ${who}`)
  }
  if (args.waEnabled) {
    actions.push('send opt-in WhatsApp follow-up')
  }

  if (actions.length === 0) {
    return `${parts.join(' ')} → no actions configured yet.`
  }
  return `${parts.join(' ')} → ${actions.join(', ')}.`
}
