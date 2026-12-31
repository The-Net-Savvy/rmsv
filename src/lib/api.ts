import { logDemoStatus } from './demo-admin'
import { demoCatalog } from './content-api'
import { staffAuth } from './auth'
import { ApiRequestError, fetchAPI } from './http'
import { isSupabaseConfigured } from './supabase'
import { makeSeedBookings, seedGuests, seedRooms } from './seed'
import type {
  AdminBooking, AdminGuest, AdminRoom, Booking, BookingPage, BookingSearch, BookingStatus, BookingWithRelations, CurrencyAmount, DeskOverview,
  Guest, GuestPage, GuestSearch, NewBooking, NewGuest, NewRoom, Room, RoomCategory,
} from './types'
import { addDays, confirmDeadline, nightsBetween, overlaps, sumByCurrency, toISO, todayISO, uid } from './utils'

export interface Api {
  listRooms(): Promise<Room[]>
  getRoom(id: string): Promise<Room>
  createRoom(input: NewRoom): Promise<Room>
  updateRoom(id: string, patch: Partial<NewRoom>): Promise<Room>
  /** One page of guests, with their stays and spend. */
  searchGuests(q: GuestSearch): Promise<GuestPage>
  createGuest(input: NewGuest): Promise<Guest>
  /** One page of bookings, with the count on every tab. */
  searchBookings(q: BookingSearch): Promise<BookingPage>
  deskOverview(): Promise<DeskOverview>
  createBooking(input: NewBooking): Promise<Booking>
  updateBookingStatus(id: string, status: BookingStatus): Promise<Booking>
  resetDemoData?(): Promise<void>
  /** What this backend lets the dashboard do. With Supabase, editing arrives with the admin panel (Stage 14). */
  supports: { editRooms: boolean; addGuests: boolean; createBookings: boolean }
}

export class BookingConflictError extends Error {
  constructor() {
    super('Those dates overlap an existing booking for this room.')
  }
}

const assertNoConflict = (existing: Booking[], input: NewBooking) => {
  if (input.checkOut <= input.checkIn) throw new Error('Check-out must be after check-in.')
  const clash = existing.some(
    (b) => b.roomId === input.roomId && b.status !== 'cancelled' &&
      overlaps(b.checkIn, b.checkOut, input.checkIn, input.checkOut),
  )
  if (clash) throw new BookingConflictError()
}

/* ---------------------------------------------------------------- local (browser) */

interface LocalDb { rooms: Room[]; guests: Guest[]; bookings: Booking[] }
const DB_KEY = 'roomsville:db:v2'
try { localStorage.removeItem('roomsville:db:v1') } catch { /* v1 used snake_case fields */ }

const freshDb = (): LocalDb => ({
  rooms: structuredClone(seedRooms),
  guests: structuredClone(seedGuests),
  bookings: makeSeedBookings(),
})

function load(): LocalDb {
  try {
    const raw = localStorage.getItem(DB_KEY)
    if (raw) {
      const db = JSON.parse(raw) as LocalDb
      // Demo data saved before Stage 10 has no naira rooms: add the seed rooms it is missing.
      const missing = seedRooms.filter((s) => !db.rooms.some((r) => r.id === s.id))
      if (missing.length) {
        db.rooms.push(...structuredClone(missing))
        // The demo shortlets come with bookings (older missing rooms never did).
        const shortlets = new Set(missing.filter((r) => r.bedrooms != null).map((r) => r.id))
        db.bookings.push(...makeSeedBookings().filter((b) => shortlets.has(b.roomId) && db.guests.some((g) => g.id === b.guestId)))
        save(db)
      }
      return db
    }
  } catch { /* storage unavailable — fall through */ }
  const db = freshDb()
  save(db)
  return db
}
function save(db: LocalDb) {
  try { localStorage.setItem(DB_KEY, JSON.stringify(db)) } catch { /* ignore */ }
}
/** The content model's demo backend reads and writes the same rooms (their photos live in `gallery`). */
export const localDb = { load, save }
export const latency = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 220))

