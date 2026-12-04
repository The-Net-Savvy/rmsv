import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight, Sparkles } from 'lucide-react'
import { Button, ErrorNote, Field, Input } from '../../components/ui'
import { useStaffAuth } from '../../lib/auth'
import { DEMO_STAFF, isSupabaseConfigured, showDemoLogin } from '../../lib/supabase'
import { AuthShell, Divider } from './AuthShell'

/** Staff sign-in. Its session is stored apart from the guest session, so both can be open at once. */
export function AdminLoginPage() {
  const navigate = useNavigate()
  const { login, loginDemo } = useStaffAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'form' | 'demo' | null>(null)

  async function run(kind: 'form' | 'demo', fn: () => Promise<unknown>) {
    setError(null); setBusy(kind)
    try {
      await fn()
      await navigate({ to: '/dashboard' })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <AuthShell
      variant="staff"
      title="Staff sign-in"
      subtitle="Manage rooms, bookings and guests across your hotels."
      footer={<p>Looking to book a stay? <Link to="/login" search={{}} className="font-semibold text-primary hover:underline">Guest sign-in</Link></p>}
    >
      {showDemoLogin && <>
        <Button variant="success" size="lg" className="w-full" onClick={() => run('demo', loginDemo)} loading={busy === 'demo'} disabled={!!busy}>
          <Sparkles className="size-5" /> Continue as demo manager
        </Button>
        <p className="mt-3 text-center text-xs text-subtle">
          Signs you in as <span className="font-medium text-muted">{DEMO_STAFF.email}</span>, no password needed.
        </p>
        <Divider>or use your staff email</Divider>
      </>}

      <form onSubmit={(e: FormEvent) => { e.preventDefault(); run('form', () => login(email, password)) }} className="space-y-4">
        <Field label="Work email">
          <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@hotel.com" autoComplete="username" />
        </Field>
        <Field label="Password">
          <Input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" autoComplete="current-password" />
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" className="w-full" loading={busy === 'form'} disabled={!!busy}>
          Sign in to the dashboard <ArrowRight className="size-4" />
        </Button>
        <p className="text-center text-xs text-subtle">
          {isSupabaseConfigured
            ? 'Staff accounts are created by a main admin. Forgot your password? Ask your main admin to reset it.'
            : 'Demo mode: any email and password open the dashboard as a manager.'}
        </p>
      </form>
    </AuthShell>
  )
}
