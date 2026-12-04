import { useState, type FormEvent } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Mail, Phone, Plus, Search } from 'lucide-react'
import { Avatar, Button, Card, ErrorNote, Field, Input, Modal, Select, TierBadge } from '../../components/ui'
import { BannerBar, BannerButton, BannerStats, PageBanner } from '../../components/PageBanner'
import { bookingsQuery, guestsQuery, useCreateGuest } from '../../lib/queries'
import { IMG } from '../../lib/seed'
import type { Guest, GuestTier } from '../../lib/types'
import { fmtDate, money } from '../../lib/utils'

export function GuestsPage() {
  const { data: guests } = useSuspenseQuery(guestsQuery())
  const { data: bookings } = useSuspenseQuery(bookingsQuery())
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)

  const stats = (id: string) => {
    const mine = bookings.filter((b) => b.guest_id === id && b.status !== 'cancelled')
    return {
      stays: mine.length,
      spent: mine.reduce((s, b) => s + Number(b.total), 0),
      last: mine.map((b) => b.check_in).sort().at(-1),
    }
  }

  const inHouse = bookings.filter((b) => b.status === 'checked_in').length
  const lifetime = bookings.filter((b) => b.status !== 'cancelled').reduce((s, b) => s + Number(b.total), 0)

  const filtered = guests.filter((g) => (g.full_name + ' ' + g.email).toLowerCase().includes(q.trim().toLowerCase()))

  return (
    <div>
      <PageBanner
        image={IMG.resort}
        chip={`${inHouse} guests in house right now`}
        eyebrow="Guest directory"
        title="Every guest,"
        accent="remembered."
        subtitle="Stays, lifetime spend and membership tier for everyone who has booked with you."
        action={<BannerButton onClick={() => setAdding(true)}><Plus className="size-4" /> Add guest</BannerButton>}
        aside={<BannerStats items={[
          { label: 'Guests', value: guests.length },
          { label: 'Superstars', value: guests.filter((g) => g.tier === 'superstar').length },
          { label: 'Lifetime', value: money(lifetime) },
        ]} />}
        overlap
      />

      <BannerBar>
        <label className="relative block">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search guests by name or email" className="h-12 border-transparent bg-slate-50 pl-10" />
        </label>
      </BannerBar>

      <div className="mt-6 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {filtered.map((g) => {
          const s = stats(g.id)
          return (
            <Card key={g.id} className="p-5">
              <div className="flex items-start gap-3">
                <Avatar name={g.full_name} className="size-14" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-slate-800">{g.full_name}</p>
                  <p className="truncate text-xs text-slate-400">{g.email}</p>
                  <div className="mt-2"><TierBadge tier={g.tier} /></div>
                </div>
              </div>
              <div className="mt-5 grid grid-cols-3 gap-2 rounded-2xl bg-slate-50 p-3 text-center">
                <div><p className="font-bold text-slate-900">{s.stays}</p><p className="text-[11px] text-slate-400">Stays</p></div>
                <div><p className="font-bold text-brand-500">{money(s.spent)}</p><p className="text-[11px] text-slate-400">Spent</p></div>
                <div><p className="font-bold text-slate-900">{s.last ? fmtDate(s.last) : '—'}</p><p className="text-[11px] text-slate-400">Latest</p></div>
              </div>
              <div className="mt-4 flex gap-2 text-xs">
                <a href={`mailto:${g.email}`} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 py-2 text-slate-600 hover:bg-slate-50"><Mail className="size-3.5" /> Email</a>
                {g.phone && <a href={`tel:${g.phone.replace(/\s/g, '')}`} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 py-2 text-slate-600 hover:bg-slate-50"><Phone className="size-3.5" /> Call</a>}
              </div>
            </Card>
          )
        })}
      </div>
      {filtered.length === 0 && <p className="mt-10 rounded-[28px] bg-surface p-10 text-center text-slate-500">No guests match “{q}”.</p>}

      <AddGuestModal open={adding} onClose={() => setAdding(false)} />
    </div>
  )
}

export function AddGuestModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated?: (g: Guest) => void }) {
  const create = useCreateGuest()
  const [form, setForm] = useState({ full_name: '', email: '', phone: '', tier: 'member' as GuestTier })

  async function submit(e: FormEvent) {
    e.preventDefault()
    const g = await create.mutateAsync({ ...form, phone: form.phone.trim() || null })
    onCreated?.(g)
    setForm({ full_name: '', email: '', phone: '', tier: 'member' })
    create.reset()
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} title="Add a guest">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Full name"><Input required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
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
