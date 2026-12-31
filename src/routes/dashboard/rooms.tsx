import { useState, type FormEvent } from 'react'
import { useStaffPermissions } from '../../lib/permissions'
import { useSuspenseQuery } from '@tanstack/react-query'
import { BedDouble, Plus, Search } from 'lucide-react'
import { RoomCard } from '../../components/RoomCard'
import { BannerBar, BannerButton, BannerStats, PageBanner } from '../../components/PageBanner'
import { Button, ErrorNote, FACILITIES, Field, Input, Modal, Select } from '../../components/ui'
import { roomsQuery, useCreateRoom, useUpdateRoom } from '../../lib/queries'
import { api } from '../../lib/api'
import { IMG } from '../../lib/seed'
import { BED_PRESETS, CATEGORIES, DEFAULT_CHECK_IN, DEFAULT_CHECK_OUT, type Room, type RoomCategory } from '../../lib/types'
import { cn, moneyTotals } from '../../lib/utils'
import { toast } from '../../lib/toast'

export function RoomsPage() {
  const can = useStaffPermissions()
  const canAdd = can.canEditAnyHotel && !can.shortlet // Stage 18.3: not front desk; a shortlet adds units on its property page
  const w = can.words
  const { data: rooms } = useSuspenseQuery(roomsQuery())
  const [cat, setCat] = useState<RoomCategory | 'all'>('all')
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const available = rooms.filter((r) => r.status === 'available').length
  // Averages are per currency (rates in different currencies can't be mixed).
  const avgRate = (() => {
    const by = new Map<string, number[]>()
    for (const r of rooms) by.set(r.currency ?? 'USD', [...(by.get(r.currency ?? 'USD') ?? []), r.price])
    return moneyTotals([...by].map(([currency, p]) => ({ currency, amount: Math.round(p.reduce((s, x) => s + x, 0) / p.length) })))
  })()

  const filtered = rooms.filter(
    (r) =>
      (cat === 'all' || r.category === cat) &&
      (r.name + ' ' + r.location).toLowerCase().includes(q.trim().toLowerCase()),
  )

  return (
    <div>
      <PageBanner
        image={IMG.room4}
        chip={`${available} of ${rooms.length} ${w.rooms} open for booking`}
        eyebrow={can.shortlet ? 'Your units' : 'Room inventory'}
        title={`Every ${w.room},`}
        accent="ready to book."
        subtitle={can.shortlet ? 'Open a unit to book it for a guest, block nights or sync its calendar with other sites. Add units on your property page.'
          : `${rooms.length} rooms across ${new Set(rooms.map((r) => r.location)).size} locations, from courtyard standards to overwater villas.`}
        action={api.supports.editRooms && canAdd && <BannerButton onClick={() => setAdding(true)}><Plus className="size-4" /> Add room</BannerButton>}
        aside={<BannerStats items={[
          { label: w.Rooms, value: rooms.length },
          { label: 'Avg / night', value: avgRate },
          { label: 'Offline', value: rooms.length - available },
        ]} />}
        overlap
      />

      <BannerBar className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <label className="relative lg:w-72">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${w.rooms}`} className="border-transparent bg-surface-2 pl-10" />
        </label>
      {!can.shortlet && <div className="no-scrollbar flex gap-2 overflow-x-auto">
        {[{ value: 'all' as const, label: 'All' }, ...CATEGORIES].map((c) => {
          const count = c.value === 'all' ? rooms.length : rooms.filter((r) => r.category === c.value).length
          return (
            <button
              key={c.value}
              onClick={() => setCat(c.value)}
              className={cn(
                'inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition',
                cat === c.value ? 'bg-primary text-white shadow-[0_10px_20px_-10px_var(--color-primary)]' : 'bg-surface-2 text-muted hover:text-text',
              )}
            >
              <BedDouble className="size-4" /> {c.label}
              <span className={cn('rounded-md px-1.5 text-xs', cat === c.value ? 'bg-white/20' : 'bg-surface-3')}>{count}</span>
            </button>
          )
        })}
      </div>}
      </BannerBar>

      {filtered.length === 0 ? (
        <p className="mt-10 rounded-[28px] bg-surface p-10 text-center text-muted">No {w.rooms} match that filter.</p>
      ) : (
        <div className="mt-6 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((r) => <RoomCard key={r.id} room={r} />)}
        </div>
      )}

      <RoomFormModal open={adding} onClose={() => setAdding(false)} />
    </div>
  )
}

const IMAGE_CHOICES = [IMG.room1, IMG.room2, IMG.room3, IMG.room4, IMG.room5, IMG.santorini, IMG.santoriniDome, IMG.maldives]

export function RoomFormModal({ open, onClose, room }: { open: boolean; onClose: () => void; room?: Room }) {
  const create = useCreateRoom()
  const update = useUpdateRoom()
  const mutation = room ? update : create
  const initial = () => ({
    name: room?.name ?? '',
    location: room?.location ?? 'Valletta, Malta',
    category: room?.category ?? ('deluxe' as RoomCategory),
    price: room?.price ?? 650,
    capacity: room?.capacity ?? 2,
    description: room?.description ?? '',
    image: room?.image ?? IMAGE_CHOICES[0]!,
    facilities: room?.facilities ?? (['wifi', 'ac'] as string[]),
    beds: room ? room.beds ?? '' : BED_PRESETS[0]!,
    checkInTime: room?.checkInTime?.slice(0, 5) ?? DEFAULT_CHECK_IN,
    checkOutTime: room?.checkOutTime?.slice(0, 5) ?? DEFAULT_CHECK_OUT,
  })
  const [form, setForm] = useState(initial)
  const [wasOpen, setWasOpen] = useState(open)
  // Refill the form from the room each time the modal opens.
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) { setForm(initial()); mutation.reset() }
  }
  const timesInvalid = form.checkOutTime >= form.checkInTime
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }))
  const photos = room && !IMAGE_CHOICES.includes(room.image) ? [room.image, ...IMAGE_CHOICES] : IMAGE_CHOICES

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (timesInvalid) return
    const fields = {
      ...form,
      beds: form.beds.trim() || null,
      price: Number(form.price),
      capacity: Number(form.capacity),
    }
    try {
      if (room) {
        const rest = room.gallery.filter((i) => i !== form.image)
        await update.mutateAsync({ id: room.id, patch: { ...fields, gallery: [form.image, ...rest] } })
      } else {
        await create.mutateAsync({
          ...fields,
          rating: 4.5,
          gallery: [form.image, ...IMAGE_CHOICES.filter((i) => i !== form.image).slice(0, 3)],
          status: 'available',
        })
      }
    } catch {
      return // shown inline from mutation.error
    }
    toast.success(room ? `${fields.name} updated` : `${fields.name} added`)
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} title={room ? `Edit ${room.name}` : 'Add a room'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name"><Input required value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Seaside Deluxe" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Location"><Input required value={form.location} onChange={(e) => set('location', e.target.value)} /></Field>
          <Field label="Category">
            <Select value={form.category} onChange={(e) => set('category', e.target.value as RoomCategory)}>
              {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Price / night ($)"><Input type="number" min={0} required value={form.price} onChange={(e) => set('price', Number(e.target.value))} /></Field>
          <Field label="Guests"><Input type="number" min={1} max={12} required value={form.capacity} onChange={(e) => set('capacity', Number(e.target.value))} /></Field>
        </div>
        <Field label="Bed setup" hint="Pick a common layout or type your own.">
          <Input list="bed-presets" required value={form.beds} onChange={(e) => set('beds', e.target.value)} placeholder="1 king bed" />
          <datalist id="bed-presets">
            {BED_PRESETS.map((b) => <option key={b} value={b} />)}
          </datalist>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Check-in from">
            <Input type="time" required value={form.checkInTime} onChange={(e) => set('checkInTime', e.target.value)} />
          </Field>
          <Field label="Check-out by">
            <Input type="time" required value={form.checkOutTime} onChange={(e) => set('checkOutTime', e.target.value)} />
          </Field>
        </div>
        {timesInvalid && <ErrorNote>Check-out time should be earlier in the day than check-in time.</ErrorNote>}
        <Field label="Description">
          <textarea value={form.description} onChange={(e) => set('description', e.target.value)} rows={3}
            className="w-full rounded-2xl border border-border bg-surface px-4 py-3 text-sm text-text outline-none focus:border-primary focus:ring-4 focus:ring-focus" />
        </Field>
        <Field label="Cover photo">
          <div className="grid grid-cols-4 gap-2">
            {photos.map((src) => (
              <button type="button" key={src} onClick={() => set('image', src)}
                className={cn('overflow-hidden rounded-xl ring-offset-2 ring-offset-surface transition', form.image === src ? 'ring-2 ring-primary' : 'opacity-70 hover:opacity-100')}>
                <img src={src.replace('w=1200', 'w=200')} alt="" className="aspect-square w-full object-cover" />
              </button>
            ))}
          </div>
        </Field>
        <Field label="Facilities">
          <div className="flex flex-wrap gap-2">
            {Object.entries(FACILITIES).map(([id, f]) => {
              const on = form.facilities.includes(id)
              return (
                <button type="button" key={id}
                  onClick={() => set('facilities', on ? form.facilities.filter((x) => x !== id) : [...form.facilities, id])}
                  className={cn('rounded-xl px-3 py-1.5 text-xs font-medium transition', on ? 'bg-primary text-white' : 'bg-surface-3 text-muted')}>
                  {f.label}
                </button>
              )
            })}
          </div>
        </Field>
        {mutation.error && <ErrorNote>{mutation.error.message}</ErrorNote>}
        <div className="flex gap-3">
          {room && <Button type="button" variant="outline" className="flex-1" onClick={onClose}>Cancel</Button>}
          <Button type="submit" className="flex-1" loading={mutation.isPending} disabled={timesInvalid}>{room ? 'Save changes' : 'Save room'}</Button>
        </div>
      </form>
    </Modal>
  )
}
