import { useState, type FormEvent } from 'react'
import { Mail, MapPin, Pencil, Phone } from 'lucide-react'
import { PlacesAddressInput, placesEnabled } from '../../components/PlacesAddressInput'
import { Avatar, Button, Card, ErrorNote, Field, Input, TierBadge } from '../../components/ui'
import { useAuth } from '../../lib/auth'
import { toast } from '../../lib/toast'
import type { Profile, ProfilePatch } from '../../lib/types'
import { AccountHeading } from './layout'

type TextField = Exclude<keyof ProfilePatch, 'addressLine'>
const FIELDS: { key: TextField; label: string; autoComplete: string; type?: string }[] = [
  { key: 'fullName', label: 'Full name', autoComplete: 'name' },
  { key: 'phone', label: 'Phone', autoComplete: 'tel', type: 'tel' },
  { key: 'city', label: 'City', autoComplete: 'address-level2' },
  { key: 'state', label: 'State / province', autoComplete: 'address-level1' },
  { key: 'postalCode', label: 'Postal code', autoComplete: 'postal-code' },
  { key: 'country', label: 'Country', autoComplete: 'country-name' },
]
const ALL_KEYS: (keyof ProfilePatch)[] = ['fullName', 'phone', 'addressLine', 'city', 'state', 'postalCode', 'country']

const formatAddress = (p: Profile) =>
  [p.addressLine, [p.city, p.state].filter(Boolean).join(', '), p.postalCode, p.country].filter(Boolean).join(' · ')

/** Account → Profile: name, phone and address (no avatar upload: the avatar is the guest's initials). */
export function ProfilePage() {
  const { user } = useAuth()
  const [editing, setEditing] = useState(false)
  if (!user) return null
  const profile = user.profile

  return (
    <>
      <AccountHeading page="account-profile" title="Profile" subtitle="Used to fill in bookings, receipts and confirmations." />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Card className="flex flex-col items-center p-6 text-center">
          <Avatar name={user.name} className="size-20 rounded-3xl text-2xl" />
          <p className="mt-4 text-lg font-semibold text-strong">{user.name}</p>
          <p className="text-sm text-muted">{user.email}</p>
          {profile?.tier && <div className="mt-3"><TierBadge tier={profile.tier} /></div>}
          {user.isDemo && <p className="mt-4 rounded-full bg-accent-soft px-3 py-1 text-xs font-semibold text-accent">Demo account</p>}
        </Card>

        <Card className="p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-strong">Your details</h2>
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
    </>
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
  const [form, setForm] = useState<Record<keyof ProfilePatch, string>>(() =>
    Object.fromEntries(ALL_KEYS.map((k) => [k, (profile[k] as string | null) ?? ''])) as Record<keyof ProfilePatch, string>)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const setField = (k: keyof ProfilePatch, v: string) => setForm((s) => ({ ...s, [k]: v }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    // Send only what changed.
    const patch = Object.fromEntries(ALL_KEYS
      .filter((k) => form[k].trim() !== ((profile[k] as string | null) ?? ''))
      .map((k) => [k, form[k].trim() || null])) as ProfilePatch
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

  const input = (f: (typeof FIELDS)[number]) => (
    <Field key={f.key} label={f.label}>
      <Input type={f.type ?? 'text'} value={form[f.key]} autoComplete={f.autoComplete} onChange={(e) => setField(f.key, e.target.value)} />
    </Field>
  )

  return (
    <form onSubmit={submit} className="mt-5 space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {input(FIELDS[0]!)}
        {input(FIELDS[1]!)}
        <div className="sm:col-span-2">
          <Field label="Street address" hint={placesEnabled ? 'Pick a suggestion to fill in the city, state, postal code and country.' : undefined}>
            <PlacesAddressInput value={form.addressLine} onChange={(v) => setField('addressLine', v)}
              onPick={(p) => setForm((s) => ({
                ...s,
                addressLine: p.address ?? p.formattedAddress,
                city: p.city ?? s.city, state: p.state ?? s.state, postalCode: p.postalCode ?? s.postalCode, country: p.country ?? s.country,
              }))} />
          </Field>
        </div>
        {FIELDS.slice(2).map(input)}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone} disabled={busy}>Cancel</Button>
        <Button type="submit" loading={busy}>Save changes</Button>
      </div>
    </form>
  )
}
