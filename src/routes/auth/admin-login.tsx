import { useState, type FormEvent } from 'react'

/**
 * The email confirmation link (owner signup, Stage 18.4) lands here with the result in the URL hash: tokens
 * on success, error_description when the link is used or expired. Read it once and clear it from the address
 * bar; the owner signs in with their password (staff sessions are never taken from a link here).
 */
function readConfirmation(): { error: string | null } {
  const hash = new URLSearchParams(location.hash.slice(1))
  const error = hash.get('error_description')
  if (location.hash) history.replaceState(history.state, '', location.pathname + location.search)
  return { error: error ? error.replace(/\+/g, ' ') : null }
}
import { Link, getRouteApi, useNavigate } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { ArrowRight, KeyRound, MailCheck, ShieldCheck, Sparkles } from 'lucide-react'
import { Button, ErrorNote, Field, Input, Logo, ThemeToggle } from '../../components/ui'
import { hrefOn, site } from '../../lib/tenant'
import { useStaffAuth } from '../../lib/auth'
import { DEMO_STAFF, isSupabaseConfigured, showDemoLogin, supabaseStaff } from '../../lib/supabase'
import { toast } from '../../lib/toast'
import { AuthShell, Divider } from './AuthShell'

const route = getRouteApi('/admin/login')

/** Staff sign-in. Its session is stored apart from the guest session, so both can be open at once. */
export function AdminLoginPage() {
  const navigate = useNavigate()
  const { verified, moved } = route.useSearch()
  const [confirmation] = useState(() => (verified ? readConfirmation() : { error: null }))
  const { login, loginDemo, loginDemoHost } = useStaffAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'form' | 'demo' | 'host' | null>(null)

  const [resending, setResending] = useState(false)
  async function resend() {
    if (!supabaseStaff) return
    setResending(true)
    const { error: err } = await supabaseStaff.auth.resend({
      type: 'signup', email: email.trim(), options: { emailRedirectTo: `${location.origin}/admin/login?verified=1` },
    })
    setResending(false)
    if (err) setError(/rate limit|too many|seconds/i.test(err.message) ? 'A link was sent a moment ago. Wait a minute, then try again.' : `The link could not be sent: ${err.message}`)
    else toast.success(`A new confirmation link is on its way to ${email.trim()}.`)
  }

  async function run(kind: 'form' | 'demo' | 'host', fn: () => Promise<unknown>) {
    setError(null); setBusy(kind)
    try {
      await fn()
      await navigate({ to: '/dashboard' })
    } catch (err) {
      // Hotel staff on admin.<root>: they belong on app.<root>, so take them there to sign in.
      if ((err as { hotelStaffOnPlatform?: boolean }).hotelStaffOnPlatform) {
        location.replace(hrefOn('app', '/admin/login?moved=1'))
        return
      }
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  // admin.<root> is the Roomsville team's own door: its own plain page, no hotel photo and no links for owners or guests.
  const platform = site.kind === 'admin'
  const Shell = platform ? PlatformShell : StaffShell
  return (
    <Shell>
      {verified && confirmation.error && (
        <ErrorNote>The confirmation link didn't work ({confirmation.error}). Links work once and expire: sign in below and we'll offer to send a new one.</ErrorNote>
      )}
      {moved && (
        <p role="status" className="mb-4 flex items-start gap-2 rounded-xl bg-primary-soft p-3 text-sm text-strong">
          <ArrowRight className="mt-0.5 size-4 shrink-0 text-primary" /> Property teams sign in here. Sign in again to open your dashboard.
        </p>
      )}
      {verified && !confirmation.error && (
        <p role="status" className="mb-4 flex items-start gap-2 rounded-xl bg-success-soft p-3 text-sm text-strong">
          <MailCheck className="mt-0.5 size-4 shrink-0 text-success" /> Your email is confirmed. Sign in to set up your property.
        </p>
      )}
      {showDemoLogin && <>
        <Button variant="success" size="lg" className="w-full" onClick={() => run('demo', loginDemo)} loading={busy === 'demo'} disabled={!!busy}>
          <Sparkles className="size-5" /> Continue as demo manager
        </Button>
        <p className="mt-3 text-center text-xs text-subtle">
          Signs you in as <span className="font-medium text-muted">{DEMO_STAFF.email}</span>, no password needed.
        </p>
        {!isSupabaseConfigured && (
          <Button variant="outline" size="lg" className="mt-3 w-full" onClick={() => run('host', loginDemoHost)} loading={busy === 'host'} disabled={!!busy}>
            <KeyRound className="size-5" /> Continue as a demo shortlet host
          </Button>
        )}
        <Divider>or use your staff email</Divider>
      </>}

      <form onSubmit={(e: FormEvent) => { e.preventDefault(); run('form', () => login(email, password)) }} className="space-y-4">
        <Field label={platform ? 'Email' : 'Work email'}>
          <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={platform ? 'you@example.com' : 'you@yourproperty.com'} autoComplete="username" />
        </Field>
        <Field label="Password">
          <Input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" autoComplete="current-password" />
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        {error && /confirm your email/i.test(error) && supabaseStaff && (
          <Button type="button" variant="outline" className="w-full" loading={resending} disabled={resending || !email} onClick={resend}>
            <MailCheck className="size-4" /> Send the confirmation link again
          </Button>
        )}
        <Button type="submit" className="w-full" loading={busy === 'form'} disabled={!!busy}>
          {platform ? 'Sign in to Platform' : 'Sign in to the dashboard'} <ArrowRight className="size-4" />
        </Button>
        <p className="text-center text-xs text-subtle">
          {!isSupabaseConfigured ? 'Demo mode: any email and password open the dashboard as a manager.'
            : platform ? 'Locked out? Another super admin, or the Supabase dashboard (Authentication → Users), can reset your password.'
            : 'Team members are added by the property’s owner. Forgot your password? Ask your owner or main admin to reset it.'}
        </p>
      </form>
    </Shell>
  )
}

/** app.<root> (and a single site): hotel staff and owners. Guests sign in on the hotel's own site, except on a single site. */
function StaffShell({ children }: { children: ReactNode }) {
  return (
    <AuthShell
      variant="staff"
      title="Staff sign-in"
      subtitle="Manage bookings, guests and prices across your properties."
      footer={<div className="space-y-1">
        <p>Own a hotel or shortlet? <Link to="/signup" className="font-semibold text-primary hover:underline">List your property</Link></p>
        {site.guestArea && <p>Looking to book a stay? <Link to="/login" search={{}} className="font-semibold text-primary hover:underline">Guest sign-in</Link></p>}
      </div>}
    >
      {children}
    </AuthShell>
  )
}

/** admin.<root>: the super admin's sign-in, one centred card. */
function PlatformShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-bg px-4 py-6 sm:px-10">
      <div className="flex items-center justify-between">
        <a href={hrefOn('marketing')}><Logo /></a>
        <ThemeToggle />
      </div>
      <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-12">
        <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-primary-soft text-primary">
          <ShieldCheck className="size-7" />
        </div>
        <h1 className="mt-5 text-center text-2xl font-bold tracking-tight text-strong">Roomsville platform</h1>
        <p className="mt-2 text-center text-sm text-muted">Super admins only. Property teams sign in on their own dashboard.</p>
        <div className="mt-8 rounded-[28px] border border-border bg-surface p-6 shadow-card">{children}</div>
        <p className="mt-5 text-center text-sm text-muted">
          Work at a property? <a href={hrefOn('app', '/admin/login')} className="font-semibold text-primary hover:underline">Go to the property dashboard</a>
        </p>
      </main>
    </div>
  )
}
