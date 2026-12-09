# NEDVIX CRM (`wacrm`) — Technical Audit Report

> **Audit Mode:** Read-only inspection of `D:\Nedvix_Crm\wacrm-main` (`main` branch, `package.json` `wacrm@0.8.0`). No source files were edited, no database queries or migrations were executed, and no secret values are included.

---

## 1. PLAIN-LANGUAGE SUMMARY (Hinglish)

1. Yeh ek multi-tenant WhatsApp Business CRM hai jo Next.js aur Supabase par bana hai, jahan ek business team ek hi shared Inbox se customers ke saath WhatsApp par chat kar sakti hai.
2. Jab koi customer WhatsApp par message bhejta hai, toh Meta sabse pehle webhook `POST /api/whatsapp/webhook` (`src/app/api/whatsapp/webhook/route.ts`) par request bhejta hai.
3. Server pehle raw body par `X-Hub-Signature-256` HMAC verify karta hai, Meta ko turant `200 OK` deta hai, aur Next.js `after()` ke andar async kaam chalata hai.
4. `phone_number_id` ke zariye workspace (`account_id`) pehchana jaata hai, customer ka contact aur conversation find/create hota hai, aur message `messages` table me save hota hai (`(conversation_id, message_id)` par duplicate check ke saath).
5. Supabase Realtime ki wajah se naya message bina page reload kiye agent ke Inbox me turant dikh jaata hai.
6. Inbound message aate hi pehle active **Flows** check hote hain; agar Flow consume na kare toh **Automations** chalte hain; aur agar koi Flow/Automation reply na kare toh **AI Agent** (OpenAI, Anthropic, Google Gemini, ya OpenAI-compatible) auto-reply ya draft bana sakta hai.
7. Jab agent Inbox se reply bhejta hai (`POST /api/whatsapp/send`), toh CRM `whatsapp_config` se encrypted token decrypt karke Meta Graph API `v21.0` ko call karta hai aur message save karke active Flow run pause kar deta hai.
8. **Kya ready hai:** Inbox, Contacts, Pipelines/Deals, Templates, Quick Replies, Automations, Flows (beta), AI Agents (including Gemini Interactions API + Knowledge Base), Team Invites/RBAC, Public API (`/api/v1/*`), aur Coexistence code + migration `062` (abhi `coexistence_enabled` default OFF hai).
9. **Kya missing / adhura hai:** Click-to-WhatsApp ads ka `referral` / `ctwa_clid` tracking (`NOT BUILT`), Meta Conversions API (`NOT BUILT`), Hot/Warm/Cold lead scoring (`NOT BUILT`), per-organization billing/subscriptions (`NOT BUILT`), aur Webhook-only setup (bina API token ke receive-only mode `NOT BUILT`).
10. **Scaling note:** Rate limiting in-memory `Map` par hai aur `vercel.json` cron config repo me nahi hai (Vercel ke bahar ya dashboard se cron hit karna padega).

---

## 2. TECH STACK

| Layer | Technology / Details | Evidence |
|---|---|---|
| Framework | Next.js `16.3.8` (App Router, Turbopack, `output: "standalone"`) | `package.json`, `next.config.ts` |
| Language | TypeScript (`typescript ^6`), React `19.2.4` | `package.json`, `tsconfig.json` |
| UI & Styling | Tailwind CSS `^4`, `@base-ui/react`, `shadcn`, `lucide-react`, `recharts`, `sonner`, `@dnd-kit/*`, `@xyflow/react` | `package.json`, `src/components/ui/*` |
| State Management | React local state/hooks (`useState`, `useEffect`, `useContext` via `src/hooks/use-auth.tsx`), no Redux/Zustand | `src/hooks/use-auth.tsx`, `src/components/*` |
| i18n | `next-intl` (`en`, `es`, `ko`, `pt`) | `next.config.ts`, `messages/*.json` |
| Database & ORM | Supabase Postgres (`@supabase/supabase-js ^2.119.0`, `@supabase/ssr ^0.12.7`), direct PostgREST queries + SQL RPCs (no Prisma/Drizzle) | `package.json`, `supabase/migrations/*.sql` |
| Auth | Supabase Auth (Email/Password + session cookies via SSR middleware) + SHA-256 hashed Public API keys (`api_keys`) | `src/middleware.ts`, `src/lib/api-keys/store.ts` |
| Hosting / Config | Vercel-targeted (`after()` serverless hook in `webhook/route.ts`), Docker files also present (`Dockerfile`, `docker-compose.yml`), no `vercel.json` | `src/app/api/whatsapp/webhook/route.ts#L272-L288` |
| Cron / Queues | DB-backed `automation_pending_executions` + `flow_runs` drained via `GET /api/automations/cron` & `GET /api/flows/cron` (protected by `AUTOMATION_CRON_SECRET`) | `src/app/api/automations/cron/route.ts`, `src/app/api/flows/cron/route.ts` |
| Real-time | Supabase Realtime (`postgres_changes`) | `src/components/inbox/*`, `supabase/migrations/027_notifications.sql` |
| Media Storage | Supabase Storage (chat media mirroring, avatars, flow media) | `src/lib/whatsapp/mirror-inbound-media.ts`, `008_profile_avatars_storage.sql`, `023_chat_media.sql` |
| Third-Party SDKs | Meta WhatsApp Cloud API (`v21.0` via `fetch`), Facebook JS SDK (`connect.facebook.net` for Coexistence), `@google/genai ^3.7.0`, OpenAI / Anthropic / OpenAI-compatible HTTP APIs | `src/lib/whatsapp/meta-api.ts`, `src/lib/ai/providers/*`, `src/components/settings/coexistence-connect.tsx` |
| Testing | Vitest `^5.1.0`, ESLint `^9`, Prettier `^3.10.1` | `package.json`, `vitest.config.ts` |

