import { useState, type FormEvent } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Mail, Phone, Plus, Search } from 'lucide-react'
import { Avatar, Button, Card, ErrorNote, Field, Input, Modal, Select, TierBadge } from '../../components/ui'
import { BannerBar, BannerButton, BannerStats, PageBanner } from '../../components/PageBanner'
import { bookingsQuery, guestsQuery, useCreateGuest } from '../../lib/queries'
import { api } from '../../lib/api'
import { IMG } from '../../lib/seed'
import type { Guest, GuestTier } from '../../lib/types'
import { fmtDate, moneyTotals } from '../../lib/utils'
import { toast } from '../../lib/toast'
import { ListPagination, usePagination } from '../../components/shared'

export function GuestsPage() {
  const { data: guests } = useSuspenseQuery(guestsQuery())
  const { data: bookings } = useSuspenseQuery(bookingsQuery())
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)

  const stats = (id: string) => {
    const mine = bookings.filter((b) => b.guestId === id && b.status !== 'cancelled')
    return {
      stays: mine.length,
      spent: moneyTotals(mine.map((b) => ({ amount: Number(b.total), currency: b.currency }))),
      last: mine.map((b) => b.checkIn).sort().at(-1),
    }
  }

  const inHouse = bookings.filter((b) => b.status === 'checked_in').length
  const lifetime = moneyTotals(bookings.filter((b) => b.status !== 'cancelled').map((b) => ({ amount: Number(b.total), currency: b.currency })))

  const filtered = guests.filter((g) => (g.fullName + ' ' + g.email).toLowerCase().includes(q.trim().toLowerCase()))
  const pager = usePagination(filtered, 6, q)

  return (
    <div>
      <PageBanner
        image={IMG.resort}
        chip={`${inHouse} guests in house right now`}
        eyebrow="Guest directory"
        title="Every guest,"
        accent="remembered."
        subtitle="Stays, lifetime spend and membership tier for everyone who has booked with you."
        action={api.supports.addGuests && <BannerButton onClick={() => setAdding(true)}><Plus className="size-4" /> Add guest</BannerButton>}
        aside={<BannerStats items={[
          { label: 'Guests', value: guests.length },
          { label: 'Superstars', value: guests.filter((g) => g.tier === 'superstar').length },
          { label: 'Lifetime', value: lifetime },
        ]} />}
        overlap
      />

      <BannerBar>
        <label className="relative block">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search guests by name or email" className="h-12 border-transparent bg-surface-2 pl-10" />
        </label>
      </BannerBar>

      <div className="mt-6 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {pager.pageItems.map((g) => {
          const s = stats(g.id)
          return (
            <Card key={g.id} className="p-5">
              <div className="flex items-start gap-3">
                <Avatar name={g.fullName} className="size-14" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-text">{g.fullName}</p>
                  <p className="truncate text-xs text-subtle">{g.email}</p>
                  <div className="mt-2"><TierBadge tier={g.tier} /></div>
                </div>
              </div>
              <div className="mt-5 grid grid-cols-3 gap-2 rounded-2xl bg-surface-2 p-3 text-center">
                <div><p className="font-bold text-strong">{s.stays}</p><p className="text-[11px] text-subtle">Stays</p></div>
                <div><p className="font-bold text-primary">{s.spent}</p><p className="text-[11px] text-subtle">Spent</p></div>
                <div><p className="font-bold text-strong">{s.last ? fmtDate(s.last) : '—'}</p><p className="text-[11px] text-subtle">Latest</p></div>
              </div>
              <div className="mt-4 flex gap-2 text-xs">
                <a href={`mailto:${g.email}`} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-border py-2 text-muted hover:bg-surface-2"><Mail className="size-3.5" /> Email</a>
                {g.phone && <a href={`tel:${g.phone.replace(/\s/g, '')}`} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-border py-2 text-muted hover:bg-surface-2"><Phone className="size-3.5" /> Call</a>}
              </div>
            </Card>
          )
        })}
      </div>
      <ListPagination page={pager.page} pageSize={pager.pageSize} total={pager.total} onPageChange={pager.setPage} noun="guests" className="mt-6" />
      {filtered.length === 0 && <p className="mt-10 rounded-[28px] bg-surface p-10 text-center text-muted">No guests match “{q}”.</p>}

      <AddGuestModal open={adding} onClose={() => setAdding(false)} />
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
