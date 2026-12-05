/**
 * Time-limited holds (Stage 8). Reserving puts a status-1 hold on each requested room until the
 * server's `hold_minutes` run out; expired holds stop blocking by themselves. One hold per browser:
 * the browser id below goes with every call, and a new hold releases this browser's old one.
 * Same pattern as api.ts: the Edge Function, or a demo backend over localStorage.
 */
import { latency, localDb } from './api'
import { customerAuth, staffAuth } from './auth'
import { demoHoldIsLive, demoHoldMinutes, readDemoHolds, setDemoHoldMinutes, writeDemoHolds, type DemoHold } from './demo-holds'
import { ApiRequestError, fetchAPI } from './http'
import { publicApi } from './public-api'
import type { StaySearch } from './search'
import { isSupabaseConfigured } from './supabase'
import { toast } from './toast'
import type { BookingConfirmation, CheckoutRequest, Guest, Hold, HoldRequest, ReleasedHold } from './types'
import { uid } from './utils'

const CLIENT_KEY = 'roomsville:client-id'
const LAST_HOLD_KEY = 'roomsville:hold'

/** This browser's id (kept in localStorage). The server only accepts 8–64 of [A-Za-z0-9_-]. */
export function browserClientId(): string {
  try {
    const known = localStorage.getItem(CLIENT_KEY)
    if (known && /^[A-Za-z0-9_-]{8,64}$/.test(known)) return known
    const id = uid().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64).padEnd(8, '0')
    localStorage.setItem(CLIENT_KEY, id)
    return id
  } catch {
    return 'no-storage-browser' // storage blocked: holds still work, just not across reloads
  }
}

/** Where a hold came from, so an expired hold can send the guest back to the same room and stay. */
export interface HoldOrigin { holdGroup: string; roomTypeId: string; search: StaySearch }

export function rememberHold(origin: HoldOrigin) {
  try { localStorage.setItem(LAST_HOLD_KEY, JSON.stringify(origin)) } catch { /* ignore */ }
}
export function holdOrigin(group: string): HoldOrigin | null {
  try {
    const o = JSON.parse(localStorage.getItem(LAST_HOLD_KEY) ?? 'null') as HoldOrigin | null
    return o?.holdGroup === group ? o : null
  } catch { return null }
}

/** One toast per released hold, in the words guests see everywhere. */
export function announceReleased(released: ReleasedHold[]) {
  for (const r of released) toast.info(`${r.reference} at ${r.hotelName} is now cancelled for holding and opened for booking`)
}

export interface HoldApi {
  /** Hold rooms; releases this browser's previous hold (listed in `released`). 409 names how many rooms are left. */
  create(req: HoldRequest): Promise<Hold & { released: ReleasedHold[] }>
  /** A live hold of this browser or guest. 404 if it isn't theirs, 410 once expired or released. */
  get(group: string): Promise<Hold>
  /** Release a hold. Safe to repeat: an already released hold releases nothing. */
  release(group: string): Promise<ReleasedHold[]>
  /**
   * Confirm a live hold with the guest's details and extras (pay at the hotel until Stage 10).
   * A repeated submit returns the same booking with alreadyConfirmed: true.
   */
  checkout(group: string, req: CheckoutRequest): Promise<BookingConfirmation>
  /** Reopen a confirmation by reference + email, or (signed in) by reference alone. */
  findBooking(reference: string, email?: string | null): Promise<BookingConfirmation>
  holdMinutes(): Promise<number>
  /** Main admin only. */
  setHoldMinutes(minutes: number): Promise<number>
}

/* ---------------------------------------------------------------- demo (browser) */

const pad = (n: number) => String(n).padStart(2, '0')
const sum = (rows: DemoHold[], k: 'roomTotal' | 'childFees' | 'servicesTotal' | 'taxTotal' | 'total') =>
  Math.round(rows.reduce((s, r) => s + r[k] * 100, 0)) / 100

function demoMine(h: DemoHold) {
  const user = customerAuth.user
  return h.clientId === browserClientId() || (!!user && h.userId === user.id)
}