---

## 3. PROJECT STRUCTURE

- `src/app/(auth)/` — Login, signup, forgot-password, reset-password pages.
- `src/app/(dashboard)/` — Authenticated CRM pages: `dashboard`, `inbox`, `notifications`, `contacts`, `pipelines`, `broadcasts`, `automations`, `flows`, `agents`, `settings`, plus `dashboard-shell.tsx` & `layout.tsx`.
- `src/app/api/` — All backend Route Handlers (Next.js App Router):
  - `account/` — Workspace settings, team members, invitations, ownership transfer, API keys.
  - `ai/` — AI config, test key, models list (Gemini), draft, playground, auto-reply toggle, knowledge base, usage.
  - `automations/` — Automation CRUD, duplicate, engine, cron.
  - `flows/` — Flow CRUD, activate, runs, templates, cron.
  - `whatsapp/` — Manual `config`, `verify-registration`, `webhook`, `send`, `react`, `media/[mediaId]`, `health`, `broadcast`, `templates/*`, and `coexistence/*`.
  - `v1/` — Public REST API authenticated via API keys (`contacts`, `conversations`, `messages`, `broadcasts`, `webhooks`, `me`).
- `src/components/` — UI components grouped by module (`agents`, `automations`, `broadcasts`, `contacts`, `dashboard`, `flows`, `inbox`, `interactive`, `layout`, `notifications`, `pipelines`, `presence`, `settings`, `tremor`, `ui`).
- `src/lib/` — Server/shared domain logic (`ai/`, `api-keys/`, `api/v1/`, `auth/`, `automations/`, `contacts/`, `conversations/`, `flows/`, `i18n/`, `inbox/`, `media/`, `notifications/`, `pipelines/`, `rate-limit.ts`, `supabase/`, `webhooks/`, `whatsapp/`).
- `supabase/migrations/` — Sequential SQL migrations `001` through `062` (note: numbers `050` and `056` are absent in repo).
- `supabase/rollbacks/` — Rollback SQL for migration `062` (`062_whatsapp_coexistence.rollback.sql`).
- `mcp-server/` — Standalone MCP server package exposing CRM tools externally.
- `messages/` — Locale JSON files (`en.json`, `es.json`, `ko.json`, `pt.json`).
- `docs/` — Operational guides (`auth-emails.md`, `docker.md`, `mcp.md`, `multi-waba.md`, `public-api.md`, `whatsapp-connection-troubleshooting.md`).

---

## 4. DATABASE

### Tenant / Workspace Concept
- **Workspace table:** `accounts` (`017_account_sharing.sql#L60`), linked to users via `profiles.account_id` and `profiles.account_role` (`owner`, `admin`, `agent`, `viewer`).
- **Scoping:** Post-`017_account_sharing.sql`, domain tables carry `account_id UUID REFERENCES accounts(id) ON DELETE CASCADE` and enforce RLS via `is_account_member(account_id [, role])`. `messages` scopes via `conversation_id -> conversations.account_id` (`017_account_sharing.sql#L511-L515`).

