# Phase 0 — Complete Performance Diagnostic Report (Read-Only)

**Date:** 2026-12-24  
**Repository:** `d:\Nedvix_Crm\wacrm-main`  
**Status:** Read-only diagnostic export complete. No application code, database migrations, configurations, or production data were modified.

---

## 1. Current Git Workspace Status

- **Current `HEAD` Commit:** `e8aac4f` (`feat: approved WhatsApp template dropdown, payroll delivery tracking, retry and employee ID display fixes`)
- **Rejected Optimization Edits:** Confirmed absent from the working tree (`src/app/api/billing/overview/route.ts`, `src/lib/billing/permissions.ts`, `src/app/api/pipelines/leads/route.ts`, and the rejected `src/lib/billing/pdf.ts` optimization edits).
- **Remaining Uncommitted Changes (Previously Approved Work Only):**
  - `M src/lib/billing/pdf.ts` — Preview-matched salary slip PDF layout.
  - `M src/lib/billing/security-and-pdf.test.ts` — Regression test for preview-matched salary slip PDF rendering across `modern`, `classic`, and `minimal` templates.

---

## 2. Recent Performance Regressions & Responsible Commits

| Commit | Summary | Scope & Performance Impact |
|---|---|---|
| `e8aac4f` | Approved WhatsApp template dropdown, payroll delivery tracking, retry, employee ID display | **Mostly module-local** (Billing/Payroll). Added best-effort `applyPayrollWhatsAppStatus` inside `handleStatusUpdate` in `src/app/api/whatsapp/webhook/route.ts:719-729`. |
| `a8f9b84` | Auto employee ID and autofill fix | **Module-local** (Payroll employees & modal). |
| `f548c6c` | Workforce portal activation, organization branding, attendance timezone | **Module-local** (Workforce portal & `093_workforce_timezone_v2.sql`). |
| `c7e47cd` | Employee attendance portal, workforce management, payroll automation | **Module-local** (Workforce & `092_workforce.sql`). |
| `2c74a78` | PDF generation and direct WhatsApp document delivery | **Module-local** (Billing/Payroll/WhatsApp PDF delivery). |
| `6967567` | Billing, payroll, WhatsApp salary slips, Razorpay integration | Added Billing nav entry in `dashboard-shell.tsx`; isolated DB tables (`service_role` access). |
| `906c490` | Optimize CRM loading speed and reduce redundant auth queries | **Global:** Introduced `resolveServerIdentity()` hydration in `src/app/(dashboard)/layout.tsx:27`. |
| `a906aa8` | Fix duplicate realtime subscription and improve organization mobile UI | **Global:** Wired `useTotalUnread` in `src/app/(dashboard)/dashboard-shell.tsx:46-49`. |
| `fa5257b` | Production lifecycle security (`082`), AI auto-assign, auth performance | **Global DB RLS:** Added `AS RESTRICTIVE` `sa4_lifecycle_guard` policies across 7 core tables in `supabase/migrations/082_repair_organization_lifecycle.sql:142-197`. |

---

## 3. Detailed Findings for `touch_presence` and `dashboard_overview`

### A. `touch_presence`
- **Client Caller:** `src/components/presence/presence-heartbeat.tsx:21-102`, mounted globally in `src/app/(dashboard)/dashboard-shell.tsx:100`.
- **Execution Pattern:** Fires on mount, every `30_000 ms` (`HEARTBEAT_MS` in `src/lib/presence.ts:18`), and on `visibilitychange` + `window.focus` (coalesced only within `1_000 ms` at `presence-heartbeat.tsx:55-58`). Has **no in-flight guard** if a previous `touch_presence` RPC is still pending.
- **SQL Definition:** `supabase/migrations/024_member_presence.sql:56-91` (`SECURITY DEFINER`):
  1. `SELECT account_id INTO v_account_id FROM profiles WHERE user_id = auth.uid();`
  2. `INSERT INTO member_presence (user_id, account_id, status, last_seen_at) VALUES (...) ON CONFLICT (user_id) DO UPDATE ...;`
- **Indexes & Locks:** PK on `member_presence(user_id)` and `member_presence_account_idx` on `(account_id)`. Touches only `profiles` (read) and `member_presence` (1-row upsert); does not lock `messages`, `conversations`, or `deals`.

### B. `dashboard_overview`
- **Client Caller:** `src/app/(dashboard)/dashboard/page.tsx:64-114` → `src/lib/dashboard/overview.ts:181`.
- **Execution Pattern:** Fires on mount/range change, every `60_000 ms` via `setInterval` (`POLL_MS`, `dashboard/page.tsx:87-93`), **and** on every `messages` or `conversations` Realtime event (`useRealtime` at `dashboard/page.tsx:108-112`, `2_000 ms` debounce). Has **no in-flight guard** (uses `requestRef` to ignore stale responses, but still fires overlapping SQL queries).
- **SQL Definition:** `supabase/migrations/059_dashboard_overview.sql:165-646` (`SECURITY DEFINER STABLE`):
  - `msgs` CTE (`lines 303-308`): Scans `messages` joined with `conversations` over `2 * p_days + 1` days (up to 181 days when `p_days = 90`).
  - `streams` CTE (`lines 309-327`): Runs `lag(...) OVER (PARTITION BY conversation_id ORDER BY created_at, id)` twice (`UNION ALL`).
  - `turns` CTE (`lines 328-349`): Executes a `CROSS JOIN LATERAL` correlated lookup on `messages` for every customer turn.
  - `team` subquery (`lines 367-395`): Runs correlated `count(*)` and `percentile_cont(0.5)` scans per team member, plus `LEFT JOIN member_presence`.

