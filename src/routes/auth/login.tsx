import { useState, type FormEvent } from 'react'
import { Link, getRouteApi, useNavigate } from '@tanstack/react-router'
import { ArrowRight, Sparkles } from 'lucide-react'
import { Button, ErrorNote, Field, Input } from '../../components/ui'
import { useAuth } from '../../lib/auth'
import { DEMO_GUEST, showDemoLogin } from '../../lib/supabase'
import { AuthShell, Divider, GoogleMark } from './AuthShell'

const route = getRouteApi('/login')

/** Guest sign-in (public site). Staff use /admin/login. */
export function LoginPage() {
  const { redirect } = route.useSearch()
  const navigate = useNavigate()
  const { login, loginDemo, loginWithGoogle } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'form' | 'demo' | 'google' | null>(null)

  async function run(kind: 'form' | 'demo' | 'google', fn: () => Promise<unknown>) {
    setError(null); setBusy(kind)
    try {
      const user = await fn()
      if (user) await navigate({ to: redirect ?? '/account' })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const submit = (e: FormEvent) => { e.preventDefault(); run('form', () => login(email, password)) }

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to see your bookings, saved hotels and details."
      footer={<>
        <p>New to Roomsville? <Link to="/register" search={{ redirect }} className="font-semibold text-primary hover:underline">Create an account</Link></p>
        <p>Hotel staff? <Link to="/admin/login" className="font-semibold text-primary hover:underline">Staff sign-in</Link></p>
      </>}
    >
      {showDemoLogin && <>
        <Button variant="success" size="lg" className="w-full" onClick={() => run('demo', loginDemo)} loading={busy === 'demo'} disabled={!!busy}>
          <Sparkles className="size-5" /> Continue as demo guest
        </Button>
        <p className="mt-3 text-center text-xs text-subtle">
          Signs you in as <span className="font-medium text-muted">{DEMO_GUEST.email}</span>, no password needed.
        </p>
        <Divider>or</Divider>
      </>}

      <Button variant="outline" className="w-full" onClick={() => run('google', loginWithGoogle)} loading={busy === 'google'} disabled={!!busy}>
        <GoogleMark className="size-4" /> Continue with Google
      </Button>

      <Divider>or use email</Divider>

      <form onSubmit={submit} className="space-y-4">
        <Field label="Email">
          <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
        </Field>
        <Field label="Password">
          <Input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" autoComplete="current-password" />
        </Field>
        <div className="-mt-1 text-right">
          <Link to="/forgot-password" className="text-sm font-medium text-primary hover:underline">Forgot password?</Link>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" className="w-full" loading={busy === 'form'} disabled={!!busy}>
          Sign in <ArrowRight className="size-4" />
        </Button>
      </form>
    </AuthShell>
  )
}