/**
 * The rooms this demo session may see: all of them for the demo manager, the demo host's own for the host (RLS does this
 * with Supabase).
 */
export function demoMyRooms(): Room[] {
  const mine = staffAuth.user?.hotelIds
  const { rooms } = load()
  if (!mine) return rooms
  const places = new Set(demoCatalog().hotels.filter((h) => mine.includes(h.id)).flatMap((h) => h.locations))
  return rooms.filter((r) => places.has(r.location))
}

/** Every demo booking with its room and guest, and what the desk lists need from them (mirrors app.desk_bookings). */
function demoDesk() {
  const db = load()
  const rooms = demoMyRooms()
  return db.bookings
    .map((b) => ({ ...b, room: rooms.find((r) => r.id === b.roomId)!, guest: db.guests.find((g) => g.id === b.guestId)! }))
    .filter((b) => b.room && b.guest)
}
const demoHotel = (b: BookingWithRelations) => b.room.hotelName ?? b.room.location
const amounts = (rows: BookingWithRelations[]) => sumByCurrency(rows.map((b) => ({ amount: Number(b.total), currency: b.currency })))
/** The asked page of a list; past the end it is the last page, as in Postgres. */
function pageOf<T>(rows: T[], page = 1, pageSize = 20) {
  const current = Math.min(Math.max(page, 1), Math.max(1, Math.ceil(rows.length / pageSize)))
  return { items: rows.slice((current - 1) * pageSize, current * pageSize), total: rows.length, page: current, pageSize }
}

