import { useMemo, useState, type FormEvent } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import {
  ArrowRight, BedDouble, BedSingle, Bookmark, CircleCheck, ChevronLeft, Ellipsis, LogIn, LogOut, MapPin, Pencil, Star, UserPlus, Users, Wrench, X,
} from 'lucide-react'
import { Calendar } from '../../components/Calendar'
import { BannerBar, BannerButton, BannerStats, PageBanner } from '../../components/PageBanner'
import { CATEGORIES, DEFAULT_CHECK_IN, DEFAULT_CHECK_OUT } from '../../lib/types'
import { Avatar, Button, Card, ErrorNote, FacilityIcon, Field, Img, Input, Modal, Select, StatusBadge, TierBadge } from '../../components/ui'
import { api } from '../../lib/api'
import { bookingsQuery, guestsQuery, roomQuery, useCreateBooking, useUpdateRoom } from '../../lib/queries'
import { cn, fmtDate, fmtRange, fmtTime, money, nightsBetween, parseISO, toISO, todayISO, addDays } from '../../lib/utils'
import { AddGuestModal } from './guests'
import { RoomFormModal } from './rooms'
import { toast } from '../../lib/toast'
import { Breadcrumb } from '../../components/shared'

const routeApi = getRouteApi('/dashboard/rooms/$roomId')
const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.value, c.label])) as Record<string, string>

/** Fallback bed layout for rooms saved before beds were stored. */
function bedSetup(capacity: number) {
  if (capacity <= 2) return '1 king bed'
  if (capacity === 3) return '1 king + 1 single'
  const kings = Math.floor(capacity / 2)
  return `${kings} king beds${capacity % 2 ? ' + 1 single' : ''}`
}

