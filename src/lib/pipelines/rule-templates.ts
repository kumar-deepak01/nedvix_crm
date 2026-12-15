import type { LeadRuleActions, LeadRuleConditions, LeadRuleTriggerEvent } from '@/types'

export interface RuleTemplateItem {
  name: string
  description: string
  trigger_event: LeadRuleTriggerEvent
  condition_logic: 'AND' | 'OR'
  conditions: LeadRuleConditions
  actions: LeadRuleActions
  priority: number
  stop_on_match: boolean
  is_greeting_rule: boolean
}

export interface IndustryRuleTemplate {
  id: string
  name: string
  description: string
  rules: RuleTemplateItem[]
}

export const INDUSTRY_RULE_TEMPLATES: IndustryRuleTemplate[] = [
  {
    id: 'general_sales',
    name: 'General Sales',
    description: 'Greetings, product enquiries, pricing questions, and buying intent.',
    rules: [
      {
        name: 'Purchase / Order Intent',
        description: 'Customer asks to buy, pay, or place an order.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['buy', 'order', 'payment link', 'purchase', 'subscribe', 'kharidna hai'],
          excluded_keywords: ['cancel', 'refund'],
          whole_word: true,
        },
        actions: { set_temperature: 'hot', score_delta: 30 },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Pricing & Quote Enquiry',
        description: 'Customer asks about price, cost, or packages.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['price', 'pricing', 'cost', 'quote', 'charges', 'kitna', 'rate'],
          whole_word: true,
        },
        actions: { set_temperature: 'warm', score_delta: 15 },
        priority: 30,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Initial Greeting',
        description: 'Greeting-only enquiry (never downgrades Warm/Hot leads).',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          exact_phrases: ['hi', 'hello', 'hey', 'namaste', 'hii'],
          whole_word: true,
        },
        actions: { set_temperature: 'cold', score_delta: 5 },
        priority: 90,
        stop_on_match: true,
        is_greeting_rule: true,
      },
    ],
  },
  {
    id: 'education',
    name: 'Education & Coaching',
    description: 'Course details, fees, demo class requests, and admissions.',
    rules: [
      {
        name: 'Admission / Payment Intent',
        description: 'Explicit admission or enrollment intent.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['admission lena hai', 'enroll', 'join batch', 'payment link', 'registration'],
          excluded_keywords: ['cancel', 'refund'],
          whole_word: false,
        },
        actions: { set_temperature: 'hot', score_delta: 30 },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Demo Class Request',
        description: 'Explicit demo or trial class request.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['book demo', 'demo class', 'demo chahiye', 'trial class'],
          excluded_keywords: ['already booked', 'cancel'],
          whole_word: false,
        },
        actions: { set_temperature: 'hot', score_delta: 25 },
        priority: 20,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Fees & Course Details',
        description: 'Customer asks about fees or course syllabus.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['fees', 'fee', 'price', 'course details', 'syllabus', 'information'],
          whole_word: false,
        },
        actions: { set_temperature: 'warm', score_delta: 15 },
        priority: 30,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'New Greeting Enquiry',
        description: 'Hi / Hello / Namaste greeting.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          exact_phrases: ['hi', 'hello', 'namaste', 'hlo'],
          whole_word: true,
        },
        actions: { set_temperature: 'cold', score_delta: 5 },
        priority: 90,
        stop_on_match: true,
        is_greeting_rule: true,
      },
    ],
  },
  {
    id: 'real_estate',
    name: 'Real Estate',
    description: 'Site visits, floor plans, pricing, and booking enquiries.',
    rules: [
      {
        name: 'Site Visit Request',
        description: 'Customer wants to schedule a property visit.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['site visit', 'visit karna hai', 'schedule visit', 'book visit'],
          whole_word: false,
        },
        actions: { set_temperature: 'hot', score_delta: 25 },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Brochure & Price List',
        description: 'Floor plan, brochure, or price enquiry.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['brochure', 'floor plan', 'price list', 'sqft', 'bhk', 'rate'],
          whole_word: false,
        },
        actions: { set_temperature: 'warm', score_delta: 15 },
        priority: 30,
        stop_on_match: true,
        is_greeting_rule: false,
      },
    ],
  },
  {
    id: 'healthcare',
    name: 'Healthcare & Clinics',
    description: 'Appointment requests, doctor availability, and consultation fees.',
    rules: [
      {
        name: 'Appointment Request',
        description: 'Customer wants to book a consultation.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['book appointment', 'appointment chahiye', 'consult', 'doctor slot'],
          whole_word: false,
        },
        actions: { set_temperature: 'hot', score_delta: 25 },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Timings & Consultation Fees',
        description: 'Clinic timings or consultation charges.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['timings', 'consultation fee', 'charges', 'address', 'location'],
          whole_word: false,
        },
        actions: { set_temperature: 'warm', score_delta: 15 },
        priority: 30,
        stop_on_match: true,
        is_greeting_rule: false,
      },
    ],
  },
  {
    id: 'agency',
    name: 'Digital Agency',
    description: 'Discovery calls, retainers, proposals, and service enquiries.',
    rules: [
      {
        name: 'Discovery Call / Proposal',
        description: 'Customer requests a call or proposal.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['discovery call', 'send proposal', 'start project', 'onboarding'],
          whole_word: false,
        },
        actions: { set_temperature: 'hot', score_delta: 30 },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Services & Retainer Enquiry',
        description: 'Portfolio, packages, or monthly retainer questions.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['retainer', 'portfolio', 'packages', 'seo', 'ads', 'website'],
          whole_word: true,
        },
        actions: { set_temperature: 'warm', score_delta: 15 },
        priority: 30,
        stop_on_match: true,
        is_greeting_rule: false,
      },
    ],
  },
  {
    id: 'retail_ecommerce',
    name: 'Retail & E-commerce',
    description: 'Product availability, bulk orders, COD, and checkout intent.',
    rules: [
      {
        name: 'Order / COD / Bulk Intent',
        description: 'Ready to place an order or bulk enquiry.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['place order', 'bulk order', 'cod available', 'buy now', 'send link'],
          whole_word: false,
        },
        actions: { set_temperature: 'hot', score_delta: 30 },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Product & Shipping Enquiry',
        description: 'Stock, size, delivery, or discount questions.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['in stock', 'delivery', 'shipping', 'size', 'discount', 'price'],
          whole_word: false,
        },
        actions: { set_temperature: 'warm', score_delta: 10 },
        priority: 30,
        stop_on_match: true,
        is_greeting_rule: false,
      },
    ],
  },
  {
    id: 'professional_services',
    name: 'Professional Services',
    description: 'Consultations, legal/CA/advisory scopes, and fee quotes.',
    rules: [
      {
        name: 'Consultation Booking',
        description: 'Client wants to schedule a consultation.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['book consultation', 'schedule call', 'engage', 'retainer'],
          whole_word: false,
        },
        actions: { set_temperature: 'hot', score_delta: 25 },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Scope & Fee Enquiry',
        description: 'Client asks about services or fees.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['fees', 'charges', 'documents required', 'process'],
          whole_word: false,
        },
        actions: { set_temperature: 'warm', score_delta: 15 },
        priority: 30,
        stop_on_match: true,
        is_greeting_rule: false,
      },
    ],
  },
  {
    id: 'automobile',
    name: 'Automobile',
    description: 'Test drives, on-road prices, EMI, and booking enquiries.',
    rules: [
      {
        name: 'Test Drive / Booking',
        description: 'Customer requests a test drive or vehicle booking.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['test drive', 'book car', 'booking amount', 'delivery date'],
          whole_word: false,
        },
        actions: { set_temperature: 'hot', score_delta: 30 },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'On-Road Price & EMI',
        description: 'Customer asks about on-road price, mileage, or EMI.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['on road price', 'emi', 'down payment', 'exchange', 'variant'],
          whole_word: false,
        },
        actions: { set_temperature: 'warm', score_delta: 15 },
        priority: 30,
        stop_on_match: true,
        is_greeting_rule: false,
      },
    ],
  },
  {
    id: 'custom',
    name: 'Custom Business',
    description: 'Minimal starter template ready for custom keywords and stages.',
    rules: [
      {
        name: 'High-Intent Lead',
        description: 'Customize with your high-intent keywords.',
        trigger_event: 'customer_message',
        condition_logic: 'OR',
        conditions: {
          keywords: ['interested', 'book now', 'call me'],
          whole_word: false,
        },
        actions: { set_temperature: 'hot', score_delta: 25 },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
    ],
  },
  {
    id: 'lifecycle_followups',
    name: 'Smart Follow-ups & Lifecycle Events',
    description: 'Editable starter rules for Calendar appointments, Flow completions, and Re-engagement.',
    rules: [
      {
        name: 'Appointment Booked → Hot & Follow-up',
        description: 'Marks lead Hot and creates a pre-meeting follow-up when a Calendar appointment is created.',
        trigger_event: 'appointment_created',
        condition_logic: 'OR',
        conditions: {},
        actions: {
          set_temperature: 'hot',
          score_delta: 20,
          create_followup: {
            title: 'Prepare & confirm scheduled appointment',
            reason: 'Calendar appointment booked',
            delay_minutes: 0,
            priority: 'high',
          },
          notify_assigned_agent: true,
        },
        priority: 15,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Appointment No-Show → Urgent Re-schedule',
        description: 'Creates an urgent follow-up and notifies the agent when a customer misses an appointment.',
        trigger_event: 'appointment_no_show',
        condition_logic: 'OR',
        conditions: {},
        actions: {
          create_followup: {
            title: 'Follow up on missed appointment & reschedule',
            reason: 'Customer marked as no-show',
            delay_minutes: 0,
            priority: 'urgent',
          },
          notify_assigned_agent: true,
        },
        priority: 10,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Flow Completed → Next-Step Follow-up',
        description: 'Creates a follow-up task after a customer finishes an automated WhatsApp Flow.',
        trigger_event: 'flow_completed',
        condition_logic: 'OR',
        conditions: {},
        actions: {
          score_delta: 15,
          create_followup: {
            title: 'Review completed Flow answers & follow up',
            reason: 'Customer completed WhatsApp Flow',
            delay_minutes: 30,
            priority: 'medium',
          },
        },
        priority: 25,
        stop_on_match: true,
        is_greeting_rule: false,
      },
      {
        name: 'Lead Re-engaged → Notify & Follow-up',
        description: 'Creates a follow-up and alerts the assigned agent when an inactive lead replies again.',
        trigger_event: 'lead_reengaged',
        condition_logic: 'OR',
        conditions: {},
        actions: {
          set_temperature: 'warm',
          score_delta: 10,
          create_followup: {
            title: 'Respond to re-engaged lead',
            reason: 'Previously inactive lead replied',
            delay_minutes: 0,
            priority: 'high',
          },
          notify_assigned_agent: true,
        },
        priority: 20,
        stop_on_match: true,
        is_greeting_rule: false,
      },
    ],
  },
]