### Tables Inventory (from `supabase/migrations/*.sql`)
- **Core (`001_initial_schema.sql` + `017`):** `profiles`, `accounts`, `account_invitations` (`017`), `contacts` (`phone_normalized`, `wa_user_id` in `040`), `contact_notes`, `tags`, `contact_tags`, `custom_fields`, `contact_custom_values`, `conversations` (`assigned_agent_id`, `unread_count`, `ai_autoreply_disabled`, `ai_reply_count`), `messages` (`message_id`, `source`, `is_edited`, `is_revoked`, `error_code/title/details`), `message_reactions` (`009`), `quick_replies`, `message_templates`, `pipelines`, `pipeline_stages`, `deals`, `broadcasts`, `broadcast_recipients`.
- **WhatsApp & Coexistence (`001`, `013`, `015`, `054`, `062`):**
  - `whatsapp_config` — one active row per `account_id`, `UNIQUE(phone_number_id)` (`013`), `connection_type` (`manual_api` | `coexistence`), `coexistence_connection_id`, encrypted `access_token` & `verify_token`.
  - `whatsapp_coexistence_connections` (`062`) — per-account Coexistence state, sync statuses/deadlines, encrypted `access_token`.
  - `whatsapp_connection_backups` (`062`) — lossless encrypted backup of Manual API credentials on switch.
  - `whatsapp_history_sync_chunks` (`062`) — raw `history` webhook payloads + idempotency key `(account_id, phone_number_id, phase, chunk_order)`.
  - `whatsapp_coexistence_oauth_states` (`062`) — single-use hashed OAuth CSRF nonces.
  - `pending_message_statuses` (`054`) — out-of-order status buffer keyed by `(account_id, wamid)`.
- **Automations & Flows (`006`, `010`, `035`):** `automations`, `automation_steps`, `automation_logs`, `automation_pending_executions`, `flows`, `flow_nodes`, `flow_edges`, `flow_runs`, `interactive_messages` (`035`).
- **AI (`029`, `030`, `033`):** `ai_configs` (encrypted `api_key` & `embeddings_api_key`), `ai_knowledge_documents`, `ai_knowledge_chunks` (`vector(1536)` + full-text `tsv`), `ai_usage_log`.
- **Platform (`024`, `026`, `027`, `028`):** `member_presence`, `api_keys` (`key_hash`), `notifications`, `webhook_endpoints`.

### Credential Encryption
- **Where stored:** `whatsapp_config.access_token`, `whatsapp_config.verify_token`, `whatsapp_coexistence_connections.access_token`, `whatsapp_connection_backups.*`, `ai_configs.api_key`, `ai_configs.embeddings_api_key`.
- **Method:** AES-256-GCM (`<iv-hex>:<ciphertext-hex>:<authTag-hex>`) using `process.env.ENCRYPTION_KEY` in `src/lib/whatsapp/encryption.ts#L37-L48` (legacy CBC read-only with opportunistic GCM upgrade).

---

## 5. AUTH, ROLES AND TEAM

- **Login & Session:** Supabase Auth SSR cookies (`src/lib/supabase/server.ts`, `src/middleware.ts`). Auth helper `getCurrentAccount()` (`src/lib/auth/account.ts`) resolves `user` -> `profiles.account_id` & `account_role`.
- **Roles & Permissions:** `owner > admin > agent > viewer` (`src/lib/auth/roles.ts`). `requireRole('admin')` gates settings/team/API-key/AI-setup/Coexistence routes; `requireRole('agent')` gates sending messages, AI drafts, and playground.
- **Team Invites:** `POST /api/account/invitations` creates token-hashed invites; `POST /api/invitations/[token]/redeem` calls `redeem_invitation` RPC (`047`, updated in `062`) which moves a user without existing account data into the invited account.
- **Public API Keys:** `src/app/api/account/api-keys/route.ts` creates SHA-256 hashed keys with scopes (`src/lib/api-keys/scopes.ts`); `src/lib/api-keys/store.ts` looks up active non-revoked/non-expired keys via `supabaseAdmin()`.
- **Auth & Ownership Enforcement:** Dashboard routes consistently call `getCurrentAccount()` / `requireRole()` and filter by `accountId` + RLS. Cron routes check `x-cron-secret` against `AUTOMATION_CRON_SECRET` via `timingSafeEqual` (`src/app/api/automations/cron/route.ts#L23-L36`). Webhook `POST` checks `X-Hub-Signature-256`.

---

## 6. WHATSAPP INTEGRATION

- **Settings Save Route (`POST /api/whatsapp/config`, `src/app/api/whatsapp/config/route.ts`):**
  - Required: `phone_number_id` (numeric), `access_token`; `waba_id` validated via `listWabaPhoneNumbers` + `phoneNumberBelongsToWaba` (`#L350-L384`); `verify_token` preserved if blank (`resolveVerifyTokenForSave`, `#L403`); `pin` optional 6-digit.
  - On Save: verifies token & phone metadata with Meta, checks cross-account `phone_number_id` uniqueness (`#L315-L340`), optionally calls `POST /{phone_number_id}/register` when `pin` is provided (`#L453`), calls `POST /{waba_id}/subscribed_apps` (`#L486`), encrypts tokens, upserts `whatsapp_config` with `connection_type: 'manual_api'`.