function demoHoldJson(rows: DemoHold[]): Hold {
  const first = rows[0]!
  const now = Date.now()
  const expiresAt = rows.map((r) => r.expiresAt).sort()[0]!
  return {
    holdGroup: first.group,
    status: rows.every((r) => demoHoldIsLive(r, now)) ? 'held'
      : rows.some((r) => !r.released && Date.parse(r.expiresAt) <= now) ? 'expired'
      : rows.every((r) => r.released) ? 'released' : 'changed',
    expiresAt,
    secondsLeft: Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000)),
    holdMinutes: demoHoldMinutes(),
    references: rows.map((r) => r.reference),
    hotel: first.hotel,
    roomType: first.roomType,
    checkIn: first.checkIn,
    checkOut: first.checkOut,
    rooms: rows.length,
    adults: rows.reduce((s, r) => s + r.adults, 0),
    children: rows.reduce((s, r) => s + r.childAges.length, 0),
    childAges: rows.flatMap((r) => r.childAges),
    roomTotal: sum(rows, 'roomTotal'), childFees: sum(rows, 'childFees'), servicesTotal: sum(rows, 'servicesTotal'),
    taxTotal: sum(rows, 'taxTotal'), total: sum(rows, 'total'),
  }
}

function demoRelease(all: DemoHold[], group?: string): { all: DemoHold[]; released: ReleasedHold[] } {
  const released: ReleasedHold[] = []
  const next = all.map((h) => {
    if (!demoHoldIsLive(h) || !demoMine(h) || (group && h.group !== group)) return h
    released.push({ reference: h.reference, hotelName: h.hotel.name, holdGroup: h.group })
    return { ...h, released: true }
  })
  return { all: next, released }
}

interface DemoConfirmation { group: string; userId: string | null; data: BookingConfirmation }
const CONFIRMATIONS_KEY = 'roomsville:demo-confirmations'
function readDemoConfirmations(): DemoConfirmation[] {
  try { return JSON.parse(localStorage.getItem(CONFIRMATIONS_KEY) ?? '[]') as DemoConfirmation[] } catch { return [] }
}
function writeDemoConfirmations(list: DemoConfirmation[]) {
  try { localStorage.setItem(CONFIRMATIONS_KEY, JSON.stringify(list.slice(-50))) } catch { /* storage full or blocked */ }
}

