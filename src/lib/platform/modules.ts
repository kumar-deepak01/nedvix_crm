export const CRM_MODULE_IDS = [
  "dashboard",
  "inbox",
  "notifications",
  "contacts",
  "calendar",
  "pipelines",
  "broadcasts",
  "automations",
  "flows",
  "agents",
  "settings",
] as const;

export type CrmModuleId = (typeof CRM_MODULE_IDS)[number];

export function isCrmModuleId(value: unknown): value is CrmModuleId {
  return (
    typeof value === "string" &&
    (CRM_MODULE_IDS as readonly string[]).includes(value)
  );
}

export interface CrmModuleDefinition {
  id: CrmModuleId;
  label: string;
  sidebarLabelKey: string;
  optional: boolean;
  routes: readonly string[];
  apiPrefixes: readonly string[];
  publicApiPrefixes: readonly string[];
  realtimeChannels: readonly string[];
  backgroundJobs: readonly string[];
  sharedDependencies: readonly string[];
  dependencyWarning?: string;
  upgradeTitle: string;
  upgradeDescription: string;
  upgradeBenefits: readonly string[];
}

export const CRM_MODULES: readonly CrmModuleDefinition[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    sidebarLabelKey: "dashboard",
    optional: true,
    routes: ["/dashboard"],
    apiPrefixes: [],
    publicApiPrefixes: [],
    realtimeChannels: [],
    backgroundJobs: [],
    sharedDependencies: ["Auth & navigation remain operational even if Dashboard is locked."],
    upgradeTitle: "Unlock Executive Dashboard",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to view real-time performance metrics, setup checklists, and daily team activity.",
    upgradeBenefits: [
      "Live conversation and lead activity overview",
      "Team workload and response-time visibility",
      "Quick-start onboarding and health indicators",
    ],
  },
  {
    id: "inbox",
    label: "WhatsApp Inbox",
    sidebarLabelKey: "inbox",
    optional: true,
    routes: ["/inbox"],
    apiPrefixes: ["/api/whatsapp/send", "/api/whatsapp/react", "/api/whatsapp/media"],
    publicApiPrefixes: ["/api/v1/conversations", "/api/v1/messages"],
    realtimeChannels: ["reactions:*", "total-unread-realtime", "use-realtime:*"],
    backgroundJobs: ["Inbound webhook message storage stays active safely"],
    sharedDependencies: [
      "Inbound webhook acknowledgement and safe message persistence continue working.",
      "Locking Inbox blocks agent UI, outbound sends, and Inbox API/Realtime access.",
    ],
    dependencyWarning:
      "Locking Inbox prevents agents from viewing or replying to chats, while preserving safe inbound webhook message storage.",
    upgradeTitle: "Unlock WhatsApp Inbox",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to collaborate on live customer chats, send media, and manage assignments.",
    upgradeBenefits: [
      "Shared multi-agent WhatsApp Business Inbox",
      "Voice notes, media attachments, and quick replies",
      "Real-time message delivery and read-receipt tracking",
    ],
  },
  {
    id: "notifications",
    label: "Notifications",
    sidebarLabelKey: "notifications",
    optional: true,
    routes: ["/notifications"],
    apiPrefixes: [],
    publicApiPrefixes: [],
    realtimeChannels: ["notifications-page:*", "notifications-unread-count:*", "assignment-toast:*"],
    backgroundJobs: [],
    sharedDependencies: ["In-app notifications are isolated; core auth alerts remain unaffected."],
    upgradeTitle: "Unlock Real-Time Notifications",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to receive instant lead assignment alerts, mention notifications, and browser reminders.",
    upgradeBenefits: [
      "Instant desktop and in-app lead assignment alerts",
      "Unread notification feed and priority filtering",
      "Appointment and follow-up reminder alerts",
    ],
  },
  {
    id: "contacts",
    label: "Contacts",
    sidebarLabelKey: "contacts",
    optional: true,
    routes: ["/contacts"],
    apiPrefixes: ["/api/contacts"],
    publicApiPrefixes: ["/api/v1/contacts"],
    realtimeChannels: [],
    backgroundJobs: [],
    sharedDependencies: [
      "Inbound WhatsApp webhooks can still resolve/persist contact records for an enabled Inbox.",
    ],
    dependencyWarning:
      "Locking Contacts disables Contacts management, imports, and exports, while allowing an enabled Inbox to persist inbound customer records.",
    upgradeTitle: "Unlock Contacts CRM",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to manage customer profiles, custom fields, tags, and CSV imports.",
    upgradeBenefits: [
      "Unified customer directory with custom fields and tags",
      "Bulk CSV import and audience segmentation",
      "Full conversation and deal history per contact",
    ],
  },
  {
    id: "calendar",
    label: "Calendar",
    sidebarLabelKey: "calendar",
    optional: true,
    routes: ["/calendar"],
    apiPrefixes: ["/api/calendar"],
    publicApiPrefixes: [],
    realtimeChannels: [],
    backgroundJobs: ["Calendar appointment notifications & reminders"],
    sharedDependencies: [
      "Preserves existing booked records; blocks new bookings, reschedules, and calendar views.",
    ],
    upgradeTitle: "Unlock Smart Calendar",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to schedule appointments, manage team availability, and send automated WhatsApp confirmations.",
    upgradeBenefits: [
      "Month, Week, Day, and Agenda scheduling views",
      "Automated WhatsApp booking confirmations and reminders",
      "Configurable simultaneous appointments and meeting links",
    ],
  },
  {
    id: "pipelines",
    label: "Smart Pipelines",
    sidebarLabelKey: "pipelines",
    optional: true,
    routes: ["/pipelines"],
    apiPrefixes: ["/api/pipelines"],
    publicApiPrefixes: [],
    realtimeChannels: ["pipelines:deals:*"],
    backgroundJobs: ["/api/lead-intelligence/cron", "Smart Lead classification & follow-up jobs"],
    sharedDependencies: [
      "Disables Smart Pipeline board, list, analytics, CSV exports, and background lead classification.",
    ],
    upgradeTitle: "Unlock Smart Pipelines",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to manage leads, automate follow-ups and track sales performance.",
    upgradeBenefits: [
      "Hot, Warm, and Cold automated lead intelligence",
      "Visual Kanban pipeline stages and conversion analytics",
      "Automated follow-up scheduling and SLA tracking",
    ],
  },
  {
    id: "broadcasts",
    label: "Broadcasts",
    sidebarLabelKey: "broadcasts",
    optional: true,
    routes: ["/broadcasts"],
    apiPrefixes: ["/api/whatsapp/broadcast", "/api/whatsapp/templates"],
    publicApiPrefixes: ["/api/v1/broadcasts"],
    realtimeChannels: [],
    backgroundJobs: ["Scheduled & queued broadcast campaign sends"],
    sharedDependencies: ["Stops new and scheduled broadcasts without deleting past campaign logs."],
    upgradeTitle: "Unlock WhatsApp Broadcasts",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to send bulk Meta-approved WhatsApp campaigns and track delivery analytics.",
    upgradeBenefits: [
      "Targeted bulk WhatsApp template campaigns",
      "Real-time sent, delivered, and read rate tracking",
      "Audience filtering by tags, pipeline stage, and CSV lists",
    ],
  },
  {
    id: "automations",
    label: "Automations",
    sidebarLabelKey: "automations",
    optional: true,
    routes: ["/automations"],
    apiPrefixes: ["/api/automations"],
    publicApiPrefixes: [],
    realtimeChannels: [],
    backgroundJobs: ["/api/automations/cron", "Inbound automation trigger execution"],
    sharedDependencies: [
      "Halts automation triggers and pending executions without deleting rule definitions.",
    ],
    upgradeTitle: "Unlock Business Automations",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to automate repetitive tasks, lead routing, and instant WhatsApp workflows.",
    upgradeBenefits: [
      "Event-driven triggers for inbound messages and tags",
      "Automated delays, follow-up actions, and team routing",
      "Execution logs and reliability monitoring",
    ],
  },
  {
    id: "flows",
    label: "Flows",
    sidebarLabelKey: "flows",
    optional: true,
    routes: ["/flows"],
    apiPrefixes: ["/api/flows"],
    publicApiPrefixes: [],
    realtimeChannels: [],
    backgroundJobs: ["/api/flows/cron", "Interactive flow session execution"],
    sharedDependencies: [
      "Pauses interactive flow execution on inbound messages while preserving existing flow graphs.",
    ],
    upgradeTitle: "Unlock Visual Flows",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to build interactive multi-step WhatsApp chatbots with buttons, lists, and data capture.",
    upgradeBenefits: [
      "Visual drag-and-drop WhatsApp chatbot builder",
      "Interactive reply buttons, list menus, and input capture",
      "Seamless handoff to human agents or AI",
    ],
  },
  {
    id: "agents",
    label: "AI Agents",
    sidebarLabelKey: "aiAgents",
    optional: true,
    routes: ["/agents"],
    apiPrefixes: ["/api/ai"],
    publicApiPrefixes: [],
    realtimeChannels: [],
    backgroundJobs: ["Autonomous AI WhatsApp auto-replies & voice understanding"],
    sharedDependencies: [
      "Stops autonomous AI replies and Playground/drafts while preserving manual WhatsApp messaging.",
    ],
    upgradeTitle: "Unlock AI Agents",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to deploy 24/7 AI assistants trained on your business knowledge base.",
    upgradeBenefits: [
      "24/7 automated WhatsApp replies with Gemini, OpenAI & Claude",
      "Voice message understanding in English, Hindi & Hinglish",
      "Smart knowledge base search and human handoff",
    ],
  },
  {
    id: "settings",
    label: "Settings",
    sidebarLabelKey: "settings",
    optional: false,
    routes: ["/settings"],
    apiPrefixes: [
      "/api/account",
      "/api/whatsapp/config",
      "/api/whatsapp/webhook-config",
      "/api/quick-replies",
    ],
    publicApiPrefixes: ["/api/v1/webhooks"],
    realtimeChannels: [],
    backgroundJobs: [],
    sharedDependencies: [
      "Authentication, logout, password recovery, and /api/v1/me remain operational.",
    ],
    dependencyWarning:
      "Settings is a core workspace configuration module. Locking it prevents workspace admins from editing WhatsApp, team, and API key settings, while preserving login and logout.",
    upgradeTitle: "Unlock Workspace Settings",
    upgradeDescription:
      "This feature is not included in your current access. Upgrade your NEDVIXCRM account to manage WhatsApp connections, team members, API keys, and workspace preferences.",
    upgradeBenefits: [
      "WhatsApp Business API & Coexistence configuration",
      "Team member invitations and role management",
      "Developer API keys and webhook endpoints",
    ],
  },
];