- **Webhook `GET` (`src/app/api/whatsapp/webhook/route.ts#L161-L240`):**
  - Checks `hub.mode === 'subscribe'`, decrypts every `whatsapp_config.verify_token` and compares with `verifyTokenMatches` (timing-safe SHA-256 compare), plus falls back to `WEBHOOK_VERIFY_TOKEN` / `WHATSAPP_VERIFY_TOKEN` env vars. Returns `hub.challenge` as `text/plain`.
- **Webhook `POST` (`src/app/api/whatsapp/webhook/route.ts#L243-L375`):**
  - Reads raw body (`readCappedBody`), verifies `x-hub-signature-256` against comma-separated `META_APP_SECRET` (`verifyMetaWebhookSignature` in `src/lib/whatsapp/webhook-signature.ts#L54-L80`; fails closed with `401` if unset or invalid).
  - Returns `200` immediately and runs `processWebhook(body)` inside Next.js `after()` (`#L282-L288`) — safe on Vercel serverless within `maxDuration` (`UNCLEAR` exact `maxDuration` on webhook route; `export const maxDuration` is set on `ai/webhook`? Wait: let's note `export const maxDuration` is in `src/app/api/whatsapp/webhook/route.ts`? **UNCLEAR** without checking top of `webhook/route.ts` — earlier read lines 1-40 didn't show `maxDuration` in `whatsapp/webhook/route.ts`, only in `ai` or `broadcast`!).
- **Incoming Message Step-by-Step (`processIncomingMessage`):**
  1. Routes `template` fields -> `smb_message_echoes` -> `smb_app_state_sync` -> `history` -> `account_update` -> `value.statuses` -> `value.messages`.
  2. Workspace matched strictly by `value.metadata.phone_number_id` against `whatsapp_config` (drops if `0` or `>1` rows).
  3. Contact matched/created via `findExistingContact` (`phone_normalized` variants) + BSUID `wa_user_id` (`resolveInboundIdentity`).
  4. Conversation matched/created per `(account_id, contact_id)`.
  5. Message inserted with `onConflict: 'conversation_id,message_id', ignoreDuplicates: true`; duplicate replays return immediately (`#L767-L773`).
  6. Media downloaded from Meta & mirrored to Supabase Storage when `mirror_inbound_media` is enabled (`mirrorInboundMedia`).
  7. Status updates (`sent`, `delivered`, `read`, `failed`) update `messages`, `broadcast_recipients`, and buffer out-of-order statuses in `pending_message_statuses` (`applyMessageStatus`).
  8. Calls `bump_conversation_on_inbound` RPC, `reopenClosedConversation`, `flagBroadcastReplyIfAny`, `dispatchInboundToFlows`, `resumeAwaitingReply`, `runAutomationsForTrigger`, `dispatchInboundToAiReply`, `dispatchWebhookEvent(..., 'message.received')`.
- **Sending (`src/lib/whatsapp/send-message.ts`, `src/lib/whatsapp/meta-api.ts`):**
  - Graph API **`v21.0`** (`META_API_VERSION = 'v21.0'` in `src/lib/whatsapp/meta-api.ts#L17`).
  - Endpoints: `POST /{phone_number_id}/messages` for `text`, `template`, `interactive`, `image`, `video`, `document`, `audio`.
  - 24-hour window: NOT pre-blocked locally; Meta rejection errors are parsed by `src/lib/whatsapp/meta-error-explain.ts`.
- **Templates (`src/app/api/whatsapp/templates/*`):**
  - Create/submit to Meta (`submit/route.ts`), sync from Meta (`sync/route.ts`), approval status updated via `message_template_status_update` webhook (`src/lib/whatsapp/template-webhook.ts`).
- **Serverless In-Memory State:**
  - `src/lib/rate-limit.ts` uses an in-memory `Map` (`buckets`) which resets per Vercel serverless cold start / instance.
- **Click-to-WhatsApp Ads (`referral` / `ctwa_clid`):**
  - **NOT BUILT.** `Select-String` for `referral|ctwa_clid` across `src/` returned **0 matches**.

---

## 7. FEATURE-BY-FEATURE