### C. Realtime Subscriptions & Client Transport
- **Singleton Browser Client:** `src/lib/supabase/client.ts:7-18` shares one `createBrowserClient` instance (and Supabase Auth's `navigator.locks` token lock) across all client calls.
- **Per-Tab Channel Count:** `DashboardShell` + `useAuth` + `Sidebar` open up to **6 global channels** (`account-entitlements`, `account-lifecycle`, `total-unread-realtime`, `notifications-unread-count`, `browser-notifications`, `assignment-toast`), plus page-level channels (`dashboard-overview`, `inbox-realtime`, `presence`, `pipelines:deals`, `notifications-page`).
- **Unfiltered Channels:** `src/hooks/use-realtime.ts:51,62` (`messages`, `conversations`), `src/hooks/use-total-unread.ts:67` (`conversations`), and `src/hooks/use-browser-notifications.ts:127` (`messages`) subscribe without an `account_id` filter.

---

## 4. Confirmed vs. Suspected Root Causes

| Production Evidence | Confirmed Root Causes | Suspected Root Causes (Needs Live Telemetry) |
|---|---|---|
| `touch_presence` failed at `53.84s` & succeeded at `20.03s` | `touch_presence` SQL is an O(1) single-row upsert and cannot inherently take 20–54s on an uncontested DB. Overlapping calls are unguarded on `visibilitychange`/interval. | **A) Browser Auth Lock / Token Refresh Contention:** Concurrent `supabase.rpc` / `.from` calls queueing on `navigator.locks` during token refresh.<br>**B) Supabase DB CPU/IO or PgBouncer Pool Saturation:** Heavy `dashboard_overview` scans + Realtime RLS fan-out + webhooks queuing trivial RPCs until timeout (~54s). |
| `dashboard_overview` responded in `18.41s` | Heavy multi-CTE SQL (`CROSS JOIN LATERAL` + `lag()` over up to 181 days) re-triggered by both 60s `setInterval` and unfiltered `useRealtime` events. | Growing `messages`/`conversations` table volume + concurrent DB/pool contention. |
| Other dashboard responses `249–616 ms` | Routes not queued behind heavy SQL or client Auth lock respond normally. | Confirms bottlenecks are concentrated in client-side Supabase RPC/Realtime paths and heavy DB queries. |
| Multiple WebSocket entries & intermittent failures | Multiple tabs, `accountId` state transitions (`null` → ID), or network drops trigger `realtime-js` reconnects across 6–8 channels. | Realtime server backpressure from unfiltered `messages`/`conversations` RLS evaluation. |

---

## 5. Production Diagnostic Requirements

### Telemetry & Browser Checks
1. **Supabase Dashboard:** Database CPU %, Memory %, Disk IO/IOPS, PgBouncer pool wait time, and Realtime connection/RLS drop metrics during slow periods.
2. **Browser DevTools (Network & Console):** Check whether `touch_presence` / `dashboard_overview` stall in `Queueing`/`Stalled` (or behind `auth/v1/token?grant_type=refresh_token`) vs. `Waiting (TTFB)`, and check for `NavigatorLockAcquireTimeoutError`.
3. **Vercel Logs:** p95/p99 duration and `maxDuration = 60` timeouts for `/api/whatsapp/webhook`, `/api/billing/overview`, and `/api/pipelines/leads`.

### Safe Read-Only Diagnostic SQL Queries (Supabase SQL Editor)
```sql
-- 1. Active queries and lock waits
SELECT pid, usename, application_name, state, wait_event_type, wait_event,
       now() - query_start AS duration, left(query, 120) AS query_preview
FROM pg_stat_activity
WHERE datname = current_database()
  AND state <> 'idle'
ORDER BY duration DESC;

-- 2. Table sizes, live tuples, and dead tuple bloat
SELECT relname, n_live_tup, n_dead_tup, last_autovacuum,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size
FROM pg_stat_user_tables
WHERE relname IN ('messages', 'conversations', 'member_presence', 'profiles', 'deals', 'broadcast_recipients')
ORDER BY n_live_tup DESC;

-- 3. Top slow/heavy queries (pg_stat_statements)
SELECT calls,
       round(mean_exec_time::numeric, 2) AS mean_ms,
       round(max_exec_time::numeric, 2) AS max_ms,
       round(total_exec_time::numeric, 2) AS total_ms,
       left(query, 140) AS query_preview
FROM pg_stat_statements
WHERE query ILIKE '%dashboard_overview%'
   OR query ILIKE '%touch_presence%'
   OR query ILIKE '%member_presence%'
   OR query ILIKE '%is_account_accessible%'
ORDER BY total_exec_time DESC
LIMIT 20;

-- 4. Index verification on presence and core messaging tables
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('profiles', 'member_presence', 'messages', 'conversations')
ORDER BY tablename, indexname;
```

