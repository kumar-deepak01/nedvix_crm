import { redirect } from 'next/navigation'
import { resolveServerIdentity } from '@/lib/platform/identity'

export default async function RootPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const code = typeof params.code === 'string' ? params.code : undefined
  const tokenHash =
    typeof params.token_hash === 'string' ? params.token_hash : undefined
  const type = typeof params.type === 'string' ? params.type : undefined
  const error = typeof params.error === 'string' ? params.error : undefined
  const errorCode =
    typeof params.error_code === 'string' ? params.error_code : undefined

  // If Supabase fell back to Site URL (/) for an auth callback, preserve
  // the credential/error params and forward to /auth/callback instead of
  // dropping them on /dashboard -> /login.
  if (code || tokenHash || error || errorCode) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (typeof v === 'string') qs.set(k, v)
    }
    if (type === 'recovery' && !qs.has('next')) {
      qs.set('next', '/reset-password')
    }
    redirect(`/auth/callback?${qs.toString()}`)
  }

  const identity = await resolveServerIdentity()
  redirect(identity.defaultHomePath)
}