const localApi: Api = {
  async listRooms() { return latency(demoMyRooms()) },
  async getRoom(id) {
    const room = load().rooms.find((r) => r.id === id)
    if (!room) throw new Error('Room not found')
    return latency(room)
  },
  async createRoom(input) {
    const db = load()
    const room: Room = { ...input, id: uid(), createdAt: new Date().toISOString() }
    db.rooms.push(room); save(db)
    return latency(room)
  },
  async updateRoom(id, patch) {
    const db = load()
    const room = db.rooms.find((r) => r.id === id)
    if (!room) throw new Error('Room not found')
    if (patch.reopensOn && patch.reopensOn <= todayISO()) throw new Error('The reopen date must be after today.')
    Object.assign(room, patch)
    if (room.status === 'available') room.reopensOn = null
    save(db)
    return latency(room)
  },
  async searchGuests({ q = '', page, pageSize }) {
    const desk = demoDesk()
    const kept = desk.filter((b) => b.status !== 'cancelled')
    // As with RLS: a host sees only the guests who booked with them.
    const guests = staffAuth.user?.hotelIds ? load().guests.filter((g) => desk.some((b) => b.guestId === g.id)) : load().guests
    const needle = q.trim().toLowerCase()
    const found = pageOf(guests.filter((g) => `${g.fullName} ${g.email}`.toLowerCase().includes(needle))
      .sort((a, b) => a.fullName.localeCompare(b.fullName)), page, pageSize)
    return latency({
      ...found,
      items: found.items.map((g) => {
        const mine = kept.filter((b) => b.guestId === g.id)
        return { ...g, stays: mine.length, lastStay: mine.map((b) => b.checkIn).sort().at(-1) ?? null, spent: amounts(mine) }
      }),
      summary: {
        guests: guests.length, superstars: guests.filter((g) => g.tier === 'superstar').length,
        inHouse: desk.filter((b) => b.status === 'checked_in').length, lifetime: amounts(kept),
      },
    })
  },
  async createGuest(input) {
    const db = load()
    if (db.guests.some((g) => g.email.toLowerCase() === input.email.toLowerCase()))
      throw new Error('A guest with that email already exists.')
    const guest: Guest = { ...input, id: uid(), createdAt: new Date().toISOString() }
    db.guests.push(guest); save(db)
    return latency(guest)
  },
  async searchBookings({ filter = 'all', q = '', hotelId, roomId, from, to, page, pageSize }) {
    await import('./hold').then((m) => m.demoReleaseUnconfirmed())
    const today = todayISO()
    const desk = demoDesk()
    const needle = q.trim().toLowerCase()
    const is = {
      all: () => true,
      to_confirm: (b: Booking) => b.status === 'pending' && b.checkOut >= today,
      upcoming: (b: Booking) => (b.status === 'pending' || b.status === 'confirmed') && b.checkOut >= today,
      scheduled: (b: Booking) => b.status !== 'cancelled' && b.checkOut >= today,
      in_house: (b: Booking) => b.status === 'checked_in',
      past: (b: Booking) => b.status === 'checked_out',
      cancelled: (b: Booking) => b.status === 'cancelled',
    }
    const hits = desk.filter((b) => (!hotelId || demoHotel(b) === hotelId) && (!roomId || b.roomId === roomId)
      && (!needle || [b.reference, b.guest.fullName, b.guest.email, b.room.name].some((v) => v?.toLowerCase().includes(needle)))
      && (!from || b.checkOut > from) && (!to || b.checkIn <= to))
    const count = (f: keyof typeof is) => hits.filter(is[f]).length
    const soonestFirst = filter === 'upcoming' || filter === 'scheduled' || filter === 'to_confirm'
    return latency({
      ...pageOf(hits.filter(is[filter]).sort((a, b) => (soonestFirst ? a.checkIn.localeCompare(b.checkIn) : b.checkIn.localeCompare(a.checkIn))
        || b.createdAt.localeCompare(a.createdAt)), page, pageSize),
      counts: { all: hits.length, toConfirm: count('to_confirm'), upcoming: count('upcoming'), inHouse: count('in_house'), past: count('past'), cancelled: count('cancelled') },
      booked: amounts(hits.filter((b) => is.upcoming(b) || is.in_house(b))),
      hotels: [...new Set(desk.map(demoHotel))].sort().map((name) => ({ id: name, name })),
    })
  },
  async deskOverview() {
    const today = todayISO()
    const desk = demoDesk()
    const arriving = desk.filter((b) => b.checkIn === today && (b.status === 'pending' || b.status === 'confirmed'))
    const departing = desk.filter((b) => b.checkOut === today && b.status === 'checked_in')
    const open = desk.filter((b) => b.status !== 'cancelled' && b.status !== 'checked_out')
    return latency({
      inHouse: desk.filter((b) => b.status === 'checked_in').length, arrivals: arriving.length, departures: departing.length,
      arriving: arriving.slice(0, 40), departing: departing.slice(0, 40),
      recent: [...desk].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5),
      month: amounts(desk.filter((b) => b.status !== 'cancelled' && b.checkIn.startsWith(today.slice(0, 7)))),
      occupancy: Array.from({ length: 14 }, (_, i) => {
        const date = toISO(addDays(new Date(), i))
        return { date, rooms: new Set(open.filter((b) => b.checkIn <= date && date < b.checkOut).map((b) => b.roomId)).size }
      }),
    })
  },
  async createBooking(input) {
    const db = load()
    assertNoConflict(db.bookings, input)
    const room = db.rooms.find((r) => r.id === input.roomId)
    if (!room) throw new Error('Room not found')
    const booking: Booking = {
      id: uid(), ...input, notes: input.notes ?? null, status: 'confirmed',
      total: room.price * nightsBetween(input.checkIn, input.checkOut), currency: room.currency ?? 'USD',
      paymentStatus: 'unpaid', paymentMethod: 'pay_at_hotel',
      createdAt: new Date().toISOString(),
    }
    db.bookings.push(booking); save(db)
    logDemoStatus(booking.id, null, 'confirmed', 'staff', staffAuth.user?.name ?? 'Demo Manager')
    return latency(booking)
  },
  async updateBookingStatus(id, status) {
    const db = load()
    const b = db.bookings.find((x) => x.id === id)
    if (!b) throw new Error('Booking not found')
    if (b.status === 'cancelled' && status !== 'cancelled' && b.paymentStatus?.includes('refunded')) {
      throw new Error(`Booking ${b.reference} was refunded when it was cancelled, so it can't be reopened: make a new booking`)
    }
    // As in the database: cancelling a paid online booking at the desk refunds it in full (simulated here).
    if (status === 'cancelled' && b.status !== 'cancelled' && b.paymentMethod === 'online' && b.paymentStatus === 'paid') b.paymentStatus = 'refunded'
    const cancelling = status === 'cancelled' && b.status !== 'cancelled'
    const confirming = (status === 'confirmed' || status === 'checked_in') && b.status === 'pending'
    const before = b.status
    logDemoStatus(b.id, b.status, status, 'staff', staffAuth.user?.name ?? 'Demo Manager')
    b.status = status
    // A released request put back to pending waits again, with a new deadline (as stamp_cancellation does).
    if (status === 'pending' && before === 'cancelled' && b.confirmBy) b.confirmBy = confirmDeadline(b.checkIn)
    save(db)
    // Online bookings: the guest and staff are notified, as the bookings trigger does (Stage 13).
    if (cancelling && b.reference) await import('./hold').then((m) => m.demoDeskCancelled(b.reference!))
    // A waiting booking confirmed at the desk: the guest's page turns confirmed and they are told.
    if (confirming && b.reference) await import('./hold').then((m) => m.demoDeskConfirmed(b.reference!))
    // Every other move: the guest sees the new status (Stage 18: desk changes reach the guest).
    else if (!cancelling && b.reference && before !== status) await import('./hold').then((m) => m.demoDeskStatusChanged(b.reference!, status))
    return latency(b)
  },
  async resetDemoData() { save(freshDb()) },
  supports: { editRooms: true, addGuests: true, createBookings: true },
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