export const CRM_MODULE_MAP: Record<CrmModuleId, CrmModuleDefinition> =
  Object.fromEntries(CRM_MODULES.map((m) => [m.id, m])) as Record<
    CrmModuleId,
    CrmModuleDefinition
  >;

export const OPTIONAL_MODULE_IDS: readonly CrmModuleId[] = CRM_MODULES.filter(
  (m) => m.optional,
).map((m) => m.id);

export function getModuleForPathname(pathname: string): CrmModuleId | null {
  for (const mod of CRM_MODULES) {
    if (
      mod.routes.some(
        (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
      )
    ) {
      return mod.id;
    }
  }
  return null;
}

export function getModuleForApiPath(pathname: string): CrmModuleId | null {
  for (const mod of CRM_MODULES) {
    if (
      mod.apiPrefixes.some((p) => pathname.startsWith(p)) ||
      mod.publicApiPrefixes.some((p) => pathname.startsWith(p))
    ) {
      return mod.id;
    }
  }
  return null;
}

export const UPGRADE_WHATSAPP_NUMBER = "917294048814";

export function buildWhatsAppUpgradeUrl(
  moduleId: CrmModuleId,
  organizationName: string,
): string {
  const mod = CRM_MODULE_MAP[moduleId];
  const safeOrgName = organizationName.trim() || "my organization";
  const message = [
    "Hello NEDVIXCRM Team,",
    "",
    `I would like to upgrade my NEDVIXCRM account to unlock the ${mod.label} feature for ${safeOrgName}.`,
    "",
    "Please share the available upgrade options and pricing.",
    "",
    "Thank you!",
  ].join("\n");

  return `https://wa.me/${UPGRADE_WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
}
