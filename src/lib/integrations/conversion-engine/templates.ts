import type { CrmMilestone } from "@/lib/integrations/meta-ads/types";
import type { LeadTemperature } from "@/types";

export interface ConversationGoalTemplateItem {
  slug: string;
  name: string;
  description: string;
  required_fields: string[];
  required_intent: string;
  keywords: string[];
  excluded_phrases: string[];
  negative_phrases: string[];
  min_confidence: number;
  target_temperature: LeadTemperature;
  score_delta: number;
  crm_milestone: CrmMilestone;
  conversion_eligible: boolean;
  mode: "automatic" | "approval_required";
}

export interface IndustryGoalTemplate {
  id: string;
  name: string;
  description: string;
  goals: ConversationGoalTemplateItem[];
}

export const INDUSTRY_GOAL_TEMPLATES: readonly IndustryGoalTemplate[] = [
  {
    id: "education_admission",
    name: "Education & Admission",
    description:
      "Coaching institutes, test prep, and schools (qualifies enquiries, demo requests, bookings, and admissions).",
    goals: [
      {
        slug: "qualified-admission-enquiry",
        name: "Qualified Admission Enquiry",
        description:
          "Student shares exam/course goal and asks about batches, fees, or admission.",
        required_fields: ["class", "subject"],
        required_intent: "admission_or_course_enquiry",
        keywords: [
          "jee",
          "neet",
          "coaching",
          "batch",
          "fees",
          "admission",
          "course",
          "taiyari",
          "padhai",
          "tuition",
        ],
        excluded_phrases: ["just checking", "wrong number"],
        negative_phrases: [
          "not interested",
          "nahi chahiye",
          "cancel",
          "stop messaging",
        ],
        min_confidence: 0.7,
        target_temperature: "warm",
        score_delta: 20,
        crm_milestone: "qualified_lead",
        conversion_eligible: true,
        mode: "automatic",
      },
      {
        slug: "demo-requested-qualified",
        name: "Demo Requested / Qualified Demo Lead",
        description:
          "Customer explicitly requests a demo class and provides student name, class, subject, preferred day & time.",
        required_fields: [
          "student_name",
          "class",
          "subject",
          "preferred_day",
          "preferred_time",
        ],
        required_intent: "explicit_demo_request",
        keywords: [
          "demo",
          "trial class",
          "free class",
          "demo class",
          "trial",
          "sample class",
          "demo chahiye",
          "demo lena hai",
        ],
        excluded_phrases: ["maybe later", "just asking"],
        negative_phrases: [
          "no demo",
          "not interested",
          "cancel",
          "nahi karna",
        ],
        min_confidence: 0.75,
        target_temperature: "hot",
        score_delta: 30,
        crm_milestone: "demo_requested",
        conversion_eligible: true,
        mode: "automatic",
      },
    ],
  },
  {
    id: "real_estate",
    name: "Real Estate",
    description: "Property enquiries, budget qualification, and site visit requests.",
    goals: [
      {
        slug: "qualified-property-enquiry",
        name: "Qualified Property Enquiry",
        description: "Buyer shares preferred location and budget or BHK requirement.",
        required_fields: ["location", "budget"],
        required_intent: "property_enquiry",
        keywords: ["bhk", "flat", "villa", "plot", "property", "budget", "price"],
        excluded_phrases: ["broker", "job"],
        negative_phrases: ["not interested", "cancel", "already bought"],
        min_confidence: 0.7,
        target_temperature: "warm",
        score_delta: 20,
        crm_milestone: "qualified_lead",
        conversion_eligible: true,
        mode: "automatic",
      },
      {
        slug: "site-visit-requested",
        name: "Site Visit Requested",
        description: "Buyer requests a property site visit with preferred day and time.",
        required_fields: ["preferred_day", "preferred_time"],
        required_intent: "site_visit_request",
        keywords: ["site visit", "visit", "dekhna hai", "tour", "inspect"],
        excluded_phrases: [],
        negative_phrases: ["cancel", "not coming", "postpone indefinitely"],
        min_confidence: 0.75,
        target_temperature: "hot",
        score_delta: 30,
        crm_milestone: "demo_requested",
        conversion_eligible: true,
        mode: "automatic",
      },
    ],
  },
  {
    id: "healthcare",
    name: "Healthcare & Clinics",
    description: "Patient consultation enquiries and clinic appointment requests.",
    goals: [
      {
        slug: "appointment-requested",
        name: "Appointment Requested",
        description: "Patient specifies concern/department and preferred date/time.",
        required_fields: ["preferred_day", "preferred_time"],
        required_intent: "appointment_request",
        keywords: ["appointment", "doctor", "consultation", "checkup", "clinic", "slot"],
        excluded_phrases: [],
        negative_phrases: ["cancel", "nahi aana", "not interested"],
        min_confidence: 0.75,
        target_temperature: "hot",
        score_delta: 25,
        crm_milestone: "demo_requested",
        conversion_eligible: true,
        mode: "automatic",
      },
    ],
  },
  {
    id: "sales_business",
    name: "Sales & Business",
    description: "B2B/B2C service enquiries, discovery calls, and proposals.",
    goals: [
      {
        slug: "qualified-business-enquiry",
        name: "Qualified Business Enquiry",
        description: "Prospect shares business need and requests pricing or call.",
        required_fields: ["service"],
        required_intent: "business_enquiry",
        keywords: ["pricing", "quote", "proposal", "service", "demo", "call"],
        excluded_phrases: ["job", "internship", "resume"],
        negative_phrases: ["not interested", "unsubscribe", "stop"],
        min_confidence: 0.7,
        target_temperature: "warm",
        score_delta: 20,
        crm_milestone: "qualified_lead",
        conversion_eligible: true,
        mode: "automatic",
      },
    ],
  },
  {
    id: "digital_marketing",
    name: "Digital Marketing Agencies",
    description: "Agency service enquiries and strategy consultation bookings.",
    goals: [
      {
        slug: "consultation-requested",
        name: "Consultation Requested",
        description: "Client shares marketing goal and requests a strategy call.",
        required_fields: ["service", "preferred_day"],
        required_intent: "consultation_request",
        keywords: ["seo", "ads", "marketing", "website", "lead generation", "consultation"],
        excluded_phrases: ["job", "freelance"],
        negative_phrases: ["not interested", "no budget"],
        min_confidence: 0.75,
        target_temperature: "hot",
        score_delta: 25,
        crm_milestone: "qualified_lead",
        conversion_eligible: true,
        mode: "automatic",
      },
    ],
  },
  {
    id: "automobile",
    name: "Automobile",
    description: "Vehicle model enquiries and test drive bookings.",
    goals: [
      {
        slug: "test-drive-requested",
        name: "Test Drive Requested",
        description: "Customer selects model and requests a test drive date.",
        required_fields: ["preferred_day"],
        required_intent: "test_drive_request",
        keywords: ["test drive", "showroom", "mileage", "on road price", "booking"],
        excluded_phrases: [],
        negative_phrases: ["cancel", "not interested"],
        min_confidence: 0.75,
        target_temperature: "hot",
        score_delta: 30,
        crm_milestone: "demo_requested",
        conversion_eligible: true,
        mode: "automatic",
      },
    ],
  },
  {
    id: "ecommerce",
    name: "E-commerce",
    description: "Product purchase intent, order confirmations, and COD/payment checks.",
    goals: [
      {
        slug: "order-intent-qualified",
        name: "Order Intent Qualified",
        description: "Customer confirms product interest and delivery location.",
        required_fields: ["location"],
        required_intent: "order_intent",
        keywords: ["order", "buy", "cod", "delivery", "price", "dispatch"],
        excluded_phrases: ["return", "complaint", "refund"],
        negative_phrases: ["cancel order", "not interested"],
        min_confidence: 0.75,
        target_temperature: "hot",
        score_delta: 25,
        crm_milestone: "qualified_lead",
        conversion_eligible: true,
        mode: "automatic",
      },
    ],
  },
  {
    id: "salon_beauty",
    name: "Salon & Beauty",
    description: "Service enquiries and salon appointment requests.",
    goals: [
      {
        slug: "salon-booking-requested",
        name: "Salon Booking Requested",
        description: "Customer specifies treatment/service and preferred time.",
        required_fields: ["service", "preferred_day"],
        required_intent: "appointment_request",
        keywords: ["facial", "haircut", "bridal", "makeup", "spa", "appointment", "slot"],
        excluded_phrases: [],
        negative_phrases: ["cancel", "not coming"],
        min_confidence: 0.7,
        target_temperature: "hot",
        score_delta: 25,
        crm_milestone: "demo_requested",
        conversion_eligible: true,
        mode: "automatic",
      },
    ],
  },
  {
    id: "custom",
    name: "Custom Business",
    description: "Blank customizable goal template for any custom CRM workflow.",
    goals: [
      {
        slug: "custom-qualified-lead",
        name: "Custom Qualified Lead",
        description: "Customize keywords, required fields, and target stage.",
        required_fields: [],
        required_intent: "custom_qualification",
        keywords: ["interested", "details", "book", "schedule"],
        excluded_phrases: [],
        negative_phrases: ["not interested", "stop", "cancel"],
        min_confidence: 0.7,
        target_temperature: "warm",
        score_delta: 15,
        crm_milestone: "qualified_lead",
        conversion_eligible: true,
        mode: "automatic",
      },
    ],
  },
] as const;
