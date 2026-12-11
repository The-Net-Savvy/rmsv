import { useEffect, useState, type FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Check, Loader2, Lock, MailCheck, X } from 'lucide-react'
import { Button, ErrorNote, Field, Input, Select } from '../../components/ui'
import { checkSlug, ownerSignupOpen, signUpOwner, slugShapeProblem, SLUG_MESSAGE, toSlug, validateOwnerSignup, type OwnerSignupInput, type SlugCheck } from '../../lib/signup-api'
import { isSupabaseConfigured } from '../../lib/supabase'
import { CURRENCIES } from '../../lib/utils'
import { site } from '../../lib/tenant'
import { AuthShell, InfoNote } from './AuthShell'

const EMPTY: OwnerSignupInput = {
  fullName: '', email: '', password: '', organizationName: '', propertyName: '', slug: '', city: '', country: '', phone: '', currency: 'USD',
}

/**
 * Hotel owners sign up here (Stage 18.4): their account, organization and first property (pending until
 * Roomsville approves it) are created together. They confirm their email, then sign in at /admin/login.
 */
export function OwnerSignupPage() {
  const [form, setForm] = useState<OwnerSignupInput>(EMPTY)
  const [slugEdited, setSlugEdited] = useState(false)
  const [slugState, setSlugState] = useState<SlugCheck | 'checking' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // A single hotel group's own site may close sign-ups (Stage 18.6); the server refuses them too.
  const open = useQuery({ queryKey: ['owner-signup-open'], queryFn: ownerSignupOpen, staleTime: 60_000 })

  const set = <K extends keyof OwnerSignupInput>(k: K) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value, ...(k === 'propertyName' && !slugEdited ? { slug: toSlug(e.target.value) } : {}) }))

  // Check the address as it's typed (shape at once, availability after a short pause).
  useEffect(() => {
    const slug = form.slug
    if (!slug) { setSlugState(null); return }
    const shape = slugShapeProblem(slug)
    if (shape) { setSlugState({ slug, available: false, reason: shape, message: SLUG_MESSAGE[shape] }); return }
    setSlugState('checking')
    const ctl = new AbortController()
    const t = setTimeout(() => {
      checkSlug(slug, ctl.signal).then(setSlugState).catch((err: Error) => {
        if (err.name !== 'AbortError') setSlugState(null) // the server checks again on submit
      })
    }, 350)
    return () => { clearTimeout(t); ctl.abort() }
  }, [form.slug])

  async function submit(e: FormEvent) {
    e.preventDefault()
    const problem = validateOwnerSignup(form)
    if (problem) return setError(problem)
    if (slugState && slugState !== 'checking' && !slugState.available) return setError(`${slugState.message}.`)
    setError(null); setBusy(true)
    try {
      const res = await signUpOwner(form)
      setSent(res.email)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (sent) {
    return (
      <AuthShell variant="staff" title="Check your inbox" subtitle={`We sent a confirmation link to ${sent}.`}>
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="grid size-14 place-items-center rounded-2xl bg-success-soft text-success"><MailCheck className="size-7" /></span>
          <p className="text-sm text-muted">
            Open the link to confirm your email, then sign in to your dashboard. <strong className="text-text">{form.propertyName}</strong> stays
            pending until Roomsville approves it; you can set it up in the meantime.
          </p>
          {!isSupabaseConfigured && <p className="text-xs text-subtle">Demo mode: the email was logged to the browser console instead of sent.</p>}
          <Link to="/admin/login" search={{}} className="font-semibold text-primary hover:underline">Go to sign in</Link>
        </div>
      </AuthShell>
    )
  }

  if (open.data === false) {
    return (
      <AuthShell variant="staff" title="Sign-ups are closed" subtitle="This site doesn't take new hotels.">
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="grid size-14 place-items-center rounded-2xl bg-surface-2 text-muted"><Lock className="size-7" /></span>
          <p className="text-sm text-muted">If you work at a hotel here, ask its owner to add you to the team.</p>
          <Link to="/admin/login" search={{}} className="font-semibold text-primary hover:underline">Staff sign-in</Link>
        </div>
      </AuthShell>
    )
  }

  const slugOk = slugState && slugState !== 'checking' && slugState.available
  const slugBad = slugState && slugState !== 'checking' && !slugState.available

  return (
    <AuthShell
      variant="staff"
      wide
      title="List your property"
      subtitle="Create your owner account and your first property. Roomsville reviews new properties before guests can book them."
      footer={<p>Already on Roomsville? <Link to="/admin/login" search={{}} className="font-semibold text-primary hover:underline">Staff sign-in</Link></p>}
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <fieldset className="space-y-4 rounded-2xl border border-border p-4">
          <legend className="px-1 text-sm font-semibold text-text">You</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Your name">
              <Input required value={form.fullName} onChange={set('fullName')} placeholder="Ada Okafor" autoComplete="name" maxLength={120} />
            </Field>
            <Field label="Phone" hint="Optional">
              <Input type="tel" value={form.phone} onChange={set('phone')} placeholder="+234 803 000 0000" autoComplete="tel" maxLength={40} />
            </Field>
          </div>
          <Field label="Work email" hint="You'll confirm it before signing in">
            <Input required type="email" value={form.email} onChange={set('email')} placeholder="you@yourhotel.com" autoComplete="email" />
          </Field>
          <Field label="Password" hint="At least 8 characters">
            <Input required type="password" minLength={8} maxLength={72} value={form.password} onChange={set('password')} autoComplete="new-password" />
          </Field>
        </fieldset>

        <fieldset className="space-y-4 rounded-2xl border border-border p-4">
          <legend className="px-1 text-sm font-semibold text-text">Your property</legend>
          <Field label="Business name" hint="Optional: the company that owns the property. We use the property name if you leave it empty.">
            <Input value={form.organizationName} onChange={set('organizationName')} placeholder="Sunrise Hotels Ltd" autoComplete="organization" maxLength={120} />
          </Field>
          <Field label="Property name">
            <Input required value={form.propertyName} onChange={set('propertyName')} placeholder="Sunrise Lekki" maxLength={120} />
          </Field>
          <Field label="Web address" hint={site.root
            ? `Lowercase letters, numbers and hyphens. Guests will book at ${form.slug || 'your-hotel'}.${site.root}.`
            : "Lowercase letters, numbers and hyphens. This becomes your booking site's address."}>
            <Input
              required value={form.slug} maxLength={63} placeholder="sunrise-lekki" aria-invalid={slugBad || undefined} aria-describedby="slug-status"
              onChange={(e) => { setSlugEdited(true); setForm((f) => ({ ...f, slug: e.target.value.toLowerCase().replace(/\s+/g, '-') })) }}
            />
          </Field>
          <p id="slug-status" className="-mt-2 flex items-center gap-1.5 text-xs" aria-live="polite">
            {slugState === 'checking' && <><Loader2 className="size-3.5 animate-spin text-subtle" /><span className="text-muted">Checking…</span></>}
            {slugOk && <><Check className="size-3.5 text-success" /><span className="text-muted"><strong className="text-text">{form.slug}</strong> is free</span></>}
            {slugBad && <><X className="size-3.5 text-danger" /><span className="text-danger">{slugState.message}</span></>}
          </p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="City">
              <Input required value={form.city} onChange={set('city')} placeholder="Lagos" autoComplete="address-level2" maxLength={80} />
            </Field>
            <Field label="Country">
              <Input required value={form.country} onChange={set('country')} placeholder="Nigeria" autoComplete="country-name" maxLength={80} />
            </Field>
            <Field label="Currency">
              <Select value={form.currency} onChange={set('currency')}>
                {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
              </Select>
            </Field>
          </div>
        </fieldset>

        {error && <ErrorNote>{error}</ErrorNote>}
        <InfoNote>After you confirm your email you can add rooms, prices and photos. Guests can book once Roomsville approves the property.</InfoNote>
        <Button type="submit" className="w-full" loading={busy} disabled={busy}>
          Create my account <ArrowRight className="size-4" />
        </Button>
      </form>
    </AuthShell>
  )
}