---

## 6. Mandatory Constraints for All Future Optimizations

- Zero feature loss.
- Preserve AI auto-replies and automatic read receipts.
- Preserve realtime messaging and notifications.
- Preserve voice note understanding.
- Preserve all WhatsApp automations and flows.
- Preserve existing UI, payroll, billing, and salary slip designs.
- Preserve authentication, permissions, and tenant isolation.
- No production data loss.

---

## 7. Complete Phase 1 Implementation Plan, Affected Files & Risks

All Phase 1 items are application-layer optimizations requiring **zero database migrations**.

| Item | Scope & Changes | Affected Files | Risk |
|---|---|---|---|
| **P1.1: Stabilize Presence & Dashboard Polling** | Add in-flight guard to `PresenceHeartbeat` and skip `touch_presence` on hidden-tab transitions; gate `dashboard/page.tsx` 60s `setInterval` as disconnected-Realtime fallback only; add in-flight guard for `loadOverview`. | `src/components/presence/presence-heartbeat.tsx`, `src/app/(dashboard)/dashboard/page.tsx` | **Low** — Preserves 30s heartbeat & live dashboard updates. |
| **P1.2: Filter & Trim Realtime Subscriptions** | Add `account_id=eq.${accountId}` filter to `useTotalUnread` and `useRealtime` (`conversations`); switch `useTotalUnread` initial count from `fetchAllPages` to `count: "exact", head: true`. | `src/hooks/use-total-unread.ts`, `src/hooks/use-realtime.ts` | **Low** — Preserves unread dot and live message/conversation events. |
| **P1.3: Debounce Search, Fix Mount Waterfalls & Lazy Bundles** | Debounce search in `billing/page.tsx` (stop cross-tab refetch) & `contacts/page.tsx`; await `/api/pipelines/settings` before `loadDeals` in `pipelines/page.tsx`; `next/dynamic` for `SalesIntelligenceView`, `CalendarWorkspace`, `FlowCanvas`; deduplicate `profiles`/`tags`/`whatsapp_config` on `/inbox`. | `src/app/(dashboard)/billing/page.tsx`, `src/app/(dashboard)/contacts/page.tsx`, `src/app/(dashboard)/pipelines/page.tsx`, `src/app/(dashboard)/calendar/page.tsx`, `src/app/(dashboard)/flows/[id]/page.tsx`, `src/app/(dashboard)/inbox/page.tsx`, `src/components/inbox/conversation-list.tsx`, `src/components/inbox/message-thread.tsx`, `src/components/inbox/contact-sidebar.tsx` | **Low** — Preserves all UI, filters, and designs. |
| **P1.4: API, PDF & Bulk Payroll Quick Wins** | Parallelize `billing/overview/route.ts` & remove duplicate `billing_settings`/`isAccountActiveForBackground`; use `requireModule('pipelines', 'viewer')` in `pipelines/leads/route.ts`; cache remote branding images in `pdf.ts` & conditionally embed Devanagari font; batch `payroll_employees` in `salary-slips/bulk/route.ts`. | `src/app/api/billing/overview/route.ts`, `src/lib/billing/permissions.ts`, `src/app/api/pipelines/leads/route.ts`, `src/lib/billing/pdf.ts`, `src/app/api/payroll/salary-slips/bulk/route.ts` | **Low** — Preserves all permissions, tenant isolation, and PDF output. |

*(Phase 2 candidates—pending live SQL telemetry confirmation—include optimizing `dashboard_overview` SQL `LATERAL` scans and eliminating broadcast status webhook amplification in `src/app/api/whatsapp/webhook/route.ts` + `src/lib/whatsapp/message-status-sync.ts`.)*

---

## 8. Regression Testing & Rollback Strategy

- **Verification Suite Required After Phase 1:**
  - `npm run typecheck`
  - `npm run lint`
  - `npx vitest run --maxWorkers=2` (including `presence.test.ts`, `overview.test.ts`, `inbox-regression.test.tsx`, `security-and-pdf.test.ts`, `advanced-payroll-razorpay.test.ts`, `route.test.ts`)
  - `git diff --check`
  - `npm run build`
- **Rollback Strategy:**
  - Because Phase 1 introduces **no SQL migrations or schema changes**, every optimization can be reverted cleanly via `git revert <commit>` or Vercel Instant Rollback with zero risk of data loss or schema drift.

---

*Phase 0 report exported. Awaiting explicit approval before starting Phase 1.*
