import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const mockChannel = vi.fn()
const mockSubscribe = vi.fn()
const mockRemoveChannel = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/inbox',
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}))

vi.mock('@/hooks/use-auth', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    user: { id: 'u-1', email: 'owner@example.com' },
    loading: false,
    profile: { user_id: 'u-1', full_name: 'Owner', email: 'owner@example.com', account_role: 'owner' },
    profileLoading: false,
    account: { id: 'acc-1', name: 'Test Org' },
    accountId: 'acc-1',
    accountRole: 'owner',
    lockedModules: [],
    entitlementsLoading: false,
    accountRestriction: null,
    signOut: vi.fn(),
  }),
}))

vi.mock('@/hooks/use-unread-notifications', () => ({
  useUnreadNotifications: () => 0,
}))

vi.mock('@/hooks/use-can', () => ({
  useCan: () => true,
}))

vi.mock('@/hooks/use-presence', () => ({
  usePresence: () => ({
    getPresence: () => 'offline',
    getRow: () => null,
  }),
}))

vi.mock('@/hooks/use-realtime', () => ({
  useRealtime: vi.fn(),
}))

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({
        gt: () => ({
          order: () => {
            const chain = {
              limit: async () => ({ data: [], error: null }),
              gt: async () => ({ data: [], error: null }),
            }
            return {
              limit: () => Object.assign(Promise.resolve({ data: [], error: null }), chain),
            }
          },
        }),
        eq: () => ({
          order: () => ({
            limit: async () => ({ data: [], error: null }),
          }),
          maybeSingle: async () => ({ data: null, error: null }),
        }),
        order: () => ({
          limit: async () => ({ data: [], error: null }),
        }),
      }),
    }),
    channel: (name: string) => {
      mockChannel(name)
      const ch = {
        on: () => ch,
        subscribe: () => {
          mockSubscribe(name)
          return ch
        },
      }
      return ch
    },
    removeChannel: mockRemoveChannel,
  }),
}))

import { DashboardShell } from '@/app/(dashboard)/dashboard-shell'
import { MobileBottomNav } from '@/components/layout/mobile-bottom-nav'
import { Sidebar } from '@/components/layout/sidebar'
import { loadUnreadConversationIds } from '@/hooks/use-total-unread'

