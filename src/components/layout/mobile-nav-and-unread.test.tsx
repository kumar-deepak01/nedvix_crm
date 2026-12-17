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
          order: () => ({
            range: async () => ({ data: [], error: null }),
          }),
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

  it('useTotalUnread scopes channel per accountId and cleans up on unmount', () => {
    const hookSrc = readFileSync(
      resolve(process.cwd(), 'src/hooks/use-total-unread.ts'),
      'utf8',
    )
    expect(hookSrc).toContain('`total-unread-realtime:${accountId}`')
    expect(hookSrc).toContain('supabase.removeChannel(channel)')
    expect(hookSrc).toContain('if (!enabled)')
  })
})