/** Every dashboard call runs as the signed-in staff member, so RLS scopes it to their hotels. */
async function staffToken() {
  const token = await staffAuth.token()
  if (!token) throw new ApiRequestError(401, 'Your staff session has expired. Sign in again.')
  return token
}
export { staffToken }
const staffGet = async <T,>(path: string) => fetchAPI<T>(path, { token: await staffToken() })
const staffSearch = async <T,>(path: string, body: unknown) => fetchAPI<T>(path, { method: 'POST', readOnly: true, body, token: await staffToken() })
const staffPatch = async <T,>(path: string, body: unknown) => fetchAPI<T>(path, { method: 'PATCH', body, token: await staffToken() })

const demoOnly = (what: string) =>
  new Error(`${what} is only available in demo mode for now. With Supabase it arrives with the admin panel (Stage 14).`)

/** The dashboard's room card describes a physical room through its room type and hotel. */
function categoryOf(typeName: string): RoomCategory {
  const n = typeName.toLowerCase()
  if (n.includes('villa')) return 'villa'
  if (n.includes('suite')) return 'suite'
  if (n.includes('deluxe') || n.includes('premium') || n.includes('loft')) return 'deluxe'
  return 'standard'
}

export function toRoom(r: AdminRoom): Room {
  const t = r.roomType
  return {
    id: r.id,
    name: `${t.name} · ${r.roomNumber}`,
    location: `${r.hotel.name}, ${r.hotel.city}`,
    category: categoryOf(t.name),
    price: Number(t.basePrice),
    currency: r.hotel.currency,
    rating: Number(r.hotel.rating ?? r.hotel.starRating ?? 0),
    capacity: t.maxAdults + t.maxChildren,
    image: t.images[0] ?? r.hotel.coverImage ?? '',
    gallery: t.images.length ? t.images : r.hotel.coverImage ? [r.hotel.coverImage] : [],
    description: t.description,
    facilities: t.amenities,
    status: r.status,
    reopensOn: r.reopensOn,
    hotelName: r.hotel.name,
    roomNumber: r.roomNumber,
    roomTypeId: t.id,
    hotelId: r.hotel.id,
    floor: r.floor,
    isActive: r.isActive && t.isActive !== false,
    isSample: !!r.isSample,
    beds: t.beds,
    bedrooms: t.bedrooms ?? null,
    bathrooms: t.bathrooms ?? null,
    checkInTime: r.hotel.settings?.checkInTime ?? null,
    checkOutTime: r.hotel.settings?.checkOutTime ?? null,
    createdAt: r.createdAt,
  }
}

