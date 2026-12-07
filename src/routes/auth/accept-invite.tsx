import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import type { Session } from '@supabase/supabase-js'
import { ArrowRight } from 'lucide-react'
import { LoadingSpinner } from '../../components/shared'
import { Button, ErrorNote, Field, Input } from '../../components/ui'
import { staffAuth } from '../../lib/auth'
import { supabaseStaff } from '../../lib/supabase'
import { toast } from '../../lib/toast'
import { AuthShell } from './AuthShell'

/**
 * Where a staff invite email lands. The staff client (and only it) reads the invite session from the
 * URL here; the person chooses a password, and the dashboard opens with their role from GET /me.
 */
export function AcceptInvitePage() {
  const navigate = useNavigate()
  const [session, setSession] = useState<Session | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [checking, setChecking] = useState(true)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!supabaseStaff) { setChecking(false); return }
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const providerError = hash.get('error_description')
    if (providerError) {
      setError(/expired|invalid/i.test(providerError) ? 'This invite has expired or was already used. Ask your main admin to send it again.' : providerError.replace(/\+/g, ' '))
      setChecking(false)
      return
    }
    let cancelled = false
    void supabaseStaff.auth.getSession().then(({ data, error: e }) => {
      if (cancelled) return
      if (e || !data.session) setError(e?.message ?? 'This invite has expired or was already used. Ask your main admin to send it again.')
      else setSession(data.session)
      setChecking(false)
      // Don't leave tokens in the address bar or history.
      if (window.location.hash) history.replaceState(null, '', window.location.pathname)
    })
    return () => { cancelled = true }
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!supabaseStaff || !session) return
    if (password.length < 6) return setError('Password must be at least 6 characters.')
    if (password !== confirm) return setError("The two passwords don't match.")
    setError(null); setBusy(true)
    try {
      const { data, error: e2 } = await supabaseStaff.auth.updateUser({ password })
      if (e2) throw e2
      const { data: fresh } = await supabaseStaff.auth.getSession()
      await staffAuth._internal.hydrate(fresh.session ?? session)
      toast.success('Welcome to the team', { description: `Signed in as ${data.user?.email ?? session.user.email}.` })
      await navigate({ to: '/dashboard' })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!supabaseStaff) {
    return (
      <AuthShell title="Staff invites" subtitle="In demo mode invites are logged in the browser, not emailed.">
        <p className="text-center text-sm text-muted">Use <Link to="/admin/login" className="font-semibold text-primary hover:underline">Continue as demo manager</Link> on the staff sign-in.</p>
      </AuthShell>
    )
  }
  if (checking) {
    return <AuthShell title="Opening your invite…" subtitle="One moment."><div className="grid place-items-center py-6"><LoadingSpinner /></div></AuthShell>
  }
  if (!session) {
    return (
      <AuthShell title="That invite didn't work" subtitle="The link could not be used.">
        <div className="space-y-4 text-center">
          <ErrorNote>{error}</ErrorNote>
          <p className="text-sm text-muted">Already set a password? <Link to="/admin/login" className="font-semibold text-primary hover:underline">Staff sign-in</Link></p>
        </div>
      </AuthShell>
    )
  }
  return (
    <AuthShell title="Join the Roomsville team" subtitle={`Choose a password for ${session.user.email}.`}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Password" hint="At least 6 characters">
          <Input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus />
        </Field>
        <Field label="Repeat password">
          <Input type="password" required minLength={6} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" className="w-full" loading={busy}>Save and open the dashboard <ArrowRight className="size-4" /></Button>
      </form>
    </AuthShell>
  )
}