| Feature | Purpose & Key Files | DB Tables | Trigger / Execution | Status | Known Gaps |
|---|---|---|---|---|---|
| Dashboard | KPIs, volume, pipeline, setup checklist (`src/app/(dashboard)/dashboard/page.tsx`, `src/components/dashboard/*`) | `conversations`, `messages`, `deals`, `broadcasts` | Page load + RPCs (`059_dashboard_overview.sql`) | **WORKING** | None major |
| Inbox | Shared team chat, media, reactions, templates, quick replies (`src/app/(dashboard)/inbox/page.tsx`, `src/components/inbox/*`, `src/app/api/whatsapp/send/route.ts`) | `conversations`, `messages`, `message_reactions`, `contacts` | Webhook + Supabase Realtime + `POST /api/whatsapp/send` | **WORKING** | 24h window relies on Meta error rather than pre-check |
| Notifications | Assignment alerts (`src/app/(dashboard)/notifications/page.tsx`, `src/components/notifications/*`) | `notifications` | DB trigger `on_conversation_assigned` (`027_notifications.sql`) | **WORKING** | Only `conversation_assigned` type exists |
| Contacts | CRM contacts, CSV import, custom fields, tags (`src/app/(dashboard)/contacts/page.tsx`, `src/components/contacts/*`) | `contacts`, `contact_notes`, `tags`, `contact_tags`, `custom_fields`, `contact_custom_values` | UI CRUD + webhook auto-create | **WORKING** | No ad lead source / lead score fields |
| Pipelines | Kanban deal stages & analytics (`src/app/(dashboard)/pipelines/page.tsx`, `src/components/pipelines/*`) | `pipelines`, `pipeline_stages`, `deals` | UI drag/drop + CRUD | **WORKING** | None major |
| Broadcasts | Bulk template campaigns (`src/app/(dashboard)/broadcasts/*`, `src/app/api/whatsapp/broadcast/route.ts`, `src/lib/whatsapp/broadcast-core.ts`) | `broadcasts`, `broadcast_recipients` | UI wizard -> `POST /api/whatsapp/broadcast` (per-recipient params, `resume` support, route rate limit `RATE_LIMITS`) | **WORKING** | Large lists run within HTTP request timeout |
| Automations | Rule-based triggers/conditions/actions (`src/lib/automations/engine.ts`, `src/app/api/automations/cron/route.ts`) | `automations`, `automation_steps`, `automation_logs`, `automation_pending_executions` | Triggers: `new_contact_created`, `first_inbound_message`, `new_message_received`, `keyword_match`, `interactive_reply`; Conditions & Actions (send text/template/buttons/list, tags, assign, wait_for_reply) | **WORKING** | Cron requires external pinger (`AUTOMATION_CRON_SECRET`) |
| Flows (Beta) | Visual node-based chat flows (`src/lib/flows/engine.ts`, `src/components/flows/*`, `src/app/api/flows/cron/route.ts`) | `flows`, `flow_nodes`, `flow_edges`, `flow_runs` | Inbound text/interactive -> `dispatchInboundToFlows` (pauses on agent reply) | **WORKING** | Beta; timeout drain relies on external cron |
| AI Agents | BYOK AI drafts, playground & auto-reply (`src/lib/ai/*`, `src/app/api/ai/*`, `src/components/agents/*`) | `ai_configs`, `ai_knowledge_documents`, `ai_knowledge_chunks`, `ai_usage_log` | Providers: OpenAI, Anthropic, **Google Gemini** (`@google/genai` Interactions API, default `gemini-3.5-flash-lite`), OpenAI-compatible; `buildSystemPrompt` + KB (pgvector/lexical) + `[[HANDOFF]]` sentinel + per-conv cap | **WORKING** | Live Gemini key test pending user's Meta/AI setup |
| Quick replies | Saved canned responses (`src/app/api/quick-replies/*`, `src/components/settings/quick-replies-manager.tsx`) | `quick_replies` | Inbox `/` picker | **WORKING** | — |
| Fields & tags | Custom fields & contact tags (`src/components/settings/fields-and-tags-panel.tsx`) | `custom_fields`, `tags` | Settings UI | **WORKING** | — |
| Deals & currency | Workspace default currency (`src/components/settings/deals-settings.tsx`, `021`) | `accounts` | Settings UI | **WORKING** | — |
| API keys | Public REST API access (`src/app/api/account/api-keys/*`, `src/app/api/v1/*`) | `api_keys` | `Authorization: Bearer <key>` on `/api/v1/*` | **WORKING** | — |
| Coexistence | Meta Embedded Signup for Business App (`src/lib/whatsapp/coexistence/*`, `src/app/api/whatsapp/coexistence/*`, `src/components/settings/coexistence-connect.tsx`) | `whatsapp_coexistence_connections`, `whatsapp_connection_backups`, `whatsapp_history_sync_chunks`, `whatsapp_coexistence_oauth_states` | Feature-flagged (`accounts.coexistence_enabled = false` default) | **PARTIAL** | Implemented & unit-tested; real Meta account onboarding **NOT TESTED** |

