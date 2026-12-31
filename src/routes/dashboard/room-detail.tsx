import { useState, type FormEvent } from 'react'
import { useStaffPermissions } from '../../lib/permissions'
import { ViewOnlyNote } from '../../components/admin/ViewOnlyNote'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, getRouteApi } from '@tanstack/react-router'
import {
  Ban, BedDouble, BedSingle, ChevronLeft, DoorOpen, Hash, Layers, LogIn, LogOut, MapPin, Pencil, Star, Trash2, Users, Wrench,
} from 'lucide-react'
import { BannerBar, BannerButton, BannerStats, PageBanner } from '../../components/PageBanner'
import { CATEGORIES, DEFAULT_CHECK_IN, DEFAULT_CHECK_OUT, type Room } from '../../lib/types'
import { Avatar, Button, Card, ConfirmModal, ErrorNote, FacilityIcon, Field, Img, Input, Modal, StatusBadge, Switch } from '../../components/ui'
import { api } from '../../lib/api'
import { roomQuery, roomStaysQuery, useUpdateRoom } from '../../lib/queries'
import { roomCalendarQuery, useAddBlock, useRemoveBlock, useUpdateUnit } from '../../lib/admin-queries'
import { UpgradeCard } from '../../components/admin/UpgradeCard'
import { layoutLabel } from '../../lib/property-types'
import { CalendarSyncCard } from '../../components/admin/CalendarSyncCard'
import { DeskBookingForm } from '../../components/admin/DeskBookingForm'
import { cn, fmtDate, fmtRange, fmtTime, money, toISO, todayISO, addDays } from '../../lib/utils'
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
  const { data: stays } = useSuspenseQuery(roomStaysQuery(roomId))
  const updateRoom = useUpdateRoom()
  // Stage 18.3: front desk sees rooms and blocked dates but doesn't change them (Postgres refuses it too).
  const can = useStaffPermissions()
  const w = can.words
  const canEdit = room.hotelId ? can.canEditHotel(room.hotelId) : can.canEditAnyHotel

  const [active, setActive] = useState(0)
  const [editing, setEditing] = useState(false)
  const [editingUnit, setEditingUnit] = useState(false)
  const [pausing, setPausing] = useState(false)

  const maintenance = room.status === 'maintenance'

  const gallery = room.gallery.length ? room.gallery : [room.image]
  const upcoming = stays.items

  return (
    <div className="space-y-6">
    <Breadcrumb items={[{ label: 'Dashboard', to: '/dashboard' }, { label: w.Rooms, to: '/dashboard/rooms' }, { label: room.name }]} className="-mt-1 px-1" />
    <PageBanner
      image={gallery[active] ?? room.image}
      chip={maintenance ? `Under maintenance · ${room.reopensOn ? `reopens ${fmtDate(room.reopensOn)}` : 'bookings paused'}` : `${stays.total} upcoming stays${can.shortlet ? '' : ` · ${CATEGORY_LABEL[room.category]}`}`}
      eyebrow={room.location}
      title={room.name}
      accent={`${money(room.price, room.currency ?? 'USD')} / night`}
      subtitle={room.description || undefined}
      action={
        <div className="flex shrink-0 items-center gap-2">
          <Link to="/dashboard/rooms" aria-label={`Back to ${w.rooms}`} title={`Back to ${w.rooms}`}
            className="grid size-11 place-items-center rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-md transition hover:bg-white/20">
            <ChevronLeft className="size-5" />
          </Link>
          {canEdit && (
            <button type="button" onClick={() => (api.supports.editRooms ? setEditing(true) : setEditingUnit(true))} aria-label={`Edit ${w.room}`} title={`Edit ${w.room}`}
              className="grid size-11 place-items-center rounded-full border border-white/20 bg-white/10 text-white backdrop-blur-md transition hover:bg-white/20">
              <Pencil className="size-4" />
            </button>
          )}
          {canEdit && <BannerButton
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
          </BannerButton>}
        </div>
      }
      aside={<BannerStats items={[
        { label: 'Rating', value: room.rating.toFixed(1).replace('.', ',') },
        { label: 'Sleeps', value: room.capacity },
        { label: 'Upcoming', value: stays.total },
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
          {!api.supports.editRooms && room.hotelId && (
            <p className="mb-4 rounded-2xl bg-surface-2 px-4 py-3 text-sm text-muted">
              Name, price, guests and beds belong to the {w.type}: edit them on the <Link to="/dashboard/hotels/$hotelId" params={{ hotelId: room.hotelId }} className="font-medium text-primary hover:underline">property page</Link>.
            </p>
          )}
          {maintenance && (
            <p className="mb-4 flex items-center gap-2 rounded-2xl bg-warning-soft px-4 py-3 text-sm text-warning">
              <Wrench className="size-4" /> This {w.room} is under maintenance and hidden from occupancy
              {room.reopensOn ? ` until ${fmtDate(room.reopensOn, { weekday: 'short', month: 'short', day: 'numeric' })}.` : '.'}
            </p>
          )}
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold text-strong">{w.Room} facts</h2>
            <div className="flex items-center gap-2">
              <span className={cn('rounded-lg px-2.5 py-1 text-xs font-semibold', maintenance ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success')}>
                {maintenance ? 'Maintenance' : 'Available'}
              </span>
              {api.supports.editRooms && <Button variant="outline" size="sm" onClick={() => setEditing(true)}><Pencil className="size-3.5" /> Edit</Button>}
              <Button variant="outline" size="sm" onClick={() => setEditingUnit(true)}><DoorOpen className="size-3.5" /> Unit</Button>
            </div>
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[
              can.shortlet || room.bedrooms != null
                ? { icon: BedDouble, label: 'Layout', value: layoutLabel(room) || 'Not set' }
                : { icon: BedDouble, label: 'Category', value: CATEGORY_LABEL[room.category]?.replace(/s$/, '') ?? room.category },
              { icon: Users, label: 'Sleeps', value: `Up to ${room.capacity}` },
              { icon: BedSingle, label: 'Beds', value: room.beds || bedSetup(room.capacity) },
              { icon: LogIn, label: 'Check-in', value: `From ${fmtTime(room.checkInTime ?? DEFAULT_CHECK_IN)}` },
              { icon: LogOut, label: 'Check-out', value: `By ${fmtTime(room.checkOutTime ?? DEFAULT_CHECK_OUT)}` },
              { icon: MapPin, label: 'Location', value: room.location },
              { icon: Hash, label: can.shortlet ? 'Unit' : 'Room number', value: room.roomNumber ?? '—' },
              { icon: Layers, label: 'Floor', value: room.floor ?? '—' },
              { icon: Ban, label: 'Offered', value: room.isActive === false ? 'Switched off' : 'Yes' },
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
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-medium text-text">{can.shortlet ? 'Book for a guest' : 'Book at the desk'}</h2>
            <span className="text-sm font-semibold text-primary">{money(room.price, room.currency ?? 'USD')} <span className="text-xs font-normal text-subtle">/night</span></span>
          </div>
          {room.isActive === false
            ? <p className="rounded-2xl bg-surface-2 px-4 py-3 text-sm text-muted">This {w.room} is switched off. Switch it on to book it.</p>
            : <DeskBookingForm room={room} />}
        </Card>

        {!canEdit && <ViewOnlyNote>{w.Room} status, details and blocked dates are changed by owners and managers.</ViewOnlyNote>}
        <fieldset disabled={!canEdit} className="min-w-0"><BlocksCard roomId={room.id} roomName={room.name} /></fieldset>
        {can.has('calendar_sync') ? <CalendarSyncCard roomId={room.id} canEdit={canEdit} />
          : <UpgradeCard title="Calendar sync" text="Keep Airbnb, Booking.com and other sites in step, so a night sold on one closes on the rest." />}

        <Card className="p-5 sm:p-6">
          <h2 className="text-lg font-medium text-text">Upcoming stays</h2>
          {upcoming.length === 0 ? (
            <p className="mt-3 text-sm text-subtle">Nothing scheduled for this {w.room}.</p>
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
          {stays.total > upcoming.length && <p className="mt-3 text-xs text-subtle">The next {upcoming.length} of {stays.total}; the rest are in Bookings.</p>}
        </Card>
      </div>

      <RoomFormModal open={editing} onClose={() => setEditing(false)} room={room} />
      <MaintenanceModal open={pausing} onClose={() => setPausing(false)} roomId={room.id} roomName={room.name} />
      {editingUnit && <UnitModal room={room} onClose={() => setEditingUnit(false)} />}
    </div>
    </div>
  )
}

/** Put a room under maintenance, optionally with the date it reopens. */
function MaintenanceModal({ open, onClose, roomId, roomName }: { open: boolean; onClose: () => void; roomId: string; roomName: string }) {
  const updateRoom = useUpdateRoom()
  const w = useStaffPermissions().words
  const [reopensOn, setReopensOn] = useState('')
  const tomorrow = toISO(addDays(new Date(), 1))

  function save(e: FormEvent) {
    e.preventDefault()
    updateRoom.mutate({ id: roomId, patch: { status: 'maintenance', reopensOn: reopensOn || null } }, {
      onSuccess: () => {
        toast.warning(`${roomName} is under maintenance`, {
          description: reopensOn ? `New bookings are paused until ${fmtDate(reopensOn)}.` : 'New bookings are paused for now.',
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
        <Field label="Reopens on (optional)" hint="Leave empty if you don't know yet. Marking it available clears it.">
          <Input type="date" min={tomorrow} value={reopensOn} onChange={(e) => setReopensOn(e.target.value)} />
        </Field>
        {updateRoom.error && <ErrorNote>{updateRoom.error.message}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={updateRoom.isPending}><Wrench className="size-4" /> Pause {w.room}</Button>
        </div>
      </form>
    </Modal>
  )
}

/** Nights taken out of service on purpose (painting, a private event). Booked or held nights can't be blocked. */
function BlocksCard({ roomId, roomName }: { roomId: string; roomName: string }) {
  const today = todayISO()
  const { data } = useSuspenseQuery(roomCalendarQuery(roomId, today, toISO(addDays(new Date(), 1))))
  const add = useAddBlock()
  const remove = useRemoveBlock()
  const [startsOn, setStartsOn] = useState('')
  const [endsOn, setEndsOn] = useState('')
  const [reason, setReason] = useState('')
  const [removing, setRemoving] = useState<string | null>(null)

  function submit(e: FormEvent) {
    e.preventDefault()
    add.mutate({ roomId, startsOn, endsOn, reason }, {
      onSuccess: () => {
        toast.success(`Blocked ${roomName}, ${fmtRange(startsOn, endsOn)}`)
        setStartsOn(''); setEndsOn(''); setReason('')
      },
    })
  }

  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-medium text-text">Blocked nights</h2>
      <p className="mt-1 text-sm text-muted">Take it out of service for some nights. Guests and the desk can't book them.</p>
      {data.blocks.length > 0 && (
        <ul className="mt-4 divide-y divide-border rounded-2xl border border-border">
          {data.blocks.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
              <span className="min-w-0">
                <span className="block font-medium text-text">{fmtRange(b.startsOn, b.endsOn)}</span>
                {b.reason && <span className="block truncate text-xs text-subtle">{b.reason}</span>}
              </span>
              <Button size="sm" variant="ghost" aria-label={`Remove the block ${fmtRange(b.startsOn, b.endsOn)}`} onClick={() => setRemoving(b.id)}><Trash2 className="size-4" /></Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="From night"><Input type="date" min={today} value={startsOn} onChange={(e) => setStartsOn(e.target.value)} required /></Field>
        <Field label="Until (morning of)"><Input type="date" min={startsOn || today} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} required /></Field>
        <div className="sm:col-span-2"><Field label="Reason (optional)"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Painting, private event…" /></Field></div>
        {add.error && <div className="sm:col-span-2"><ErrorNote>{add.error.message}</ErrorNote></div>}
        <div className="sm:col-span-2"><Button type="submit" variant="outline" loading={add.isPending}><Ban className="size-4" /> Block these nights</Button></div>
      </form>
      <ConfirmModal open={!!removing} title="Remove this block?" message="Those nights can be booked again straight away." confirmLabel="Remove"
        loading={remove.isPending} onClose={() => setRemoving(null)}
        onConfirm={() => remove.mutate(removing!, { onSuccess: () => { toast.success('Block removed'); setRemoving(null) }, onError: (err) => toast.fromError(err, 'Could not remove the block') })} />
    </Card>
  )
}

/** The physical room: its number, floor and whether it is offered at all. */
function UnitModal({ room, onClose }: { room: Room; onClose: () => void }) {
  const update = useUpdateUnit()
  const w = useStaffPermissions().words
  const [roomNumber, setRoomNumber] = useState(room.roomNumber ?? '')
  const [floor, setFloor] = useState(room.floor == null ? '' : String(room.floor))
  const [isActive, setIsActive] = useState(room.isActive !== false)
  function save(e: FormEvent) {
    e.preventDefault()
    update.mutate({ roomId: room.id, patch: { roomNumber, floor: floor === '' ? null : Number(floor), isActive } }, {
      onSuccess: () => { toast.success(`Saved ${roomNumber}`); onClose() },
    })
  }
  return (
    <Modal open onClose={onClose} title="Edit unit">
      <form onSubmit={save} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label={w.room === 'unit' ? 'Unit name or number' : 'Room number'}><Input value={roomNumber} onChange={(e) => setRoomNumber(e.target.value)} required maxLength={20} /></Field>
          <Field label="Floor (optional)"><Input type="number" min={-5} max={200} value={floor} onChange={(e) => setFloor(e.target.value)} /></Field>
        </div>
        <Switch checked={isActive} onChange={setIsActive} label="Offered to guests and the desk" hint="Switched off, it can't be booked; stays already booked are kept." />
        {update.error && <ErrorNote>{update.error.message}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={update.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  )
}
