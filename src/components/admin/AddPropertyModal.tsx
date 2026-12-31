import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Check, Loader2, X } from 'lucide-react'
import { Button, ErrorNote, Field, Input, Modal, Select } from '../ui'
import { staffAuth, useStaffAuth } from '../../lib/auth'
import { content } from '../../lib/content-api'
import { platformApi } from '../../lib/platform-api'
import { COUNTRIES, guessCountry } from '../../lib/plans'
import { toSlug } from '../../lib/signup-api'
import { site } from '../../lib/tenant'
import { toast } from '../../lib/toast'
import { useSlugCheck } from '../../lib/use-slug-check'
import type { PropertyType } from '../../lib/types'
import { CURRENCIES } from '../../lib/utils'
import { PropertyTypePicker } from './PropertyTypePicker'

/** The organizations this person may add a property to: those they own; the super admin, any of them. */
export function useOwnedOrganizations() {
  const { user } = useStaffAuth()
  const isSuperAdmin = user?.role === 'main_admin'
  const owned = (user?.organizations ?? []).filter((o) => o.role === 'owner').map(({ id, name, shortlet }) => ({ id, name, shortlet: !!shortlet }))
  const all = useQuery({
    queryKey: ['platform', 'organizations-for-new-property'],
    queryFn: async () => (await platformApi.overview()).organizations.map(({ id, name, properties }) =>
      ({ id, name, shortlet: properties.length > 0 && properties.every((p) => p.propertyType === 'shortlet') })),
    enabled: isSuperAdmin,
    staleTime: 60_000,
  })
  return isSuperAdmin ? all.data ?? owned : owned
}

/**
 * Stage 18.9: add another property (a branch) to an organization. It gets its own booking address and setup
 * wizard, starts pending, and goes live once Roomsville approves it. Postgres checks everything again.
 */
export function AddPropertyModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const orgs = useOwnedOrganizations()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [orgId, setOrgId] = useState('')
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [slugEdited, setSlugEdited] = useState(false)
  const [city, setCity] = useState('')
  const [country, setCountry] = useState('')
  const [currency, setCurrency] = useState(() => COUNTRIES.find((c) => c.code === guessCountry())?.currency ?? 'NGN')
  const [picked, setPicked] = useState<PropertyType | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const check = useSlugCheck(slug)
  const organizationId = orgId || orgs[0]?.id || ''
  // What they run already is the likely answer.
  const propertyType = picked ?? (orgs.find((o) => o.id === organizationId)?.shortlet ? 'shortlet' : 'hotel')

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!organizationId) return setError('You need to own an organization to add a property.')
    if (!name.trim()) return setError('Enter the property name.')
    if (!slug) return setError('Choose a web address.')
    if (check.bad) return setError(`${check.message}.`)
    if (!city.trim() || !country.trim()) return setError("Enter the property's city and country.")
    setError(null); setBusy(true)
    try {
      const added = await content.addProperty({ organizationId, name, slug, city, country, currency, propertyType })
      await Promise.all([qc.invalidateQueries({ queryKey: ['hotels'] }), qc.invalidateQueries({ queryKey: ['platform'] })])
      // Roles come from GET /me: load them again so the new property is editable at once.
      await staffAuth.reload()
      toast.success(`${added.name} added. Set it up, then submit it for review.`)
      onClose()
      navigate({ to: '/dashboard/hotels/$hotelId/setup', params: { hotelId: added.id } })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Add a property">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-muted">
          A branch or another place you run. It gets its own booking address and setup steps, shares your dashboard and team, and
          guests can book it once Roomsville approves it.
        </p>
        {orgs.length > 1 && (
          <Field label="Organization">
            <Select value={organizationId} onChange={(e) => setOrgId(e.target.value)}>
              {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </Field>
        )}
        <PropertyTypePicker value={propertyType} onChange={setPicked} />
        <Field label="Property name">
          <Input required autoFocus maxLength={120} value={name} placeholder="Sunrise Ikeja"
            onChange={(e) => { setName(e.target.value); if (!slugEdited) setSlug(toSlug(e.target.value)) }} />
        </Field>
        <Field label="Web address" hint={site.root ? `Guests will book at ${slug || 'your-property'}.${site.root}.` : "Lowercase letters, numbers and hyphens: this property's booking address."}>
          <Input required maxLength={63} value={slug} placeholder="sunrise-ikeja" aria-invalid={check.bad || undefined} aria-describedby="new-slug-status"
            onChange={(e) => { setSlugEdited(true); setSlug(e.target.value.toLowerCase().replace(/\s+/g, '-')) }} />
        </Field>
        <p id="new-slug-status" className="-mt-2 flex min-h-4 items-center gap-1.5 text-xs" aria-live="polite">
          {check.state === 'checking' && <><Loader2 className="size-3.5 animate-spin text-subtle" /><span className="text-muted">Checking…</span></>}
          {check.ok && <><Check className="size-3.5 text-success" /><span className="text-muted"><strong className="text-text">{slug}</strong> is free</span></>}
          {check.bad && <><X className="size-3.5 text-danger" /><span className="text-danger">{check.message}</span></>}
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="City"><Input required maxLength={80} value={city} onChange={(e) => setCity(e.target.value)} placeholder="Lagos" /></Field>
          <Field label="Country"><Input required maxLength={80} value={country} onChange={(e) => setCountry(e.target.value)} placeholder="Nigeria" /></Field>
          <Field label="Currency">
            <Select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
            </Select>
          </Field>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={busy}>Add and set up</Button>
        </div>
      </form>
    </Modal>
  )
}
