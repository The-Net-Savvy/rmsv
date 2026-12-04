import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight, ChevronLeft, Database, Sparkles } from 'lucide-react'
import { RoomInfoCard } from '../components/RoomCard'
import { Button, ErrorNote, Field, Img, Input, Logo, ThemeToggle } from '../components/ui'
import { auth } from '../lib/auth'
import { IMG, seedRooms } from '../lib/seed'
import { DEMO_EMAIL } from '../lib/supabase'
import { cn } from '../lib/utils'

export function LoginPage() {
  const navigate = useNavigate()
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [busy, setBusy] = useState<'form' | 'demo' | null>(null)

  const done = () => navigate({ to: '/dashboard' })

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null); setInfo(null); setBusy('form')
    try {
      if (mode === 'signin') {
        await auth.signIn(email.trim(), password)
        await done()
      } else {
        const { needsConfirmation } = await auth.signUp(email.trim(), password, name.trim())
        if (needsConfirmation) setInfo('Check your inbox to confirm your email, then sign in.')
        else await done()
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function demo() {
    setError(null); setInfo(null); setBusy('demo')
    try {
      await auth.signInDemo()
      await done()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="flex flex-col px-4 py-6 sm:px-10">
        <div className="flex items-center justify-between">
          <Link to="/"><Logo /></Link>
          <div className="flex items-center gap-2">
            <Link to="/" className="flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-slate-800">
              <ChevronLeft className="size-4" /> Home
            </Link>
            <ThemeToggle />
          </div>
        </div>

        <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-12">
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            {mode === 'signin' ? 'Welcome back' : 'Create your account'}
          </h1>
          <p className="mt-2 text-slate-500">Manage rooms, bookings and guests from one calm workspace.</p>

          <div className="mt-8 rounded-[28px] bg-surface p-6 shadow-card">
            <Button variant="success" size="lg" className="w-full" onClick={demo} loading={busy === 'demo'} disabled={!!busy}>
              <Sparkles className="size-5" /> Continue with demo account
            </Button>
            <p className="mt-3 text-center text-xs text-slate-400">
              Signs you in as <span className="font-medium text-slate-500">{DEMO_EMAIL}</span> — no password needed.
            </p>

            <div className="my-6 flex items-center gap-3 text-xs text-slate-400">
              <span className="h-px flex-1 bg-slate-200" /> or use email <span className="h-px flex-1 bg-slate-200" />
            </div>

            <div className="mb-5 grid grid-cols-2 rounded-2xl bg-slate-100 p-1 text-sm font-medium">
              {(['signin', 'signup'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => { setMode(m); setError(null); setInfo(null) }}
                  className={cn('h-9 rounded-xl transition', mode === m ? 'bg-surface text-slate-900 shadow-sm' : 'text-slate-500')}
                >
                  {m === 'signin' ? 'Sign in' : 'Sign up'}
                </button>
              ))}
            </div>

            <form onSubmit={submit} className="space-y-4">
              {mode === 'signup' && (
                <Field label="Full name">
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Alex Morgan" autoComplete="name" />
                </Field>
              )}
              <Field label="Email">
                <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@hotel.com" autoComplete="email" />
              </Field>
              <Field label="Password">
                <Input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 6 characters" autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} />
              </Field>
              {error && <ErrorNote>{error}</ErrorNote>}
              {info && <p className="rounded-2xl bg-brand-50 px-4 py-3 text-sm text-brand-600">{info}</p>}
              <Button type="submit" className="w-full" loading={busy === 'form'} disabled={!!busy}>
                {mode === 'signin' ? 'Sign in' : 'Create account'} <ArrowRight className="size-4" />
              </Button>
            </form>
          </div>

          <p className="mt-6 flex items-start gap-2 text-xs leading-relaxed text-slate-400">
            <Database className="mt-0.5 size-3.5 shrink-0" />
            {auth.mode === 'supabase'
              ? 'Connected to Supabase — accounts and data are stored in your project.'
              : 'Running in local demo mode — any email and password work, and data is kept in this browser. Add Supabase keys to .env to go live.'}
          </p>
        </div>
      </div>

      <div className="relative hidden p-4 lg:block">
        <div className="relative h-full overflow-hidden rounded-[36px]">
          <Img src={IMG.santoriniDome} alt="Blue-domed hotel overlooking the sea" className="absolute inset-0 size-full" />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/40 via-transparent" />
          <div className="absolute inset-x-8 bottom-8">
            <p className="mb-5 max-w-md text-3xl font-semibold leading-tight text-white">“The front desk finally feels as calm as the view.”</p>
            <RoomInfoCard room={seedRooms[1]!} className="max-w-md" />
          </div>
        </div>
      </div>
    </div>
  )
}
