import { useMemo, useState, type FormEvent } from 'react'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { ArrowRight, CircleCheck, Search, X } from 'lucide-react'
import { Calendar } from '../Calendar'
import { Avatar, Button, ErrorNote, Field, Input, Select, Textarea } from '../ui'
import { roomCalendarQuery, useCreateDeskBooking } from '../../lib/admin-queries'
import { guestSearchQuery, roomsQuery } from '../../lib/queries'
import { useDebounced } from '../../lib/useDebounced'
import { publicApi } from '../../lib/public-api'
import { toast } from '../../lib/toast'
import { useStaffPermissions } from '../../lib/permissions'
import type { BookingDetail, Guest, NightState, Room } from '../../lib/types'
import { addDays, cn, fmtRange, money, nightsBetween, toISO, todayISO } from '../../lib/utils'

const NIGHT_LABEL: Partial<Record<NightState, string>> = {
  booked: 'Booked', held: 'Held by a guest', blocked: 'Blocked', external: 'Booked on another site', maintenance: 'Maintenance', off: 'Switched off',
}

/** The nights a room can't take, for the calendar on screen (six weeks from the first shown day). */
function useTakenNights(roomId: string | undefined, month: Date) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1)
  const from = toISO(addDays(first, -first.getDay()))
  const to = toISO(addDays(first, 42 - first.getDay()))
  const cal = useQuery({ ...roomCalendarQuery(roomId ?? '', from, to), enabled: !!roomId })
  const taken = useMemo(() => new Map((cal.data?.nights ?? []).filter((n) => n.state !== 'free').map((n) => [n.date, n.state])), [cal.data])
  return { taken, loading: cal.isLoading, error: cal.error }
}