const localHolds: HoldApi = {
  async create(req) {
    const before = readDemoHolds()
    // As in the database: release the old hold first, and put it back if the new one can't be placed.
    const { all, released } = demoRelease(before)
    writeDemoHolds(all)
    try {
      const stay = { checkIn: req.checkIn, checkOut: req.checkOut, rooms: req.rooms, adults: req.adults, children: req.childAges.length, childAges: req.childAges }
      const room = await publicApi.getRoomType(req.roomTypeId, stay) // checks the stay; 404 for unknown rooms
      if (room.fitsParty === false) {
        throw new ApiRequestError(400, `${room.name} sleeps ${room.maxAdults} adults${room.maxChildren > 0 ? ` + ${room.maxChildren} children` : ''} per room: add rooms or pick a bigger room type`)
      }
      const free = room.availableRooms ?? 0
      if (free < req.rooms) {
        throw new ApiRequestError(409, free === 0 ? `No ${room.name} is left for those dates`
          : `Only ${free} ${room.name} ${free === 1 ? 'is' : 'are'} left for those dates (you asked for ${req.rooms}); nothing was held`)
      }
      const price = await publicApi.quote({ ...req, services: [] })
      const group = uid()
      const row: DemoHold = {
        group, clientId: browserClientId(), userId: customerAuth.user?.id ?? null, roomId: room.id,
        reference: `RV-${uid().replace(/[^a-f0-9]/gi, '').slice(0, 8).toUpperCase()}`,
        hotel: { id: room.hotel.id, slug: room.hotel.slug, name: room.hotel.name, city: room.hotel.city },
        roomType: { id: room.id, name: room.name, basePrice: Number(room.basePrice) },
        checkIn: req.checkIn, checkOut: req.checkOut, adults: req.adults, childAges: req.childAges,
        expiresAt: new Date(Date.now() + demoHoldMinutes() * 60_000).toISOString(), released: false,
        roomTotal: price.roomTotal, childFees: price.childFees, servicesTotal: price.servicesTotal, taxTotal: price.taxTotal, total: price.total,
      }
      writeDemoHolds([...readDemoHolds(), row])
      return { ...demoHoldJson([row]), released }
    } catch (err) {
      writeDemoHolds(before)
      throw err
    }
  },

  async get(group) {
    const rows = readDemoHolds().filter((h) => h.group === group)
    if (!rows.length || !rows.some(demoMine)) throw new ApiRequestError(404, 'Hold not found')
    const hold = demoHoldJson(rows)
    if (hold.status === 'expired') {
      const at = new Date(hold.expiresAt)
      throw new ApiRequestError(410, `This hold expired at ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC: choose your room and dates again`)
    }
    if (hold.status !== 'held') throw new ApiRequestError(410, 'This hold was released: choose your room and dates again')
    return hold
  },

  async release(group) {
    const { all, released } = demoRelease(readDemoHolds(), group)
    writeDemoHolds(all)
    return released
  },

  async checkout(group, req) {
    const all = readDemoHolds()
    const rows = all.filter((h) => h.group === group)
    if (!rows.length || !rows.some(demoMine)) throw new ApiRequestError(404, 'Hold not found')
    const done = readDemoConfirmations().find((c) => c.group === group)
    if (done) return { ...done.data, alreadyConfirmed: true }
    const hold = demoHoldJson(rows)
    if (hold.status === 'expired') throw new ApiRequestError(410, 'This hold expired before checkout finished: choose your room and dates again')
    if (hold.status !== 'held') throw new ApiRequestError(410, 'This hold was released: choose your room and dates again')

    // The hotel may have been switched off while the guest was filling in the form.
    const room = await publicApi.getRoomType(hold.roomType.id).catch((err: unknown) => {
      if (err instanceof ApiRequestError && err.status === 404) throw new ApiRequestError(409, `${hold.hotel.name} is not taking bookings right now (it is inactive)`)
      throw err
    })

    const user = customerAuth.user
    const profile = user?.role === 'user' ? user.profile : null
    const name = req.guest.fullName?.trim() || profile?.fullName?.trim() || ''
    const email = (req.guest.email?.trim() || (profile ? user?.email : '') || '').toLowerCase()
    const phone = req.guest.phone?.trim() || profile?.phone?.trim() || ''
    if (!name || name.length > 120) throw new ApiRequestError(400, "Enter the guest's full name (up to 120 characters)")
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiRequestError(400, 'Enter a valid email address for the confirmation')
    if (phone.replace(/\D/g, '').length < 7) throw new ApiRequestError(400, 'Enter a phone number with at least 7 digits so the hotel can reach you')
    const requests = req.specialRequests?.trim() || null
    if (requests && requests.length > 1000) throw new ApiRequestError(400, 'Special requests can be at most 1000 characters')

    // Same checks and maths as the quote (extras must be this hotel's, 1–20 each, once).
    const price = await publicApi.quote({
      roomTypeId: hold.roomType.id, checkIn: hold.checkIn, checkOut: hold.checkOut, rooms: hold.rooms, adults: hold.adults,
      childAges: hold.childAges, services: req.services,
    })
    const settings = room.hotel.settings
    const data: BookingConfirmation = {
      reference: hold.references[0]!, references: hold.references, status: 'confirmed', paymentStatus: 'unpaid', paymentMethod: 'pay_at_hotel',
      confirmedAt: new Date().toISOString(),
      hotel: {
        id: room.hotel.id, slug: room.hotel.slug, name: room.hotel.name, address: '', city: room.hotel.city, country: room.hotel.country,
        coverImage: room.hotel.coverImage, checkInTime: settings?.checkInTime ?? null, checkOutTime: settings?.checkOutTime ?? null,
        cancellationPolicy: settings?.cancellationPolicy ?? '',
      },
      roomType: { id: room.id, name: room.name },
      checkIn: hold.checkIn, checkOut: hold.checkOut, rooms: hold.rooms, adults: hold.adults, children: hold.children, childAges: hold.childAges,
      guest: { name, email, phone }, specialRequests: requests,
      services: price.services.map((l) => ({ serviceId: l.id ?? '', name: l.name, pricing: l.pricing, quantity: l.quantity, unitPrice: l.price, total: l.total })),
      roomTotal: price.roomTotal, childFees: price.childFees, servicesTotal: price.servicesTotal, taxTotal: price.taxTotal, total: price.total,
      currency: 'USD', alreadyConfirmed: false,
    }

    // The hold becomes a desk booking: it keeps the room from now on, and the dashboard lists it.
    const db = localDb.load()
    let guest = db.guests.find((g) => g.email.toLowerCase() === email)
    if (!guest) {
      guest = { id: uid(), fullName: name, email, phone, tier: 'member', createdAt: new Date().toISOString(), registered: false } satisfies Guest
      db.guests.push(guest)
    }
    for (const r of rows) {
      db.bookings.push({
        id: uid(), reference: r.reference, roomId: r.roomId, guestId: guest.id, checkIn: r.checkIn, checkOut: r.checkOut, status: 'confirmed',
        total: price.total / rows.length, notes: ['Booked online, pay at the hotel', requests].filter(Boolean).join(' · '), createdAt: new Date().toISOString(),
      })
    }
    localDb.save(db)
    writeDemoHolds(readDemoHolds().map((h) => (h.group === group ? { ...h, released: true } : h)))
    writeDemoConfirmations([...readDemoConfirmations(), { group, userId: user?.id ?? null, data }])
    return data
  },

  async findBooking(reference, email) {
    const ref = reference.trim().toUpperCase()
    if (!/^RV-[0-9A-F]{8}$/.test(ref)) throw new ApiRequestError(400, 'Booking references look like RV-1A2B3C4D')
    const user = customerAuth.user
    if (!email?.trim() && !user) throw new ApiRequestError(400, 'Enter the email address the booking was made with')
    const found = readDemoConfirmations().find((c) => c.data.references.includes(ref)
      && ((email && c.data.guest.email === email.trim().toLowerCase()) || (!!user && c.userId === user.id)))
    if (!found) throw new ApiRequestError(404, 'No booking matches that reference and email')
    return latency(found.data)
  },

  async holdMinutes() { return demoHoldMinutes() },
  async setHoldMinutes(minutes) {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw new ApiRequestError(400, '"holdMinutes" must be a whole number from 1 to 60')
    setDemoHoldMinutes(minutes)
    return minutes
  },
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

type Numeric = number | string
/** Postgres numerics can arrive as strings; the UI works in numbers. */
function holdFromServer<T extends Hold>(h: T): T {
  const n = (v: Numeric) => Number(v)
  return {
    ...h, roomTotal: n(h.roomTotal), childFees: n(h.childFees), servicesTotal: n(h.servicesTotal), taxTotal: n(h.taxTotal), total: n(h.total),
    roomType: { ...h.roomType, basePrice: n(h.roomType.basePrice) },
  }
}

function confirmationFromServer(b: BookingConfirmation): BookingConfirmation {
  const n = (v: unknown) => Number(v)
  return {
    ...b, roomTotal: n(b.roomTotal), childFees: n(b.childFees), servicesTotal: n(b.servicesTotal), taxTotal: n(b.taxTotal), total: n(b.total),
    services: b.services.map((l) => ({ ...l, unitPrice: n(l.unitPrice), total: n(l.total) })),
  }
}

const clientQuery = () => `clientId=${encodeURIComponent(browserClientId())}`

const supabaseHolds: HoldApi = {
  async create(req) {
    const hold = await fetchAPI<Hold & { released: ReleasedHold[] }>('/holds', {
      method: 'POST', body: { ...req, clientId: browserClientId() }, token: await customerAuth.token(),
    })
    return holdFromServer(hold)
  },
  async get(group) {
    return holdFromServer(await fetchAPI<Hold>(`/holds/${group}?${clientQuery()}`, { token: await customerAuth.token() }))
  },
  async release(group) {
    return (await fetchAPI<{ released: ReleasedHold[] }>(`/holds/${group}?${clientQuery()}`, { method: 'DELETE', token: await customerAuth.token() })).released
  },
  async checkout(group, req) {
    // The browser id goes along even when signed in, so a hold made before signing in is found.
    return confirmationFromServer(await fetchAPI<BookingConfirmation>(`/holds/${group}/checkout`, {
      method: 'POST', body: { ...req, clientId: browserClientId() }, token: await customerAuth.token(),
    }))
  },
  async findBooking(reference, email) {
    const p = new URLSearchParams({ reference: reference.trim() })
    if (email?.trim()) p.set('email', email.trim())
    return confirmationFromServer(await fetchAPI<BookingConfirmation>(`/bookings/lookup?${p}`, { token: await customerAuth.token() }))
  },
  async holdMinutes() {
    return (await fetchAPI<{ holdMinutes: number }>('/config')).holdMinutes
  },
  async setHoldMinutes(minutes) {
    const token = await staffAuth.token()
    if (!token) throw new ApiRequestError(401, 'Your staff session has expired. Sign in again to change settings.')
    return (await fetchAPI<{ holdMinutes: number }>('/admin/config', { method: 'PATCH', body: { holdMinutes: minutes }, token })).holdMinutes
  },
}

export const holdApi: HoldApi = isSupabaseConfigured ? supabaseHolds : localHolds
