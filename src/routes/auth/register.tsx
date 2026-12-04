import { useState, type FormEvent } from 'react'
import { Link, getRouteApi, useNavigate } from '@tanstack/react-router'
import { ArrowRight, MailCheck } from 'lucide-react'
import { Button, ErrorNote, Field, Input } from '../../components/ui'
import { useAuth, validateRegistration } from '../../lib/auth'
import type { RegisterInput } from '../../lib/types'
import { AuthShell, InfoNote } from './AuthShell'

const route = getRouteApi('/register')

const EMPTY: RegisterInput = {
  fullName: '', email: '', password: '', phone: '', addressLine: '', city: '', state: '', postalCode: '', country: '',
}

/** Guest registration. Phone and address are required and saved to the profile (users row). */
export function RegisterPage() {
  const { redirect } = route.useSearch()
  const navigate = useNavigate()
  const { register } = useAuth()
  const [form, setForm] = useState<RegisterInput>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [confirmSent, setConfirmSent] = useState(false)
  const [busy, setBusy] = useState(false)

  const set = <K extends keyof RegisterInput>(k: K) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    const problem = validateRegistration(form)
    if (problem) return setError(problem)
    setError(null); setBusy(true)
    try {
      const { needsConfirmation } = await register(form)
      if (needsConfirmation) setConfirmSent(true)
      else await navigate({ to: redirect ?? '/account' })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (confirmSent) {
    return (
      <AuthShell title="Check your inbox" subtitle={`We sent a confirmation link to ${form.email}.`}>
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="grid size-14 place-items-center rounded-2xl bg-success-soft text-success"><MailCheck className="size-7" /></span>
          <p className="text-sm text-muted">Open the link to activate your account. It brings you straight back here, signed in.</p>
          <Link to="/login" search={{ redirect }} className="font-semibold text-primary hover:underline">Back to sign in</Link>
        </div>
      </AuthShell>
    )
  }

  return (
    <AuthShell
      wide
      title="Create your account"
      subtitle="Book faster, keep track of your stays and save hotels you love."
      footer={<p>Already have an account? <Link to="/login" search={{ redirect }} className="font-semibold text-primary hover:underline">Sign in</Link></p>}
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name">
            <Input required value={form.fullName} onChange={set('fullName')} placeholder="Ada Okafor" autoComplete="name" />
          </Field>
          <Field label="Phone" hint="At least 7 digits">
            <Input required type="tel" value={form.phone} onChange={set('phone')} placeholder="+234 803 000 0000" autoComplete="tel" />
          </Field>
        </div>
        <Field label="Email">
          <Input required type="email" value={form.email} onChange={set('email')} placeholder="you@example.com" autoComplete="email" />
        </Field>
        <Field label="Password" hint="At least 6 characters">
          <Input required type="password" minLength={6} value={form.password} onChange={set('password')} autoComplete="new-password" />
        </Field>

        <fieldset className="space-y-4 rounded-2xl border border-border p-4">
          <legend className="px-1 text-sm font-semibold text-text">Address</legend>
          <Field label="Street address">
            <Input required value={form.addressLine} onChange={set('addressLine')} placeholder="18 Adeola Odeku Street" autoComplete="street-address" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="City">
              <Input required value={form.city} onChange={set('city')} placeholder="Lagos" autoComplete="address-level2" />
            </Field>
            <Field label="State / region">
              <Input value={form.state ?? ''} onChange={set('state')} placeholder="Optional" autoComplete="address-level1" />
            </Field>
            <Field label="Postal code">
              <Input value={form.postalCode ?? ''} onChange={set('postalCode')} placeholder="Optional" autoComplete="postal-code" />
            </Field>
            <Field label="Country">
              <Input required value={form.country} onChange={set('country')} placeholder="Nigeria" autoComplete="country-name" />
            </Field>
          </div>
        </fieldset>

        {error && <ErrorNote>{error}</ErrorNote>}
        <InfoNote>We use your phone and address for booking confirmations and receipts only.</InfoNote>
        <Button type="submit" className="w-full" loading={busy}>
          Create account <ArrowRight className="size-4" />
        </Button>
      </form>
    </AuthShell>
  )
}