/** Find someone who has stayed before by name or email, or leave it and type a new guest's details. */
function GuestPicker({ picked, onPick }: { picked: Guest | null; onPick: (g: Guest | null) => void }) {
  const [text, setText] = useState('')
  const q = useDebounced(text.trim())
  const search = useQuery({ ...guestSearchQuery({ q, pageSize: 5 }), enabled: !picked && q.length >= 2 })
  if (picked) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-border bg-surface-2 p-3">
        <Avatar name={picked.fullName} className="size-9 rounded-xl" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-text">{picked.fullName}</p>
          <p className="truncate text-xs text-subtle">{picked.email}{picked.registered ? ' · has an account' : ''}</p>
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setText(''); onPick(null) }}>Someone else</Button>
      </div>
    )
  }
  const asked = q.length >= 2
  return (
    <div className="space-y-2">
      <Field label="Find a past guest (optional)">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          {/* Enter picks nothing here: it must not submit the booking. */}
          <Input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }}
            placeholder="Name or email" autoComplete="off" maxLength={100} className="pl-10" />
        </div>
      </Field>
      {asked && search.error && <ErrorNote>Couldn't search the guests: {search.error.message}</ErrorNote>}
      {asked && search.data && (
        <div aria-live="polite">
          {search.data.items.length === 0 ? <p className="px-1 text-xs text-subtle">Nobody found. Fill in their details below.</p> : (
            <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border">
              {search.data.items.map((g) => (
                <li key={g.id}>
                  <button type="button" onClick={() => onPick(g)} className="flex w-full items-center gap-3 px-3 py-2 text-left transition hover:bg-hover">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-text">{g.fullName}</span>
                      <span className="block truncate text-xs text-subtle">{g.email}</span>
                    </span>
                    <span className="shrink-0 text-xs text-muted">{g.stays} stay{g.stays === 1 ? '' : 's'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {search.data.total > search.data.items.length && <p className="px-1 pt-1 text-xs text-subtle">{search.data.total} match: keep typing to narrow it down.</p>}
        </div>
      )}
    </div>
  )
}

/**
 * A booking made at the front desk for one room: dates on an availability-aware calendar (taken
 * nights greyed out), the guest (a known guest or someone new), the party and a live price.
 * Confirmed straight away and paid at the property; the server checks everything again.
 */
export function DeskBookingForm({ room: fixedRoom, onDone }: { room?: Room; onDone?: (b: BookingDetail) => void }) {
  const { data: rooms } = useSuspenseQuery(roomsQuery())
  const create = useCreateDeskBooking()
  const bookable = rooms.filter((r) => r.isActive !== false)
  const [roomId, setRoomId] = useState(fixedRoom?.id ?? '')
  const w = useStaffPermissions().words
  const room = fixedRoom ?? rooms.find((r) => r.id === roomId)
  const [month, setMonth] = useState(() => new Date())
  const [start, setStart] = useState<string>()
  const [end, setEnd] = useState<string>()
  const [guest, setGuest] = useState<Guest | null>(null)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [adults, setAdults] = useState(1)
  const [ages, setAges] = useState<number[]>([])
  const [requests, setRequests] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const { taken, error: calError } = useTakenNights(room?.id, month)

  const blockedAfter = start && !end ? [...taken.keys()].filter((d) => d >= start).sort()[0] : undefined
  const isDisabled = (iso: string) => {
    // While choosing check-out: any day up to and including the first taken night after check-in.
    if (start && !end && iso > start) return blockedAfter ? iso > blockedAfter : false
    return taken.has(iso)
  }
  function select(iso: string) {
    setDone(null); create.reset()
    if (!start || end) { setStart(iso); setEnd(undefined) } else if (iso <= start) { setStart(iso) } else { setEnd(iso) }
  }

  const nights = start && end ? nightsBetween(start, end) : 0
  const maxAdults = room?.capacity ?? 4
  const quote = useQuery({
    queryKey: ['desk-quote', room?.roomTypeId ?? room?.id, start, end, adults, ages],
    queryFn: () => publicApi.quote({ roomTypeId: room!.roomTypeId ?? room!.id, checkIn: start!, checkOut: end!, rooms: 1, adults, childAges: ages, services: [] }),
    enabled: !!room && nights > 0,
    retry: false,
  })

  function pickGuest(g: Guest | null) {
    setGuest(g)
    setName(g?.fullName ?? ''); setEmail(g?.email ?? ''); setPhone(g?.phone ?? '')
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!room || !start || !end) return
    try {
      const b = await create.mutateAsync({
        roomId: room.id, checkIn: start, checkOut: end, adults, childAges: ages, guestName: name, guestEmail: email,
        guestPhone: phone || null, userId: guest?.registered ? guest.id : null, specialRequests: requests || null,
      })
      toast.success(`Booked ${b.reference}`, { description: `${b.guest.fullName} · ${room.name} · ${fmtRange(start, end)}` })
      setDone(`Booked ${b.reference} for ${b.guest.fullName}, ${fmtRange(start, end)}. Confirmation email sent.`)
      setStart(undefined); setEnd(undefined); setRequests('')
      onDone?.(b)
    } catch { /* shown below from create.error */ }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {!fixedRoom && (
        <Field label="Room">
          <Select value={roomId} onChange={(e) => { setRoomId(e.target.value); setStart(undefined); setEnd(undefined); setAdults(1) }} required>
            <option value="">Choose a {w.room}…</option>
            {bookable.map((r) => (
              <option key={r.id} value={r.id}>{r.hotelName ? `${r.hotelName} · ` : ''}{r.name}{r.status === 'maintenance' ? ' (maintenance)' : ''}</option>
            ))}
          </Select>
        </Field>
      )}

      {room && (
        <>
          <Calendar month={month} onMonthChange={setMonth} start={start} end={end} onSelect={select} isDisabled={isDisabled} compact />
          <p className="text-center text-xs text-subtle">
            {!start ? 'Pick a check-in date (greyed nights are booked, held, blocked or closed)'
              : !end ? 'Now pick a check-out date' : `${fmtRange(start, end)} · ${nights} night${nights === 1 ? '' : 's'}`}
          </p>
          {calError && <ErrorNote>Could not load its calendar: {calError.message}</ErrorNote>}
          {start && taken.size > 0 && !end && (
            <p className="text-center text-[11px] text-subtle">
              Next taken night: {blockedAfter ? `${blockedAfter} (${NIGHT_LABEL[taken.get(blockedAfter)!] ?? 'taken'})` : 'none this month'}
            </p>
          )}

          <GuestPicker picked={guest} onPick={pickGuest} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Full name"><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
            <Field label="Email" hint="The confirmation goes here."><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
            <Field label="Phone (optional)"><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Adults">
                <Select value={adults} onChange={(e) => setAdults(Number(e.target.value))}>
                  {Array.from({ length: maxAdults }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
              </Field>
              <Field label="Children">
                <Select value={ages.length} onChange={(e) => setAges(Array.from({ length: Number(e.target.value) }, (_, i) => ages[i] ?? 8))}>
                  {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
              </Field>
            </div>
          </div>
          {ages.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {ages.map((a, i) => (
                <Field key={i} label={`Child ${i + 1} age`}>
                  <Select value={a} onChange={(e) => setAges(ages.map((x, j) => (j === i ? Number(e.target.value) : x)))} wrapperClassName="w-28">
                    {Array.from({ length: 18 }, (_, n) => <option key={n} value={n}>{n}</option>)}
                  </Select>
                </Field>
              ))}
            </div>
          )}
          <Field label="Special requests (optional)"><Textarea value={requests} onChange={(e) => setRequests(e.target.value)} maxLength={1000} /></Field>

          {nights > 0 && (
            <div className="space-y-1.5 rounded-2xl bg-surface-2 px-4 py-3 text-sm">
              {quote.data ? (
                <>
                  <div className="flex justify-between text-muted"><span>{money(quote.data.nightlyRate, quote.data.currency)} × {nights} night{nights === 1 ? '' : 's'}</span><span>{money(quote.data.roomTotal, quote.data.currency)}</span></div>
                  {quote.data.childFees > 0 && <div className="flex justify-between text-muted"><span>Children</span><span>{money(quote.data.childFees, quote.data.currency)}</span></div>}
                  {quote.data.taxTotal > 0 && <div className="flex justify-between text-muted"><span>{quote.data.taxLabel}</span><span>{money(quote.data.taxTotal, quote.data.currency)}</span></div>}
                  <div className="flex justify-between font-semibold text-strong"><span>Total, paid at the property</span><span>{money(quote.data.total, quote.data.currency)}</span></div>
                </>
              ) : quote.isLoading ? <p className="text-muted">Pricing…</p>
                : <p className="text-muted">{quote.error ? `No live price (${quote.error.message}); the server prices it when you book.` : ''}</p>}
            </div>
          )}

          {create.error && <ErrorNote>{create.error.message}</ErrorNote>}
          {done && <p className="flex items-start gap-2 rounded-2xl bg-success-soft px-4 py-3 text-sm text-success"><CircleCheck className="mt-0.5 size-4 shrink-0" /> {done}</p>}

          <div className="flex gap-3">
            <button type="button" onClick={() => { setStart(undefined); setEnd(undefined); create.reset() }} aria-label="Clear dates"
              className="grid size-11 shrink-0 place-items-center rounded-2xl border border-border text-muted transition hover:border-border-strong hover:text-text">
              <X className="size-4" />
            </button>
            <Button type="submit" variant="success" className={cn('flex-1')} disabled={!nights || !name.trim() || !email.trim() || start! < todayISO()} loading={create.isPending}>
              {w.room === 'unit' ? 'Book it' : 'Book at the desk'} <ArrowRight className="size-4" />
            </Button>
          </div>
        </>
      )}
    </form>
  )
}