export function RoomDetailPage() {
  const { roomId } = routeApi.useParams()
  const { data: room } = useSuspenseQuery(roomQuery(roomId))
  const { data: bookings } = useSuspenseQuery(bookingsQuery())
  const { data: guests } = useSuspenseQuery(guestsQuery())
  const create = useCreateBooking()
  const updateRoom = useUpdateRoom()

  const [active, setActive] = useState(0)
  const [month, setMonth] = useState(() => new Date())
  const [start, setStart] = useState<string>()
  const [end, setEnd] = useState<string>()
  const [guestId, setGuestId] = useState(() => guests.find((g) => g.tier === 'superstar')?.id ?? guests[0]?.id ?? '')
  const [addingGuest, setAddingGuest] = useState(false)
  const [editing, setEditing] = useState(false)
  const [pausing, setPausing] = useState(false)
  const [success, setSuccess] = useState<string | null>(null)

  const roomBookings = bookings.filter((b) => b.roomId === room.id)
  const blocking = roomBookings.filter((b) => b.status !== 'cancelled' && b.status !== 'checked_out')

  const blocked = useMemo(() => {
    const s = new Set<string>()
    for (const b of blocking) {
      for (let d = parseISO(b.checkIn); toISO(d) < b.checkOut; d = addDays(d, 1)) s.add(toISO(d))
    }
    return s
  }, [blocking])

  // While choosing a check-out date, the first booked night after check-in is the latest possible check-out.
  const limit = start && !end ? [...blocked].filter((d) => d > start).sort()[0] : undefined
  const isDisabled = (iso: string) => {
    if (start && !end && iso > start) return limit ? iso > limit : false
    return blocked.has(iso)
  }

  function select(iso: string) {
    setSuccess(null)
    create.reset()
    if (!start || end) { setStart(iso); setEnd(undefined) }
    else if (iso <= start) setStart(iso)
    else setEnd(iso)
  }
  function clear() { setStart(undefined); setEnd(undefined); create.reset() }

  const guest = guests.find((g) => g.id === guestId)
  const nights = start && end ? nightsBetween(start, end) : 0
  const maintenance = room.status === 'maintenance'

  async function book() {
    if (!start || !end || !guestId) return
    try {
      await create.mutateAsync({ roomId: room.id, guestId: guestId, checkIn: start, checkOut: end })
    } catch {
      return // shown inline from create.error
    }
    toast.success('Booking created', { description: `${guest?.fullName} · ${fmtRange(start, end)}` })
    setSuccess(`Booked ${room.name} for ${guest?.fullName}, ${fmtRange(start, end)}.`)
    clear()
  }

  const gallery = room.gallery.length ? room.gallery : [room.image]
  const upcoming = roomBookings.filter((b) => b.checkOut >= todayISO() && b.status !== 'cancelled').sort((a, b) => a.checkIn.localeCompare(b.checkIn))

  return (
    <div className="space-y-6">
    <Breadcrumb items={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Rooms', to: '/dashboard/rooms' }, { label: room.name }]} className="-mt-1 px-1" />
    <PageBanner
      image={gallery[active] ?? room.image}
      chip={maintenance ? `Under maintenance · ${room.reopensOn ? `reopens ${fmtDate(room.reopensOn)}` : 'bookings paused'}` : `${upcoming.length} upcoming stays · ${CATEGORY_LABEL[room.category]}`}
      eyebrow={room.location}
      title={room.name}
      accent={`${money(room.price, room.currency ?? 'USD')} / night`}
      subtitle={room.description || undefined}
      action={
        <div className="flex shrink-0 items-center gap-2">
          <Link to="/dashboard/rooms" aria-label="Back to rooms" title="Back to rooms"
            className="grid size-11 place-items-center rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-md transition hover:bg-white/20">
            <ChevronLeft className="size-5" />
          </Link>
          {api.supports.editRooms && (
            <button type="button" onClick={() => setEditing(true)} aria-label="Edit room" title="Edit room"
              className="grid size-11 place-items-center rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-md transition hover:bg-white/20">
              <Pencil className="size-4" />
            </button>
          )}
          <BannerButton
            disabled={updateRoom.isPending}
            onClick={() => maintenance
              ? updateRoom.mutate({ id: room.id, patch: { status: 'available' } }, {
                onSuccess: () => toast.success(`${room.name} is open for booking again`),
                onError: (err) => toast.fromError(err, 'Could not change the room status'),
              })
              : setPausing(true)}
          >
            <Wrench className="size-4" />
            <span className="hidden sm:inline">{maintenance ? 'Mark available' : 'Maintenance'}</span>
          </BannerButton>
        </div>
      }
      aside={<BannerStats items={[
        { label: 'Rating', value: room.rating.toFixed(1).replace('.', ',') },
        { label: 'Sleeps', value: room.capacity },
        { label: 'Upcoming', value: upcoming.length },
      ]} />}
      overlap
    />

    <BannerBar className="flex items-center gap-3 overflow-x-auto no-scrollbar">
      <span className="hidden shrink-0 pl-3 pr-1 text-xs font-semibold uppercase tracking-wider text-subtle sm:block">Preview</span>
      {gallery.slice(0, 6).map((src, i) => (
        <button key={src + i} onClick={() => setActive(i)} aria-label={`Show photo ${i + 1}`}
          className={cn('shrink-0 overflow-hidden rounded-2xl ring-offset-2 transition', active === i ? 'ring-2 ring-primary' : 'opacity-70 hover:opacity-100')}>
          <Img src={src.replace('w=1200', 'w=300')} alt={`Preview ${i + 1}`} className="h-14 w-20 sm:h-16 sm:w-24" />
        </button>
      ))}
      <span className="ml-auto hidden shrink-0 items-center gap-1.5 pr-3 text-sm text-muted md:flex">
        <Star className="size-4 fill-warning text-warning" /> {room.rating.toFixed(1).replace('.', ',')} · {room.location}
      </span>
    </BannerBar>

    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      {/* Details column */}
      <div className="space-y-6">
        <Card className="p-6">
          {maintenance && (
            <p className="mb-4 flex items-center gap-2 rounded-2xl bg-warning-soft px-4 py-3 text-sm text-warning">
              <Wrench className="size-4" /> This room is under maintenance and hidden from occupancy
              {room.reopensOn ? ` until ${fmtDate(room.reopensOn, { weekday: 'short', month: 'short', day: 'numeric' })}.` : '.'}
            </p>
          )}
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold text-strong">Room facts</h2>
            <div className="flex items-center gap-2">
              <span className={cn('rounded-lg px-2.5 py-1 text-xs font-semibold', maintenance ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success')}>
                {maintenance ? 'Maintenance' : 'Available'}
              </span>
              {api.supports.editRooms && <Button variant="outline" size="sm" onClick={() => setEditing(true)}><Pencil className="size-3.5" /> Edit</Button>}
            </div>
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[
              { icon: BedDouble, label: 'Category', value: CATEGORY_LABEL[room.category]?.replace(/s$/, '') ?? room.category },
              { icon: Users, label: 'Sleeps', value: `Up to ${room.capacity}` },
              { icon: BedSingle, label: 'Beds', value: room.beds || bedSetup(room.capacity) },
              { icon: LogIn, label: 'Check-in', value: `From ${fmtTime(room.checkInTime ?? DEFAULT_CHECK_IN)}` },
              { icon: LogOut, label: 'Check-out', value: `By ${fmtTime(room.checkOutTime ?? DEFAULT_CHECK_OUT)}` },
              { icon: MapPin, label: 'Location', value: room.location },
            ].map(({ icon: Icon, label, value }) => (
              <div key={label} className="flex items-start gap-3 rounded-2xl bg-surface-2 p-3.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface text-primary shadow-sm"><Icon className="size-4" /></span>
                <div className="min-w-0">
                  <dt className="text-[11px] font-medium uppercase tracking-wider text-subtle">{label}</dt>
                  <dd className="text-sm font-semibold leading-snug text-text">{value}</dd>
                </div>
              </div>
            ))}
          </dl>

          <div className="mt-6 flex items-center justify-between">
            <h3 className="font-semibold text-strong">Facilities</h3>
            <span className="text-xs text-subtle">{room.facilities.length} included</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-4">
            {room.facilities.map((f) => <FacilityIcon key={f} id={f} />)}
          </div>
        </Card>
      </div>

      {/* Booking column */}
      <div className="space-y-6">
        <Card className="p-5 sm:p-6">
          <div className="flex items-center justify-between">
            <span className="grid size-11 place-items-center rounded-2xl border border-border text-muted"><Bookmark className="size-4 fill-current" /></span>
            <h2 className="text-lg font-medium text-text">Schedule</h2>
            <span className="grid size-11 place-items-center rounded-2xl border border-border text-muted"><Ellipsis className="size-4" /></span>
          </div>
          <div className="mt-5 flex items-center justify-between gap-3 rounded-2xl bg-surface-2/80 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate font-medium text-text">{room.name}</p>
              <p className="truncate text-xs text-subtle">{room.location}</p>
            </div>
            <p className="shrink-0 text-lg font-bold text-primary">{money(room.price, room.currency ?? 'USD')} <span className="text-xs font-normal text-subtle">/night</span></p>
          </div>
          <Calendar
            className="mt-4"
            month={month}
            onMonthChange={setMonth}
            start={start}
            end={end}
            onSelect={maintenance ? undefined : select}
            isDisabled={isDisabled}
          />
          <p className="mt-3 text-center text-xs text-subtle">
            {maintenance ? 'Bookings are paused while under maintenance.'
              : !start ? 'Pick a check-in date' : !end ? 'Now pick a check-out date' : `${fmtRange(start, end)} · ${nights} night${nights === 1 ? '' : 's'}`}
          </p>
        </Card>

        {!api.supports.createBookings ? (
          <Card className="p-5 sm:p-6">
            <h2 className="text-lg font-medium text-text">Order details</h2>
            <p className="mt-3 rounded-2xl bg-surface-2 px-4 py-3 text-sm leading-relaxed text-muted">
              Guests book this room on the public site. Front-desk bookings, room edits and new guests arrive with the admin panel;
              for now you can check guests in and out and pause the room for maintenance.
            </p>
          </Card>
        ) : (
        <Card className="p-5 sm:p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-medium text-text">Order details</h2>
            <button onClick={() => setAddingGuest(true)} className="flex items-center gap-1.5 text-sm font-medium text-accent"><UserPlus className="size-4" /> New guest</button>
          </div>

          <div className="mt-4 rounded-3xl border border-border/80 p-4">
            {guest ? (
              <div className="flex items-start gap-3">
                <Avatar name={guest.fullName} className="size-14" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-text">{guest.fullName}</p>
                  <p className="truncate text-xs text-subtle">{guest.email}</p>
                  <div className="mt-2"><TierBadge tier={guest.tier} /></div>
                </div>
              </div>
            ) : (
              <p className="text-sm text-subtle">No guests yet — add one to start booking.</p>
            )}
            <Select wrapperClassName="mt-4" value={guestId} onChange={(e) => setGuestId(e.target.value)} aria-label="Guest">
              {guests.map((g) => <option key={g.id} value={g.id}>{g.fullName} — {g.email}</option>)}
            </Select>
          </div>

          {nights > 0 ? (
            <div className="mt-4 space-y-2 rounded-2xl bg-surface-2 px-4 py-3 text-sm">
              <div className="flex justify-between text-muted"><span>{money(room.price, room.currency ?? 'USD')} × {nights} night{nights === 1 ? '' : 's'}</span><span>{money(room.price * nights, room.currency ?? 'USD')}</span></div>
              <div className="flex justify-between font-semibold text-strong"><span>Total</span><span>{money(room.price * nights, room.currency ?? 'USD')}</span></div>
            </div>
          ) : (
            <p className="mt-4 rounded-2xl bg-danger-soft px-4 py-3 text-sm leading-relaxed text-danger">
              By using this account you can book a place according to the dates you have provided.
            </p>
          )}

          {create.error && <div className="mt-4"><ErrorNote>{create.error.message}</ErrorNote></div>}
          {success && (
            <p className="mt-4 flex items-start gap-2 rounded-2xl bg-success-soft px-4 py-3 text-sm text-success">
              <CircleCheck className="mt-0.5 size-4 shrink-0" /> {success}
            </p>
          )}

          <div className="mt-5 flex gap-3">
            <button onClick={clear} aria-label="Clear dates" className="grid size-14 shrink-0 place-items-center rounded-2xl border border-border text-muted transition hover:border-border-strong hover:text-text">
              <X className="size-5" />
            </button>
            <Button variant="success" size="lg" className="flex-1" disabled={!nights || !guest || maintenance} loading={create.isPending} onClick={book}>
              Booking Now <ArrowRight className="size-5" />
            </Button>
          </div>
        </Card>
        )}

        <Card className="p-5 sm:p-6">
          <h2 className="text-lg font-medium text-text">Upcoming stays</h2>
          {upcoming.length === 0 ? (
            <p className="mt-3 text-sm text-subtle">Nothing scheduled for this room.</p>
          ) : (
            <ul className="mt-3 divide-y divide-border">
              {upcoming.map((b) => (
                <li key={b.id} className="flex items-center gap-3 py-3">
                  <Avatar name={b.guest.fullName} className="size-9 rounded-xl text-xs" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-text">{b.guest.fullName}</p>
                    <p className="text-xs text-subtle">{fmtRange(b.checkIn, b.checkOut)}</p>
                  </div>
                  <StatusBadge status={b.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <RoomFormModal open={editing} onClose={() => setEditing(false)} room={room} />
      <MaintenanceModal open={pausing} onClose={() => setPausing(false)} roomId={room.id} roomName={room.name} />
      <AddGuestModal open={addingGuest} onClose={() => setAddingGuest(false)} onCreated={(g) => setGuestId(g.id)} />
    </div>
    </div>
  )
}

/** Put a room under maintenance, optionally with the date it reopens. */
function MaintenanceModal({ open, onClose, roomId, roomName }: { open: boolean; onClose: () => void; roomId: string; roomName: string }) {
  const updateRoom = useUpdateRoom()
  const [reopensOn, setReopensOn] = useState('')
  const tomorrow = toISO(addDays(new Date(), 1))

  function save(e: FormEvent) {
    e.preventDefault()
    updateRoom.mutate({ id: roomId, patch: { status: 'maintenance', reopensOn: reopensOn || null } }, {
      onSuccess: () => {
        toast.warning(`${roomName} is under maintenance`, {
          description: reopensOn ? `New bookings are paused until ${fmtDate(reopensOn)}.` : 'New bookings are paused for this room.',
        })
        setReopensOn('')
        onClose()
      },
    })
  }

  return (
    <Modal open={open} onClose={() => { updateRoom.reset(); onClose() }} title="Pause for maintenance">
      <form onSubmit={save} className="space-y-4">
        <p className="text-sm leading-relaxed text-muted">
          {roomName} stops taking new bookings. Stays already booked are not changed.
        </p>
        <Field label="Reopens on (optional)" hint="Leave empty if you don't know yet. Marking the room available clears it.">
          <Input type="date" min={tomorrow} value={reopensOn} onChange={(e) => setReopensOn(e.target.value)} />
        </Field>
        {updateRoom.error && <ErrorNote>{updateRoom.error.message}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={updateRoom.isPending}><Wrench className="size-4" /> Pause room</Button>
        </div>
      </form>
    </Modal>
  )
}