describe('Mobile Navigation & Single Unread Subscription', () => {
  it('MobileBottomNav does not call useTotalUnread directly and receives totalUnread as prop', () => {
    const mobileNavSrc = readFileSync(
      resolve(process.cwd(), 'src/components/layout/mobile-bottom-nav.tsx'),
      'utf8',
    )
    expect(mobileNavSrc).not.toContain('useTotalUnread')
    expect(mobileNavSrc).toContain('totalUnread: number')

    const sidebarSrc = readFileSync(
      resolve(process.cwd(), 'src/components/layout/sidebar.tsx'),
      'utf8',
    )
    expect(sidebarSrc).toContain('enabled: totalUnreadProp === undefined')

    const shellSrc = readFileSync(
      resolve(process.cwd(), 'src/app/(dashboard)/dashboard-shell.tsx'),
      'utf8',
    )
    expect(shellSrc).toContain('totalUnread={totalUnread}')
  })

  it('renders DashboardShell, Sidebar, and MobileBottomNav cleanly without crashing', () => {
    const html = renderToString(
      <DashboardShell>
        <div>Inbox Content</div>
      </DashboardShell>,
    )
    expect(html).toContain('Inbox Content')

    const navHtml = renderToString(
      <MobileBottomNav onOpenMore={vi.fn()} totalUnread={3} />,
    )
    expect(navHtml).toContain('3')

    const sidebarHtml = renderToString(
      <Sidebar open={false} onClose={vi.fn()} totalUnread={3} />,
    )
    expect(sidebarHtml).toBeTruthy()
  })

  it('useTotalUnread has no unfiltered DELETE subscription, guards null accountId, and caps overflow resyncs', () => {
    const hookSrc = readFileSync(
      resolve(process.cwd(), 'src/hooks/use-total-unread.ts'),
      'utf8',
    )
    expect(hookSrc).toContain('`total-unread-realtime:${accountId}`')
    expect(hookSrc).toContain('filter: `account_id=eq.${accountId}`')
    expect(hookSrc).toContain('event: "INSERT"')
    expect(hookSrc).toContain('event: "UPDATE"')
    expect(hookSrc).not.toContain('event: "DELETE"')
    expect(hookSrc).toContain('if (!enabled || !accountId)')
    expect(hookSrc).toContain('MAX_CONSECUTIVE_OVERFLOW_RESYNCS')
    expect(hookSrc).toContain('CONVERSATION_DELETED_EVENT')
    expect(hookSrc).toContain('FOCUS_RESYNC_COOLDOWN_MS')
    expect(hookSrc).toContain('ACTIVE_RESYNC_INTERVAL_MS')
    expect(hookSrc).toContain('tracker.dispose()')
    expect(hookSrc).toContain('supabase.removeChannel(channel)')
  })

  it('loadUnreadConversationIds handles single-page and server max-rows smaller than pageSize via keyset pagination', async () => {
    const singlePage = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ id: 'c1' }, { id: 'c2' }], error: null })
      .mockResolvedValueOnce({ data: [], error: null })
    const ids1 = await loadUnreadConversationIds(singlePage, 1000)
    expect(ids1).toEqual(['c1', 'c2'])
    expect(singlePage).toHaveBeenCalledTimes(2)
    expect(singlePage).toHaveBeenNthCalledWith(1, null, 1000)
    expect(singlePage).toHaveBeenNthCalledWith(2, 'c2', 1000)

    // Server max-rows = 2 even though pageSize = 1000
    const cappedServer = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ id: 'c1' }, { id: 'c2' }], error: null })
      .mockResolvedValueOnce({ data: [{ id: 'c2' }, { id: 'c3' }], error: null })
      .mockResolvedValueOnce({ data: [], error: null })
    const ids2 = await loadUnreadConversationIds(cappedServer, 1000)
    expect(ids2).toEqual(['c1', 'c2', 'c3'])
    expect(cappedServer).toHaveBeenCalledTimes(3)
    expect(cappedServer).toHaveBeenNthCalledWith(1, null, 1000)
    expect(cappedServer).toHaveBeenNthCalledWith(2, 'c2', 1000)
    expect(cappedServer).toHaveBeenNthCalledWith(3, 'c3', 1000)
  })

  it('useRealtime filters conversations INSERT/UPDATE by accountId, has no DELETE subscription, and guards null accountId', () => {
    const rtSrc = readFileSync(
      resolve(process.cwd(), 'src/hooks/use-realtime.ts'),
      'utf8',
    )
    expect(rtSrc).toContain('if (!enabled || !accountId) return')
    expect(rtSrc).toContain('`${channelName}:${accountId}`')
    expect(rtSrc).toContain('filter: `account_id=eq.${accountId}`')
    expect(rtSrc).toContain('event: "INSERT"')
    expect(rtSrc).toContain('event: "UPDATE"')
    expect(rtSrc).not.toContain('event: "DELETE"')
    expect(rtSrc).toContain('{ event: "*", schema: "public", table: "messages" }')
    expect(rtSrc).toContain('[channelName, enabled, accountId]')

    const dashSrc = readFileSync(
      resolve(process.cwd(), 'src/app/(dashboard)/dashboard/page.tsx'),
      'utf8',
    )
    expect(dashSrc).toContain("channelName: 'dashboard-overview'")
    expect(dashSrc).toContain('accountId,')

    const inboxSrc = readFileSync(
      resolve(process.cwd(), 'src/app/(dashboard)/inbox/page.tsx'),
      'utf8',
    )
    expect(inboxSrc).toContain('channelName: "inbox-realtime"')
    expect(inboxSrc).toContain('accountId,')
  })
})