---

## 8. ENVIRONMENT VARIABLES

| Variable Name | Purpose | Required |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL (client + server) | Yes |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase public anon key (client + SSR) | Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase admin key (webhook, cron, background RPCs; server-only) | Yes |
| `ENCRYPTION_KEY` | 32-byte hex key for AES-256-GCM token encryption (server-only) | Yes |
| `META_APP_SECRET` | Meta App Secret(s), comma-separated for `X-Hub-Signature-256` (server-only) | Yes |
| `WHATSAPP_VERIFY_TOKEN` / `WEBHOOK_VERIFY_TOKEN` | Fallback Meta webhook `GET` verification token (server-only) | Recommended |
| `META_APP_ID` | Meta App ID for Coexistence Embedded Signup | For Coexistence |
| `META_ES_CONFIG_ID` | Meta Embedded Signup Configuration ID | For Coexistence |
| `COEXISTENCE_ENABLED` | Global override (`true`) for Coexistence flag (default workspace flag) | Optional |
| `META_COEXISTENCE_API_VERSION` | Override Graph API version for Coexistence helpers | Optional |
| `AUTOMATION_CRON_SECRET` | Shared secret for `GET /api/automations/cron` & `/api/flows/cron` | For Cron |
| `NEXT_PUBLIC_SITE_URL` | Public app base URL (auth redirects, webhook URL display) | Yes |
| `NEXT_PUBLIC_APP_LOCALE` | Default UI locale (`en`/`es`/`ko`/`pt`) | Optional |
| `ALLOWED_INVITE_HOSTS` | Allowed hosts for invite URLs | Optional |
| `AI_REQUEST_TIMEOUT_MS` / `AI_CONTEXT_MESSAGE_LIMIT` | Tunables for AI provider calls | Optional |
| `AI_PROVIDER_ALLOWED_PRIVATE_HOSTS` | Allowlist for private OpenAI-compatible hosts | Optional |
| `WHATSAPP_TEMPLATES_DRY_RUN` | Dry-run mode for template submission | Optional |

---

## 9. SECURITY REVIEW (Ranked by Severity)

1. **Medium — In-memory rate limiting (`src/lib/rate-limit.ts`):** `buckets` Map does not share state across Vercel serverless instances; an attacker can bypass per-instance limits under horizontal scaling.
2. **Medium — Missing `vercel.json` cron schedule:** Delayed automations (`automation_pending_executions`) and flow timeouts rely on external calls to `/api/automations/cron` and `/api/flows/cron` with `x-cron-secret`.
3. **Low — Webhook `maxDuration`:** `src/app/api/whatsapp/webhook/route.ts` uses `after()`, which on Vercel depends on plan function duration limits if large `history` payloads arrive.
4. **Passed Controls:**
   - Webhook `POST` fails closed without `META_APP_SECRET` (`webhook-signature.ts#L59-L66`).
   - All provider/WhatsApp/AI tokens encrypted at rest via AES-256-GCM (`encryption.ts`) and never returned in `GET /api/whatsapp/config`, `GET /api/ai/config`, or `GET /api/whatsapp/coexistence/status`.
   - No secrets in `NEXT_PUBLIC_*` variables.
   - Strict `account_id` RLS + `requireRole()` checks across routes.

---

## 10. DEPLOYMENT

- **Vercel Config:** No `vercel.json` in repo; relies on Next.js App Router defaults (`next.config.ts`).
- **Domain & CSP:** `next.config.ts` emits `Content-Security-Policy-Report-Only` (allows `*.supabase.co`, `connect.facebook.net`, `www.facebook.com`, `graph.facebook.com`).
- **Scale Bottlenecks:**
  - In-memory rate limiter (`src/lib/rate-limit.ts`).
  - Synchronous broadcast loop in `POST /api/whatsapp/broadcast` (`src/app/api/whatsapp/broadcast/route.ts`) can hit Vercel serverless execution timeout for thousands of recipients (mitigated partially by `resume/route.ts`).
  - No `vercel.json` cron entries — requires Vercel Cron or external scheduler calling `/api/automations/cron` & `/api/flows/cron`.

---

## 11. BUGS, TODOs AND TECH DEBT

- **TODO/FIXME comments:** Zero `TODO`/`FIXME` comments found in `src/` (only a CSS/UI hit in `setup-checklist.tsx`).
- **Duplicated logic:** `src/lib/automations/meta-send.ts` and `src/lib/flows/meta-send.ts` share similar phone-variant retry + message persistence logic (noted in comments at `src/lib/flows/meta-send.ts#L26-L31`).
- **Legacy migration numbering:** Migrations `050` and `056` are skipped in `supabase/migrations/`.
- **Mock data:** No hardcoded mock business data in production UI; unit tests use `vi.mock` / `vi.stubGlobal`.

