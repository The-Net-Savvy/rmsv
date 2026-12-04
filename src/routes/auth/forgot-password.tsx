import { useState, type FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { Button, ErrorNote, Field, Input } from '../../components/ui'
import { useAuth } from '../../lib/auth'
import { AuthShell, InfoNote } from './AuthShell'

export function ForgotPasswordPage() {
  const { forgotPassword } = useAuth()
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<{ demoLink: string | null } | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null); setBusy(true)
    try {
      setSent(await forgotPassword(email))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell
      title="Reset your password"
      subtitle="Enter the email you registered with and we'll send you a link to choose a new password."
      footer={<p>Remembered it? <Link to="/login" search={{}} className="font-semibold text-primary hover:underline">Back to sign in</Link></p>}
    >
      {sent ? (
        <div className="space-y-4">
          {/* Same message whether or not the account exists, so this form can't be used to probe for accounts. */}
          <InfoNote>If an account exists for <strong>{email.trim()}</strong>, a reset link is on its way. It expires after an hour.</InfoNote>
          {sent.demoLink && (
            <p className="text-sm text-muted">
              Demo mode doesn't send email (the message is in the browser console).{' '}
              <a href={sent.demoLink} className="font-semibold text-primary hover:underline">Open the reset link</a>
            </p>
          )}
          <Button variant="outline" className="w-full" onClick={() => setSent(null)}>Use a different email</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field label="Email">
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
          </Field>
          {error && <ErrorNote>{error}</ErrorNote>}
          <Button type="submit" className="w-full" loading={busy}>Send reset link <ArrowRight className="size-4" /></Button>
        </form>
      )}
    </AuthShell>
  )
}