const toGuest = (g: AdminGuest): Guest => ({
  id: g.id, fullName: g.fullName, email: g.email, phone: g.phone, tier: g.tier, createdAt: g.createdAt, registered: g.registered,
  addressLine: g.addressLine ?? null, city: g.city ?? null, state: g.state ?? null, postalCode: g.postalCode ?? null, country: g.country ?? null,
})

export function toBooking(b: AdminBooking): BookingWithRelations {
  return {
    id: b.id, reference: b.reference, roomId: b.roomId, guestId: b.guestId, checkIn: b.checkIn, checkOut: b.checkOut,
    status: b.status, total: Number(b.total), currency: b.currency, paymentStatus: b.paymentStatus, paymentMethod: b.paymentMethod,
    notes: b.notes, createdAt: b.createdAt,
    room: toRoom(b.room), guest: toGuest(b.guest),
  }
}

const supabaseApi: Api = {
  async listRooms() { return (await staffGet<{ items: AdminRoom[] }>('/admin/rooms')).items.map(toRoom) },
  async getRoom(id) { return toRoom(await staffGet<AdminRoom>(`/admin/rooms/${id}`)) },
  async createRoom() { throw demoOnly('Adding rooms') },
  async updateRoom(id, patch) {
    const fields = Object.keys(patch)
    if (!fields.includes('status') || fields.some((f) => f !== 'status' && f !== 'reopensOn')) throw demoOnly('Editing room details')
    return toRoom(await staffPatch<AdminRoom>(`/admin/rooms/${id}`, { status: patch.status, reopensOn: patch.reopensOn ?? null }))
  },
  async searchGuests(q) {
    const r = await staffSearch<Omit<GuestPage, 'items'> & { items: (AdminGuest & { stays: number; lastStay: string | null; spent: CurrencyAmount[] })[] }>('/admin/guests/search', q)
    return { ...r, items: r.items.map((g) => ({ ...toGuest(g), stays: g.stays, lastStay: g.lastStay, spent: g.spent })) }
  },
  async createGuest() { throw demoOnly('Adding guests') },
  // "today" is the desk's own date, not the server's.
  async searchBookings(q) {
    const r = await staffSearch<Omit<BookingPage, 'items'> & { items: AdminBooking[] }>('/admin/bookings/search', { ...q, today: todayISO() })
    return { ...r, items: r.items.map(toBooking) }
  },
  async deskOverview() {
    type Raw = Omit<DeskOverview, 'arriving' | 'departing' | 'recent'> & Record<'arriving' | 'departing' | 'recent', AdminBooking[]>
    const r = await staffGet<Raw>(`/admin/overview?today=${todayISO()}`)
    return { ...r, arriving: r.arriving.map(toBooking), departing: r.departing.map(toBooking), recent: r.recent.map(toBooking) }
  },
  async createBooking() { throw demoOnly('Creating bookings from the dashboard') },
  async updateBookingStatus(id, status) { return toBooking(await staffPatch<AdminBooking>(`/admin/bookings/${id}`, { status })) },
  supports: { editRooms: false, addGuests: false, createBookings: false },
}

export const api: Api = isSupabaseConfigured ? supabaseApi : localApi
export const backendMode: 'supabase' | 'local' = isSupabaseConfigured ? 'supabase' : 'local'