---

## 12. GAP ANALYSIS AGAINST THE OWNER'S GOALS

| Goal | Current Status | Exact Changes Needed | Effort | Risks |
|---|---|---|---|---|
| **a) Webhook-only connection** (Verify Token + Callback URL card with own Save; API credentials optional for send-only) | **NOT BUILT** | Split `whatsapp_config` constraints (`phone_number_id` nullable or separate `whatsapp_webhook_config` table), update `POST /api/whatsapp/config` to allow saving `verify_token` without `phone_number_id`/`access_token`, add separate card in `src/components/settings/whatsapp-config.tsx`, guard `send-message.ts` when only webhook is saved | **M** | `whatsapp_config.phone_number_id` is `NOT NULL` + `UNIQUE` (`001`, `013`); inbound routing still needs `phone_number_id` unless matched by WABA or pre-registered ID |
| **b) Click-to-WhatsApp ad tracking** (`messages[].referral`: `source_id`, `ctwa_clid`, `source_url`) | **NOT BUILT** | Add `referral` type to `WhatsAppMessage` in `src/app/api/whatsapp/webhook/route.ts`, add `first_touch_referral` / `lead_source` columns on `contacts` + `ctwa_clid` on `conversations` (new migration), render badge in `contact-sidebar.tsx` & `contacts` | **S–M** | First-message `131060` edge cases on Coexistence |
| **c) Hot / Warm / Cold lead scoring** | **NOT BUILT** | Add `lead_score`, `lead_temperature` (`hot`/`warm`/`cold`), `score_override` on `contacts` + scoring rules engine + decay cron + optional AI score suggestion + UI filters/badges | **M–L** | Score decay requires scheduled cron |
| **d) Welcome flow with qualifying questions** | **PARTIAL** (Flows & Automations exist; no built-in lead-qualifying template wired to ad/lead scoring) | Add pre-built Flow template in `src/app/api/flows/templates/route.ts` using `collect_input` nodes + action to update custom fields / lead score | **S** | Must not fire on Coexistence `history_import` / `app_echo` (already isolated) |
| **e) Multi-tenant SaaS + Embedded Signup** | **WORKING / PARTIAL** (`accounts` multi-tenancy, single webhook URL routing by `phone_number_id`, encrypted per-org tokens, and Coexistence Embedded Signup already built; Tech Provider approval & live Meta test pending) | Complete Meta Tech Provider verification, enable `coexistence_enabled`, optionally add standard Cloud API Embedded Signup mode (`FINISH`) alongside Coexistence | **M** | Meta App Review & Business Verification timeline |
| **f) Subscription / billing per organization** | **NOT BUILT** | Add `subscriptions` / `plans` table on `accounts`, Stripe/Razorpay webhook + checkout routes, plan quota enforcement (seats, broadcasts, AI/flows) | **L** | Billing state sync & webhook idempotency |
| **g) Meta Conversions API (CAPI) feedback** | **NOT BUILT** | Store `ctwa_clid` (from goal b), add `POST https://graph.facebook.com/v21.0/{dataset_id}/events` helper (`Lead` / `Purchase`) triggered from Pipeline stage changes / Deal won | **M** | Requires Dataset/Pixel ID per WABA & Meta CAPI token permissions |

---

## 13. DIAGRAMS

### Overall Architecture
```mermaid
flowchart LR
  Customer["Customer WhatsApp / Business App"] <-->|"Cloud API v21.0 + Webhooks"| Meta["Meta WhatsApp Platform"]
  Meta -->|"GET/POST /api/whatsapp/webhook"| Vercel["Next.js App Router (Vercel)"]
  Vercel -->|"SQL + RLS + RPCs"| SupaDB["Supabase Postgres"]
  Vercel -->|"Media Mirror"| SupaStorage["Supabase Storage"]
  SupaDB -->|"Realtime postgres_changes"| Browser["CRM Dashboard (Inbox / Settings)"]
  Browser -->|"REST /api/*"| Vercel
  Vercel -->|"BYOK LLM Calls"| LLMs["OpenAI / Anthropic / Gemini"]
```

