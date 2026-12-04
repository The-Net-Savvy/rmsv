import { isSupabaseConfigured, supabase } from './supabase'
import { makeSeedBookings, seedGuests, seedRooms } from './seed'
import type {
  Booking, BookingStatus, BookingWithRelations, Guest, NewBooking, NewGuest, NewRoom, Room,
} from './types'
import { nightsBetween, overlaps, uid } from './utils'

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
}

export class BookingConflictError extends Error {
  constructor() {
    super('Those dates overlap an existing booking for this room.')
  }
}

const assertNoConflict = (existing: Booking[], input: NewBooking) => {
  if (input.check_out <= input.check_in) throw new Error('Check-out must be after check-in.')
  const clash = existing.some(
    (b) => b.room_id === input.room_id && b.status !== 'cancelled' &&
      overlaps(b.check_in, b.check_out, input.check_in, input.check_out),
  )
  if (clash) throw new BookingConflictError()
}

const byCheckInDesc = (a: Booking, b: Booking) => b.check_in.localeCompare(a.check_in)

/* ---------------------------------------------------------------- local (browser) */

interface LocalDb { rooms: Room[]; guests: Guest[]; bookings: Booking[] }
const DB_KEY = 'roomsville:db:v1'

const freshDb = (): LocalDb => ({
  rooms: structuredClone(seedRooms),
  guests: structuredClone(seedGuests),
  bookings: makeSeedBookings(),
})

function load(): LocalDb {
  try {
    const raw = localStorage.getItem(DB_KEY)
    if (raw) return JSON.parse(raw) as LocalDb
  } catch { /* storage unavailable — fall through */ }
  const db = freshDb()
  save(db)
  return db
}
function save(db: LocalDb) {
  try { localStorage.setItem(DB_KEY, JSON.stringify(db)) } catch { /* ignore */ }
}
const latency = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 220))

const localApi: Api = {
  async listRooms() { return latency(load().rooms) },
  async getRoom(id) {
    const room = load().rooms.find((r) => r.id === id)
    if (!room) throw new Error('Room not found')
    return latency(room)
  },
  async createRoom(input) {
    const db = load()
    const room: Room = { ...input, id: uid(), created_at: new Date().toISOString() }
    db.rooms.push(room); save(db)
    return latency(room)
  },
  async updateRoom(id, patch) {
    const db = load()
    const room = db.rooms.find((r) => r.id === id)
    if (!room) throw new Error('Room not found')
    Object.assign(room, patch); save(db)
    return latency(room)
  },
  async listGuests() {
    return latency([...load().guests].sort((a, b) => a.full_name.localeCompare(b.full_name)))
  },
  async createGuest(input) {
    const db = load()
    if (db.guests.some((g) => g.email.toLowerCase() === input.email.toLowerCase()))
      throw new Error('A guest with that email already exists.')
    const guest: Guest = { ...input, id: uid(), created_at: new Date().toISOString() }
    db.guests.push(guest); save(db)
    return latency(guest)
  },
  async listBookings() {
    const db = load()
    const rows = db.bookings
      .map((b) => ({
        ...b,
        room: db.rooms.find((r) => r.id === b.room_id)!,
        guest: db.guests.find((g) => g.id === b.guest_id)!,
      }))
      .filter((b) => b.room && b.guest)
      .sort(byCheckInDesc)
    return latency(rows)
  },
  async createBooking(input) {
    const db = load()
    assertNoConflict(db.bookings, input)
    const room = db.rooms.find((r) => r.id === input.room_id)
    if (!room) throw new Error('Room not found')
    const booking: Booking = {
      id: uid(), ...input, notes: input.notes ?? null, status: 'confirmed',
      total: room.price * nightsBetween(input.check_in, input.check_out),
      created_at: new Date().toISOString(),
    }
    db.bookings.push(booking); save(db)
    return latency(booking)
  },
  async updateBookingStatus(id, status) {
    const db = load()
    const b = db.bookings.find((x) => x.id === id)
    if (!b) throw new Error('Booking not found')
    b.status = status; save(db)
    return latency(b)
  },
  async resetDemoData() { save(freshDb()) },
}

/* ---------------------------------------------------------------- supabase */

function must<T>(res: { data: T | null; error: { message: string; code?: string } | null }): T {
  if (res.error) {
    if (res.error.code === '23P01') throw new BookingConflictError() // exclusion_violation
    throw new Error(res.error.message)
  }
  return res.data as T
}

const sb = () => supabase!

const supabaseApi: Api = {
  async listRooms() { return must(await sb().from('rooms').select('*').order('created_at')) },
  async getRoom(id) { return must(await sb().from('rooms').select('*').eq('id', id).single()) },
  async createRoom(input) { return must(await sb().from('rooms').insert(input).select().single()) },
  async updateRoom(id, patch) { return must(await sb().from('rooms').update(patch).eq('id', id).select().single()) },
  async listGuests() { return must(await sb().from('guests').select('*').order('full_name')) },
  async createGuest(input) { return must(await sb().from('guests').insert(input).select().single()) },
  async listBookings() {
    return must(
      await sb().from('bookings').select('*, room:rooms(*), guest:guests(*)').order('check_in', { ascending: false }),
    ) as BookingWithRelations[]
  },
  async createBooking(input) {
    const existing = must(
      await sb().from('bookings').select('*').eq('room_id', input.room_id).neq('status', 'cancelled'),
    ) as Booking[]
    assertNoConflict(existing, input)
    const room = await supabaseApi.getRoom(input.room_id)
    const total = room.price * nightsBetween(input.check_in, input.check_out)
    return must(
      await sb().from('bookings').insert({ ...input, status: 'confirmed', total }).select().single(),
    )
  },
  async updateBookingStatus(id, status) {
    return must(await sb().from('bookings').update({ status }).eq('id', id).select().single())
  },
}

export const api: Api = isSupabaseConfigured ? supabaseApi : localApi
export const backendMode: 'supabase' | 'local' = isSupabaseConfigured ? 'supabase' : 'local'
