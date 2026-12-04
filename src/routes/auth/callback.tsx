import { useEffect, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { LoadingSpinner } from '../../components/shared'
import { ErrorNote } from '../../components/ui'
import { customerAuth } from '../../lib/auth'
import { supabase } from '../../lib/supabase'
import { AuthShell } from './AuthShell'

/** Only same-site paths, so a crafted link can't bounce the user to another website. */
export const safeNext = (v: unknown) => (typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') ? v : undefined)

/**
 * Landing page for email confirmation, password-reset and OAuth redirects. supabase-js reads the
 * tokens (or the PKCE code) from the URL by itself; this page waits for that, reports any error the
 * provider sent back, and moves on to `next` (or the account page).
 */
export function AuthCallbackPage() {
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const next = safeNext(query.get('next'))
    const providerError = hash.get('error_description') ?? query.get('error_description')
    if (providerError) {
      const expired = /expired|invalid/i.test(providerError)
      setError(expired ? 'This link has expired or was already used. Request a new one.' : providerError.replace(/\+/g, ' '))
      return
    }
    if (!supabase) { navigate({ to: '/login', search: {} }); return }

    let cancelled = false
    const isRecovery = hash.get('type') === 'recovery' || next === '/reset-password'
    ;(async () => {
      const { data, error: sessionError } = await supabase.auth.getSession()
      if (cancelled) return
      if (sessionError || !data.session) {
        setError(sessionError?.message ?? 'This link has expired or was already used. Request a new one.')
        return
      }
      if (isRecovery) { await navigate({ to: '/reset-password', search: {} }); return }
      try {
        await customerAuth._internal.hydrate(data.session)
        await navigate({ to: next ?? '/account' })
      } catch (err) {
        if (!cancelled) setError((err as Error).message)
      }
    })()
    return () => { cancelled = true }
  }, [navigate])

  return (
    <AuthShell title={error ? "That didn't work" : 'Signing you in…'} subtitle={error ? 'The link could not be used.' : 'One moment while we finish signing you in.'}>
      {error ? (
        <div className="space-y-4 text-center">
          <ErrorNote>{error}</ErrorNote>
          <p className="text-sm text-muted">
            <Link to="/login" search={{}} className="font-semibold text-primary hover:underline">Sign in</Link>
            {' · '}
            <Link to="/forgot-password" className="font-semibold text-primary hover:underline">Reset password</Link>
          </p>
        </div>
      ) : (
        <div className="grid place-items-center py-6"><LoadingSpinner /></div>
      )}
    </AuthShell>
  )
}