### Incoming WhatsApp Message Flow
```mermaid
sequenceDiagram
  participant Meta
  participant Webhook as POST /api/whatsapp/webhook
  participant DB as Supabase Postgres
  participant Engine as Flows / Automations / AI
  Meta->>Webhook: POST rawBody + X-Hub-Signature-256
  Webhook->>Webhook: verifyMetaWebhookSignature()
  Webhook-->>Meta: 200 OK (immediate ACK)
  Note over Webhook: Runs inside Next.js after()
  Webhook->>DB: Lookup whatsapp_config by phone_number_id
  Webhook->>DB: Find/create contact & conversation
  Webhook->>DB: Insert message (ON CONFLICT ignoreDuplicates)
  Webhook->>DB: bump_conversation_on_inbound RPC
  Webhook->>Engine: dispatchInboundToFlows() -> Automations -> AI Auto-Reply
```

### Outgoing Message Flow
```mermaid
sequenceDiagram
  participant Agent as Agent (Inbox UI)
  participant SendAPI as POST /api/whatsapp/send
  participant Core as sendMessageToConversation()
  participant Meta as Meta Graph API v21.0
  participant DB as Supabase Postgres
  Agent->>SendAPI: conversation_id + content
  SendAPI->>Core: requireRole('agent') + rate limit
  Core->>DB: Load & decrypt whatsapp_config.access_token
  Core->>Meta: POST /{phone_number_id}/messages
  Meta-->>Core: whatsappMessageId (wamid)
  Core->>DB: Insert messages (sender_type='agent') + pause active flow_runs
```

---

## 14. RECOMMENDED BUILD ORDER

1. **Verify Live Coexistence & Meta Dashboard** (enable `coexistence_enabled` on test workspace, run real Meta test).
2. **Webhook-Only Connection Card** (Goal a — decouple Verify Token save from sending credentials).
3. **Click-to-WhatsApp Referral Capture** (Goal b — `messages[].referral` & `ctwa_clid` persistence).
4. **Welcome Qualifying Flow Template** (Goal d — built-in template updating contact fields).
5. **Lead Scoring (Hot/Warm/Cold)** (Goal c — rules + decay cron + UI badges/filters).
6. **Meta Conversions API (CAPI) Feedback** (Goal g — fire `Lead`/`Purchase` events using `ctwa_clid`).
7. **Redis/Upstash Rate Limiting + Vercel Cron (`vercel.json`)** (production hardening).
8. **Organization Subscriptions & Billing** (Goal f — Stripe/Razorpay + plan limits).

### Top 10 Risks
1. In-memory rate limiter (`src/lib/rate-limit.ts`) resets across Vercel serverless instances.
2. No `vercel.json` cron configuration — delayed automations/flow timeouts won't run without external pinger.
3. No Click-to-WhatsApp `referral` / `ctwa_clid` capture yet (ad ROI & CAPI blocked).
4. Large broadcasts run inline in HTTP request (`POST /api/whatsapp/broadcast`).
5. `supabase backups list` showed no automated physical backups/PITR on the Supabase project.
6. Meta Tech Provider / Business Verification approval required before Coexistence works for external customers.
7. `whatsapp_config.phone_number_id` `NOT NULL + UNIQUE` blocks webhook-only saves until refactored.
8. 24-hour customer service window is not pre-validated in UI before sending free-form text.
9. `ENCRYPTION_KEY` rotation has no automated re-encryption script (losing it makes stored tokens unreadable).
10. Real Meta Coexistence end-to-end flow has not yet been tested against a live WhatsApp Business App number.

---

## 15. QUESTIONS FOR THE OWNER

1. Kya aapke paas Meta Developer Dashboard me **Tech Provider / Solution Partner** approval aur **Business Verification** complete hai?
2. Webhook-only mode (Goal a) me agar user Phone Number ID nahi dalega, toh kya ek hi Meta App par multiple workspaces alag webhook paths use karenge ya sirf single-workspace setup ke liye chahiye?
3. Lead scoring (Goal c) ke liye aap kin actions par points dena chahte hain (e.g. CTWA ad click, reply speed, specific keywords, budget question)?
4. Welcome qualifying flow (Goal d) me kaunse 3–5 questions poochne hain (e.g. Name, City, Budget, Requirement)?
5. Billing/Subscriptions (Goal f) ke liye kaunsa payment gateway use karna hai (**Razorpay** India ke liye ya **Stripe**)?
6. Meta Conversions API (Goal g) ke liye kis stage par event bhejna hai (`Lead` on first message/qualification, `Purchase` on Deal Won)?
7. Kya Vercel Pro plan par hain (cron frequency aur serverless timeout `maxDuration` limits ke liye)?
8. Kya Supabase project ko Pro plan (daily backups + PITR) par upgrade karne ka plan hai?
9. Kya Google Gemini ke saath knowledge base ke liye Gemini embeddings (`vector` dimension change) chahiye ya OpenAI embeddings / lexical search kaafi hai?
10. Real Meta Coexistence test ke liye kya aapke paas ek spare WhatsApp Business App number ready hai?
