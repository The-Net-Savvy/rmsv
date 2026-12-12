import { useState, type FormEvent } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Mail, Pencil, Phone, Plus, Search } from 'lucide-react'
import { PlacesAddressInput, placesEnabled } from '../../components/PlacesAddressInput'
import { useUpdateGuest } from '../../lib/admin-queries'
import { Avatar, Button, Card, ErrorNote, Field, Input, Modal, Select, TierBadge } from '../../components/ui'
import { BannerBar, BannerButton, BannerStats, PageBanner } from '../../components/PageBanner'
import { GUESTS_START, guestSearchQuery, useCreateGuest } from '../../lib/queries'
import { useDebounced } from '../../lib/useDebounced'
import { api } from '../../lib/api'
import { IMG } from '../../lib/seed'
import type { Guest, GuestTier } from '../../lib/types'
import { cn, fmtDate, moneyTotals } from '../../lib/utils'
import { toast } from '../../lib/toast'
import { ListPagination } from '../../components/shared'

export function GuestsPage() {
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = useState(1)
  const { data, error, isFetching, isPlaceholderData, refetch } = useQuery({
    ...guestSearchQuery({ q, page, pageSize: GUESTS_START.pageSize }), placeholderData: keepPreviousData,
  })
  const summary = data?.summary
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<Guest | null>(null)

  return (
    <div>
      <PageBanner
        image={IMG.resort}
        chip={`${summary?.inHouse ?? 0} guests in house right now`}
        eyebrow="Guest directory"
        title="Every guest,"
        accent="remembered."
        subtitle="Stays, lifetime spend and membership tier for everyone who has booked with you."
        action={api.supports.addGuests && <BannerButton onClick={() => setAdding(true)}><Plus className="size-4" /> Add guest</BannerButton>}
        aside={<BannerStats items={[
          { label: 'Guests', value: summary?.guests ?? 0 },
          { label: 'Superstars', value: summary?.superstars ?? 0 },
          { label: 'Lifetime', value: moneyTotals(summary?.lifetime ?? []) },
        ]} />}
        overlap
      />

      <BannerBar>
        <label className="relative block">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <Input aria-label="Search guests" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} placeholder="Search guests by name or email" className="h-12 border-transparent bg-surface-2 pl-10" />
        </label>
      </BannerBar>

      {error && (
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <ErrorNote>Couldn't load the guests: {error.message}</ErrorNote>
          <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>
        </div>
      )}
      {!data && !error && <p className="mt-10 text-center text-muted">Loading guests…</p>}
      <div className={cn('mt-6 grid gap-5 transition-opacity sm:grid-cols-2 xl:grid-cols-3', isPlaceholderData && 'opacity-60')} aria-busy={isFetching}>
        {data?.items.map((g) => (
          <Card key={g.id} className="p-5">
            <div className="flex items-start gap-3">
              <Avatar name={g.fullName} className="size-14" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-text">{g.fullName}</p>
                <p className="truncate text-xs text-subtle">{g.email}</p>
                {(g.city || g.country) && <p className="truncate text-xs text-subtle">{[g.city, g.country].filter(Boolean).join(', ')}</p>}
                <div className="mt-2 flex items-center gap-2"><TierBadge tier={g.tier} />{g.registered === false && <span className="text-[11px] text-subtle">No account</span>}</div>
              </div>
            </div>
            <div className="mt-5 grid grid-cols-3 gap-2 rounded-2xl bg-surface-2 p-3 text-center">
              <div><p className="font-bold text-strong">{g.stays}</p><p className="text-[11px] text-subtle">Stays</p></div>
              <div><p className="font-bold text-primary">{moneyTotals(g.spent)}</p><p className="text-[11px] text-subtle">Spent</p></div>
              <div><p className="font-bold text-strong">{g.lastStay ? fmtDate(g.lastStay) : '—'}</p><p className="text-[11px] text-subtle">Latest</p></div>
            </div>
            <div className="mt-4 flex gap-2 text-xs">
              <a href={`mailto:${g.email}`} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-border py-2 text-muted hover:bg-surface-2"><Mail className="size-3.5" /> Email</a>
              {g.phone && <a href={`tel:${g.phone.replace(/\s/g, '')}`} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-border py-2 text-muted hover:bg-surface-2"><Phone className="size-3.5" /> Call</a>}
              {g.registered !== false && (
                <button type="button" onClick={() => setEditing(g)} aria-label={`Edit ${g.fullName}`}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-border py-2 text-muted hover:bg-surface-2"><Pencil className="size-3.5" /> Edit</button>
              )}
            </div>
          </Card>
        ))}
      </div>
      <ListPagination page={data?.page ?? 1} pageSize={GUESTS_START.pageSize} total={data?.total ?? 0} onPageChange={setPage} noun="guests" className="mt-6" />
      {data?.total === 0 && <p className="mt-10 rounded-[28px] bg-surface p-10 text-center text-muted">{q ? `No guests match “${q}”.` : 'No guests yet.'}</p>}

      <AddGuestModal open={adding} onClose={() => setAdding(false)} />
      {editing && <EditGuestModal guest={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

export function AddGuestModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated?: (g: Guest) => void }) {
  const create = useCreateGuest()
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', tier: 'member' as GuestTier })

  async function submit(e: FormEvent) {
    e.preventDefault()
    let g: Guest
    try {
      g = await create.mutateAsync({ ...form, phone: form.phone.trim() || null })
    } catch {
      return // shown inline from create.error
    }
    toast.success(`${g.fullName} added to guests`)
    onCreated?.(g)
    setForm({ fullName: '', email: '', phone: '', tier: 'member' })
    create.reset()
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} title="Add a guest">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Full name"><Input required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></Field>
        <Field label="Email"><Input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="Optional" /></Field>
          <Field label="Tier">
            <Select value={form.tier} onChange={(e) => setForm({ ...form, tier: e.target.value as GuestTier })}>
              <option value="member">Member</option>
              <option value="superstar">Superstar member</option>
            </Select>
          </Field>
        </div>
        {create.error && <ErrorNote>{create.error.message}</ErrorNote>}
        <Button type="submit" className="w-full" loading={create.isPending}>Save guest</Button>
      </form>
    </Modal>
  )
}

/** Staff correct a guest's name, phone and address (never the email: it is their login). */
function EditGuestModal({ guest, onClose }: { guest: Guest; onClose: () => void }) {
  const update = useUpdateGuest()
  const [f, setF] = useState({
    fullName: guest.fullName, phone: guest.phone ?? '', addressLine: guest.addressLine ?? '', city: guest.city ?? '',
    state: guest.state ?? '', postalCode: guest.postalCode ?? '', country: guest.country ?? '',
  })
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }))
  function save(e: FormEvent) {
    e.preventDefault()
    const clean = (v: string) => v.trim() || null
    update.mutate({ id: guest.id, patch: {
      fullName: f.fullName.trim(), phone: clean(f.phone), addressLine: clean(f.addressLine), city: clean(f.city),
      state: clean(f.state), postalCode: clean(f.postalCode), country: clean(f.country),
    } }, { onSuccess: () => { toast.success(`Saved ${f.fullName}`); onClose() } })
  }
  return (
    <Modal open onClose={onClose} title={`Edit ${guest.fullName}`}>
      <form onSubmit={save} className="space-y-4">
        <p className="text-sm text-muted">{guest.email} <span className="text-subtle">· the email is their sign-in and can only be changed by the guest.</span></p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name"><Input value={f.fullName} onChange={(e) => set('fullName', e.target.value)} required maxLength={120} /></Field>
          <Field label="Phone"><Input type="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} maxLength={40} /></Field>
          <div className="sm:col-span-2">
            <Field label="Street address" hint={placesEnabled ? 'Pick a suggestion to fill in the city, state, postal code and country.' : undefined}>
              <PlacesAddressInput value={f.addressLine} onChange={(v) => set('addressLine', v)}
                onPick={(p) => setF((s) => ({ ...s, addressLine: p.address ?? p.formattedAddress, city: p.city ?? s.city, state: p.state ?? s.state,
                  postalCode: p.postalCode ?? s.postalCode, country: p.country ?? s.country }))} />
            </Field>
          </div>
          <Field label="City"><Input value={f.city} onChange={(e) => set('city', e.target.value)} maxLength={100} /></Field>
          <Field label="State / region"><Input value={f.state} onChange={(e) => set('state', e.target.value)} maxLength={100} /></Field>
          <Field label="Postal code"><Input value={f.postalCode} onChange={(e) => set('postalCode', e.target.value)} maxLength={20} /></Field>
          <Field label="Country"><Input value={f.country} onChange={(e) => set('country', e.target.value)} maxLength={100} /></Field>
        </div>
        {update.error && <ErrorNote>{update.error.message}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={update.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  )
}
