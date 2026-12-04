import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { LayoutDashboard, LogOut, Mail, MapPin, Pencil, Phone } from 'lucide-react'
import { PageBanner } from '../../components/PageBanner'
import { Avatar, Button, Card, ErrorNote, Field, Input, Logo, ThemeToggle, TierBadge } from '../../components/ui'
import { useAuth } from '../../lib/auth'
import { IMG } from '../../lib/seed'
import { toast } from '../../lib/toast'
import type { Profile, ProfilePatch } from '../../lib/types'

const FIELDS: { key: keyof ProfilePatch; label: string; autoComplete: string; type?: string; wide?: boolean }[] = [
  { key: 'fullName', label: 'Full name', autoComplete: 'name' },
  { key: 'phone', label: 'Phone', autoComplete: 'tel', type: 'tel' },
  { key: 'addressLine', label: 'Street address', autoComplete: 'street-address', wide: true },
  { key: 'city', label: 'City', autoComplete: 'address-level2' },
  { key: 'state', label: 'State / region', autoComplete: 'address-level1' },
  { key: 'postalCode', label: 'Postal code', autoComplete: 'postal-code' },
  { key: 'country', label: 'Country', autoComplete: 'country-name' },
]

const formatAddress = (p: Profile) =>
  [p.addressLine, [p.city, p.state].filter(Boolean).join(', '), p.postalCode, p.country].filter(Boolean).join(' · ')

/** The guest's own area. Bookings, wishlist and payments arrive in Stage 11. */
export function AccountPage() {
  const { user, logout, isAdmin } = useAuth()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  if (!user) return null
  const profile = user.profile

  async function signOut() {
    // Leave the guarded page first, or the guard sends us to /login when the session clears.
    await navigate({ to: '/' })
    await logout()
    toast.info('Signed out')
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-border/60 bg-bg/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
          <Link to="/"><Logo /></Link>
          <div className="flex items-center gap-2">
            {isAdmin && (
              <Link to="/dashboard" className="hidden items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-medium text-muted hover:bg-surface sm:flex">
                <LayoutDashboard className="size-4" /> Dashboard
              </Link>
            )}
            <ThemeToggle />
            <Button variant="outline" size="sm" onClick={signOut}><LogOut className="size-4" /> Sign out</Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
        <PageBanner image={IMG.santoriniDome} chip="Guest account" eyebrow="My account" title={`Hi, ${user.name.split(' ')[0]}`} accent="Welcome to Roomsville" subtitle="Your details are used for bookings, receipts and confirmations." />

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <Card className="flex flex-col items-center p-6 text-center">
            <Avatar name={user.name} className="size-20 rounded-3xl text-2xl" />
            <p className="mt-4 text-lg font-semibold text-strong">{user.name}</p>
            <p className="text-sm text-muted">{user.email}</p>
            {profile?.tier && <div className="mt-3"><TierBadge tier={profile.tier} /></div>}
            {user.isDemo && <p className="mt-4 rounded-full bg-accent-soft px-3 py-1 text-xs font-semibold text-accent">Demo account</p>}
          </Card>

          <Card className="p-6">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-strong">Profile</h2>
              {profile && !editing && (
                <Button variant="outline" size="sm" onClick={() => setEditing(true)}><Pencil className="size-4" /> Edit</Button>
              )}
            </div>
            {!profile ? (
              <p className="mt-4 text-sm text-muted">This account has no guest profile.</p>
            ) : editing ? (
              <ProfileForm profile={profile} onDone={() => setEditing(false)} />
            ) : (
              <dl className="mt-5 space-y-4 text-sm">
                <Row icon={Mail} label="Email" value={user.email} />
                <Row icon={Phone} label="Phone" value={profile.phone} />
                <Row icon={MapPin} label="Address" value={formatAddress(profile)} />
              </dl>
            )}
          </Card>
        </div>

        <Card className="p-6">
          <h2 className="text-lg font-semibold text-strong">Bookings, wishlist and payments</h2>
          <p className="mt-2 text-sm text-muted">Your stays, saved hotels and receipts will appear here once booking opens.</p>
        </Card>
      </main>
    </div>
  )
}

function Row({ icon: Icon, label, value }: { icon: typeof Mail; label: string; value: string | null }) {
  return (
    <div className="flex items-start gap-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-2 text-muted"><Icon className="size-4" /></span>
      <div className="min-w-0">
        <dt className="text-xs text-subtle">{label}</dt>
        <dd className="break-words font-medium text-text">{value || <span className="font-normal text-subtle">Not set</span>}</dd>
      </div>
    </div>
  )
}

function ProfileForm({ profile, onDone }: { profile: Profile; onDone: () => void }) {
  const { updateUser } = useAuth()
  const [form, setForm] = useState<Record<string, string>>(() =>
    Object.fromEntries(FIELDS.map((f) => [f.key, (profile[f.key] as string | null) ?? ''])))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    // Send only what changed.
    const patch = Object.fromEntries(FIELDS
      .filter((f) => form[f.key]!.trim() !== ((profile[f.key] as string | null) ?? ''))
      .map((f) => [f.key, form[f.key]!.trim() || null])) as ProfilePatch
    if (!Object.keys(patch).length) return onDone()
    setError(null); setBusy(true)
    try {
      await updateUser(patch)
      toast.success('Profile saved')
      onDone()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="mt-5 space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <div key={f.key} className={f.wide ? 'sm:col-span-2' : undefined}>
            <Field label={f.label}>
              <Input type={f.type ?? 'text'} value={form[f.key]} autoComplete={f.autoComplete}
                onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))} />
            </Field>
          </div>
        ))}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone} disabled={busy}>Cancel</Button>
        <Button type="submit" loading={busy}>Save changes</Button>
      </div>
    </form>
  )
}
