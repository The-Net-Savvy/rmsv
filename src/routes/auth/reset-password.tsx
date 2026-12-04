import { useState, type FormEvent } from 'react'
import { Link, getRouteApi, useNavigate } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { Button, ErrorNote, Field, Input } from '../../components/ui'
import { useAuth } from '../../lib/auth'
import { toast } from '../../lib/toast'
import { AuthShell } from './AuthShell'

const route = getRouteApi('/reset-password')

/** Reached from the reset email (via /auth/callback, which sets up the recovery session). */
export function ResetPasswordPage() {
  const { email } = route.useSearch()
  const navigate = useNavigate()
  const { resetPassword, user } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (password !== confirm) return setError("The two passwords don't match.")
    setError(null); setBusy(true)
    try {
      await resetPassword(password, email)
      toast.success('Password updated', { description: user ? 'You are signed in.' : 'Sign in with your new password.' })
      await navigate(user ? { to: '/account' } : { to: '/login', search: {} })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell
      title="Choose a new password"
      subtitle={user ? `For ${user.email}.` : email ? `For ${email}.` : 'Pick something you have not used here before.'}
      footer={<p><Link to="/forgot-password" className="font-semibold text-primary hover:underline">Request a new link</Link></p>}
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="New password" hint="At least 6 characters">
          <Input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Field>
        <Field label="Repeat new password">
          <Input type="password" required minLength={6} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" className="w-full" loading={busy}>Save password <ArrowRight className="size-4" /></Button>
      </form>
    </AuthShell>
  )
}
