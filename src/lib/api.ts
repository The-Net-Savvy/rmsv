import { logDemoStatus } from './demo-admin'
import { staffAuth } from './auth'
import { ApiRequestError, fetchAPI } from './http'
import { isSupabaseConfigured } from './supabase'
import { makeSeedBookings, seedGuests, seedRooms } from './seed'
import type {
  AdminBooking, AdminGuest, AdminRoom, Booking, BookingStatus, BookingWithRelations, Guest, NewBooking, NewGuest, NewRoom,
  Room, RoomCategory,
} from './types'
import { nightsBetween, overlaps, todayISO, uid } from './utils'

export interface Api {
  listRooms(): Promise<Room[]>
  getRoom(id: string): Promise<Room>
  createRoom(input: NewRoom): Promise<Room>
  updateRoom(id: string, patch: Partial<NewRoom>): Promise<Room>
  listGuests(): Promise<Guest[]>
  createGuest(input: NewGuest): Promise<Guest>
  listBookings(): Promise<BookingWithRelations[]>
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

const byCheckInDesc = (a: Booking, b: Booking) => b.checkIn.localeCompare(a.checkIn)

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
      if (missing.length) { db.rooms.push(...structuredClone(missing)); save(db) }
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

const localApi: Api = {
  async listRooms() { return latency(load().rooms) },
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
  async listGuests() {
    return latency([...load().guests].sort((a, b) => a.fullName.localeCompare(b.fullName)))
  },
  async createGuest(input) {
    const db = load()
    if (db.guests.some((g) => g.email.toLowerCase() === input.email.toLowerCase()))
      throw new Error('A guest with that email already exists.')
    const guest: Guest = { ...input, id: uid(), createdAt: new Date().toISOString() }
    db.guests.push(guest); save(db)
    return latency(guest)
  },
  async listBookings() {
    const db = load()
    const rows = db.bookings
      .map((b) => ({
        ...b,
        room: db.rooms.find((r) => r.id === b.roomId)!,
        guest: db.guests.find((g) => g.id === b.guestId)!,
      }))
      .filter((b) => b.room && b.guest)
      .sort(byCheckInDesc)
    return latency(rows)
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
    logDemoStatus(b.id, b.status, status, 'staff', staffAuth.user?.name ?? 'Demo Manager')
    b.status = status; save(db)
    // Online bookings: the guest and staff are notified, as the bookings trigger does (Stage 13).
    if (cancelling && b.reference) await import('./hold').then((m) => m.demoDeskCancelled(b.reference!))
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
  async listGuests() { return (await staffGet<{ items: AdminGuest[] }>('/admin/guests')).items.map(toGuest) },
  async createGuest() { throw demoOnly('Adding guests') },
  async listBookings() { return (await staffGet<{ items: AdminBooking[] }>('/admin/bookings')).items.map(toBooking) },
  async createBooking() { throw demoOnly('Creating bookings from the dashboard') },
  async updateBookingStatus(id, status) { return toBooking(await staffPatch<AdminBooking>(`/admin/bookings/${id}`, { status })) },
  supports: { editRooms: false, addGuests: false, createBookings: false },
}

export const api: Api = isSupabaseConfigured ? supabaseApi : localApi
export const backendMode: 'supabase' | 'local' = isSupabaseConfigured ? 'supabase' : 'local'
