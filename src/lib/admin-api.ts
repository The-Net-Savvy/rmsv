/**
 * Admin operations (Stage 14a): booking details with money and history, desk bookings and payments,
 * per-room calendars and blocks, room types and units, and guest edits. Same pattern as `api.ts`:
 * one interface, a localStorage backend for demo mode and the Edge Function for Supabase.
 */
import { localDb, latency, staffToken, toRoom } from './api'
import { staffAuth } from './auth'
import { demoCatalog } from './content-api'
import {
  addDemoDeskPayment, demoCalendar, demoRoomBlocked, demoRoomTakenElsewhere, logDemoStatus, readDemoBlocks, readDemoDeskPayments, readDemoLog, writeDemoBlocks,
} from './demo-admin'
import { demoRoomHeld } from './demo-holds'
import { demoNotifyGuest, demoNotifyStaff, stayLabel } from './demo-notifications'
import { logDemoEmail } from './hold'
import { ApiRequestError, fetchAPI } from './http'
import { publicApi } from './public-api'
import { PLAN_LIMITS, PLAN_NAME } from './plans'
import { isSupabaseConfigured } from './supabase'
import type {
  AdminRoom, BookingDetail, ContentRoomType, DeskBookingInput, DeskPaymentMethod, Guest, GuestPatch, LedgerEntry, Room, RoomBlock,
  RoomCalendar, RoomNight, RoomTypeInput, StatusLogEntry, UnitInput, UnitPatch,
} from './types'
import { addDays, nightsBetween, overlaps, parseISO, toISO, todayISO, uid } from './utils'

export interface AdminOpsApi {
  bookingDetail(id: string): Promise<BookingDetail>
  createBooking(input: DeskBookingInput): Promise<BookingDetail>
  recordPayment(bookingId: string, amount: number, method: DeskPaymentMethod): Promise<BookingDetail>
  roomCalendar(roomId: string, from: string, to: string): Promise<RoomCalendar>
  addBlock(roomId: string, input: { startsOn: string; endsOn: string; reason: string }): Promise<RoomBlock>
  removeBlock(id: string): Promise<void>
  createRoomType(hotelId: string, input: RoomTypeInput): Promise<ContentRoomType>
  updateRoomType(id: string, patch: Partial<RoomTypeInput>): Promise<ContentRoomType>
  addUnit(roomTypeId: string, input: UnitInput): Promise<Room>
  updateUnit(roomId: string, patch: UnitPatch): Promise<Room>
  updateGuest(id: string, patch: GuestPatch): Promise<Guest>
}

export const PAYMENT_METHOD_LABEL: Record<DeskPaymentMethod, string> = { cash: 'Cash', card: 'Card at the desk', transfer: 'Bank transfer' }

/* ---------------------------------------------------------------- demo (browser) */

const problem = (status: number, message: string) => new ApiRequestError(status, message)
const staffName = () => staffAuth.user?.name ?? 'Demo Manager'
const round2 = (n: number) => Math.round(n * 100) / 100

export function demoHotelOf(room: Room) {
  return demoCatalog().hotels.find((h) => h.locations.includes(room.location)) ?? null
}

/** Demo rooms are room types with one unit each: the same rule as public-api's demoRoomFree, plus blocks. */
function demoNightState(room: Room, night: string, next: string): RoomNight {
  const b = localDb.load().bookings.find((x) => x.roomId === room.id && x.status !== 'cancelled' && overlaps(x.checkIn, x.checkOut, night, next))
  if (b) {
    const guest = localDb.load().guests.find((g) => g.id === b.guestId)
    return { date: night, state: 'booked', reference: b.reference, bookingId: b.id, guestName: guest?.fullName ?? null }
  }
  if (demoRoomHeld(room.id, night, next)) return { date: night, state: 'held' }
  const block = readDemoBlocks(room.id).find((k) => k.startsOn <= night && night < k.endsOn)
  if (block) return { date: night, state: 'blocked', blockId: block.id, reason: block.reason }
  const cal = demoCalendar(room.id)
  const outside = cal.events.find((e) => e.startsOn <= night && night < e.endsOn)
  if (outside) return { date: night, state: 'external', reason: cal.feeds.find((f) => f.id === outside.feedId)?.name ?? '' }
  if (room.status === 'maintenance' && (!room.reopensOn || night < room.reopensOn)) return { date: night, state: 'maintenance' }
  return { date: night, state: room.isActive === false ? 'off' : 'free' }
}

function demoDetail(id: string): BookingDetail {
  const db = localDb.load()
  const b = db.bookings.find((x) => x.id === id)
  if (!b) throw problem(404, 'Booking not found')
  const room = db.rooms.find((r) => r.id === b.roomId)
  const guest = db.guests.find((g) => g.id === b.guestId)
  if (!room || !guest) throw problem(404, 'Booking not found')
  const currency = b.currency ?? room.currency ?? 'USD'
  const payments: LedgerEntry[] = []
  // Paid online in demo mode: the simulated payment (and its refund, if cancelled).
  if (b.paymentMethod === 'online' && (b.paymentStatus === 'paid' || b.paymentStatus === 'refunded')) {
    payments.push({ id: `${b.id}~online`, kind: 'payment', amount: Number(b.total), currency, provider: 'simulated', method: null, recordedByName: null, createdAt: b.createdAt })
    if (b.paymentStatus === 'refunded') {
      payments.push({ id: `${b.id}~refund`, kind: 'refund', amount: -Number(b.total), currency, provider: 'simulated', method: null, recordedByName: null, createdAt: b.createdAt })
    }
  }
  for (const p of readDemoDeskPayments(b.id)) {
    payments.push({ id: p.id, kind: 'payment', amount: p.amount, currency: p.currency, provider: 'desk', method: p.method, recordedByName: p.recordedByName, createdAt: p.createdAt })
  }
  const paid = round2(payments.reduce((s, p) => s + p.amount, 0))
  const logged: StatusLogEntry[] = readDemoLog(b.id)
  // Bookings from before the log existed (the demo seed) get one line: when they were made.
  const history = logged.length ? logged
    : [{ id: `${b.id}~made`, fromStatus: null, toStatus: 'confirmed' as const, actorKind: 'system' as const, actorName: null, createdAt: b.createdAt }]
  const live = b.status !== 'cancelled' && b.status !== 'pending'
  return {
    // Desk bookings keep the parts they were quoted; older demo bookings only know their total.
    ...b, room, guest, currency, adults: b.priceParts?.adults, children: b.priceParts?.childAges.length, childAges: b.priceParts?.childAges ?? [],
    nightlyRate: b.priceParts?.nightlyRate ?? null, roomTotal: b.priceParts?.roomTotal ?? null, childFees: b.priceParts?.childFees ?? null,
    servicesTotal: b.priceParts?.servicesTotal ?? null, taxTotal: b.priceParts?.taxTotal ?? null,
    services: [], payments, refunds: [], history, paid, owed: live ? Math.max(0, round2(Number(b.total) - paid)) : 0,
  }
}

/** As app.limit_units: a shortlet plan covers so many switched-on units. */
function demoUnitPlace(organizationId: string | undefined) {
  const org = staffAuth.user?.role === 'main_admin' ? undefined : staffAuth.user?.organizations?.find((o) => o.id === organizationId)
  const plan = org?.subscription === 'active' && org.plan && org.plan !== 'enterprise' ? org.plan : null
  const limit = plan ? PLAN_LIMITS[plan].units : undefined
  if (!plan || limit === undefined) return
  const places = new Set(demoCatalog().hotels.filter((h) => h.organizationId === organizationId).flatMap((h) => h.locations))
  if (localDb.load().rooms.filter((r) => places.has(r.location) && r.isActive !== false).length >= limit) {
    throw problem(409, `The ${PLAN_NAME[plan]} plan covers ${limit} unit${limit === 1 ? '' : 's'}: choose a bigger plan on Billing to add more`)
  }
}

function checkDeskStay(input: DeskBookingInput) {
  if (!input.checkIn || !input.checkOut || input.checkOut <= input.checkIn) throw problem(400, 'Check-out must be after check-in')
  if (input.checkIn < todayISO()) throw problem(400, "Check-in can't be in the past")
  if (nightsBetween(input.checkIn, input.checkOut) > 60) throw problem(400, 'A desk booking can be at most 60 nights')
  if (!input.guestName.trim()) throw problem(400, "The guest's name is required")
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.guestEmail.trim())) throw problem(400, "The guest's email address is not valid")
}

const localAdmin: AdminOpsApi = {
  async bookingDetail(id) { return latency(demoDetail(id)) },

  async createBooking(input) {
    checkDeskStay(input)
    const db = localDb.load()
    const room = db.rooms.find((r) => r.id === input.roomId)
    if (!room) throw problem(404, 'Room not found')
    const label = room.roomNumber ? `Room ${room.roomNumber}` : room.name
    if (room.isActive === false) throw problem(409, `${label} is switched off: switch it on before booking it`)
    if (room.status === 'maintenance' && (!room.reopensOn || room.reopensOn > input.checkIn)) {
      throw problem(409, `${label} is under maintenance${room.reopensOn ? ` until ${room.reopensOn}` : ''}`)
    }
    if (input.adults < 1 || input.adults > room.capacity) throw problem(400, `${label} takes 1 to ${room.capacity} adults`)
    const free = !db.bookings.some((b) => b.roomId === room.id && b.status !== 'cancelled' && overlaps(b.checkIn, b.checkOut, input.checkIn, input.checkOut))
      && !demoRoomHeld(room.id, input.checkIn, input.checkOut) && !demoRoomBlocked(room.id, input.checkIn, input.checkOut) && !demoRoomTakenElsewhere(room.id, input.checkIn, input.checkOut)
    if (!free) throw problem(409, `${label} is not free for every night of that stay`)
    // The same price the public site quotes for this room (pricing.ts mirrors Postgres).
    const quote = await publicApi.quote({ roomTypeId: room.id, checkIn: input.checkIn, checkOut: input.checkOut, rooms: 1, adults: input.adults, childAges: input.childAges, services: [] })
      .catch(() => null)
    const email = input.guestEmail.trim().toLowerCase()
    let guest = db.guests.find((g) => g.email.toLowerCase() === email)
    if (!guest) {
      guest = { id: uid(), fullName: input.guestName.trim(), email, phone: input.guestPhone?.trim() || null, tier: 'member', createdAt: new Date().toISOString(), registered: false }
      db.guests.push(guest)
    }
    const reference = `RV-${uid().replace(/-/g, '').slice(0, 8).toUpperCase()}`
    const booking = {
      id: uid(), reference, roomId: room.id, guestId: guest.id, checkIn: input.checkIn, checkOut: input.checkOut, status: 'confirmed' as const,
      total: quote?.total ?? room.price * nightsBetween(input.checkIn, input.checkOut), currency: quote?.currency ?? room.currency ?? 'USD',
      paymentStatus: 'unpaid' as const, paymentMethod: 'pay_at_hotel' as const,
      priceParts: quote ? { nightlyRate: quote.nightlyRate, roomTotal: quote.roomTotal, childFees: quote.childFees, servicesTotal: quote.servicesTotal,
        taxTotal: quote.taxTotal, adults: input.adults, childAges: input.childAges } : undefined,
      notes: ['Booked at the desk', input.specialRequests?.trim()].filter(Boolean).join(' · '), createdAt: new Date().toISOString(),
    }
    db.bookings.push(booking)
    localDb.save(db)
    logDemoStatus(booking.id, null, 'confirmed', 'staff', staffName())
    const hotel = demoHotelOf(room)
    const stay = stayLabel(booking.checkIn, booking.checkOut)
    const ev = { kind: 'booking_confirmed' as const, hotelId: hotel?.id ?? null, bookingReference: reference, source: 'db:bookings.confirmed', dedupeKey: `booking_confirmed:${booking.id}` }
    demoNotifyStaff({ ...ev, title: 'New booking', link: '/dashboard/bookings',
      body: `${guest.fullName} booked 1 room at ${hotel?.name ?? room.location}, ${stay} (${reference}, pay at the property).` })
    if (input.userId) demoNotifyGuest(input.userId, { ...ev, title: 'Booking confirmed', body: `${hotel?.name ?? room.location}, ${stay} (${reference}).`, link: '/account/bookings' })
    logDemoEmail(email, `Booking confirmed: ${reference} at ${hotel?.name ?? room.location}`, [
      `Hi ${guest.fullName},`, `Your stay at ${hotel?.name ?? room.location} is confirmed.`, `Reference: ${reference}`,
      `Total ${booking.total} ${booking.currency}, paid at the property.`,
    ], { kind: 'booking_confirmed', bookingReference: reference, hotel: { id: hotel?.id ?? '', slug: hotel?.slug ?? '', name: hotel?.name ?? room.location } })
    return latency(demoDetail(booking.id))
  },

  async recordPayment(bookingId, amount, method) {
    const detail = demoDetail(bookingId)
    if (!['cash', 'card', 'transfer'].includes(method)) throw problem(400, 'The payment method must be cash, card or transfer')
    if (detail.status === 'cancelled' || detail.status === 'pending') throw problem(409, `Booking ${detail.reference} is ${detail.status}, so no payment can be recorded`)
    if (detail.paymentMethod === 'online') throw problem(409, `Booking ${detail.reference} was paid online`)
    if (!(amount > 0) || round2(amount) !== amount) throw problem(400, 'The amount must be more than 0, with at most 2 decimals')
    if (detail.owed <= 0) throw problem(409, `Booking ${detail.reference} is already paid in full`)
    if (amount > detail.owed) throw problem(400, `That is more than the ${detail.owed} ${detail.currency} still owed on booking ${detail.reference}`)
    addDemoDeskPayment({ bookingId, amount, currency: detail.currency ?? 'USD', method, recordedByName: staffName() })
    if (amount === detail.owed) {
      const db = localDb.load()
      const b = db.bookings.find((x) => x.id === bookingId)
      if (b) { b.paymentStatus = 'paid'; localDb.save(db) }
    }
    return latency(demoDetail(bookingId))
  },

  async roomCalendar(roomId, from, to) {
    const room = localDb.load().rooms.find((r) => r.id === roomId)
    if (!room) throw problem(404, 'Room not found')
    const nights: RoomNight[] = []
    for (let d = parseISO(from); toISO(d) < to; d = addDays(d, 1)) nights.push(demoNightState(room, toISO(d), toISO(addDays(d, 1))))
    const blocks = readDemoBlocks(roomId).filter((b) => b.endsOn > todayISO()).map(({ roomId: _r, ...b }) => b).sort((a, b) => a.startsOn.localeCompare(b.startsOn))
    return latency({ from, to, nights, blocks })
  },

  async addBlock(roomId, input) {
    if (input.endsOn <= input.startsOn) throw problem(400, 'The block must end after it starts')
    if (input.endsOn <= todayISO()) throw problem(400, 'The block is already over: pick nights from today on')
    const db = localDb.load()
    if (!db.rooms.some((r) => r.id === roomId)) throw problem(404, 'Room not found')
    const clash = db.bookings.find((b) => b.roomId === roomId && b.status !== 'cancelled' && overlaps(b.checkIn, b.checkOut, input.startsOn, input.endsOn))
    if (clash) throw problem(409, `Booking ${clash.reference ?? ''} already has this room on some of those nights: move or cancel it first`.replace('  ', ' '))
    if (demoRoomHeld(roomId, input.startsOn, input.endsOn)) throw problem(409, 'A guest is holding this room on some of those nights')
    if (demoRoomBlocked(roomId, input.startsOn, input.endsOn)) throw problem(409, 'Those nights overlap another block on this room')
    const block = { id: uid(), roomId, startsOn: input.startsOn, endsOn: input.endsOn, reason: input.reason.trim(), createdAt: new Date().toISOString() }
    writeDemoBlocks([...readDemoBlocks(), block])
    const { roomId: _r, ...out } = block
    return latency(out)
  },

  async removeBlock(id) {
    const all = readDemoBlocks()
    if (!all.some((b) => b.id === id)) throw problem(404, 'Block not found (it may already have been removed)')
    writeDemoBlocks(all.filter((b) => b.id !== id))
    return latency(undefined)
  },

  // Demo rooms are room types with one unit each: a new type is a new dashboard room at the property.
  async createRoomType(hotelId, input) {
    const hotel = demoCatalog().hotels.find((h) => h.id === hotelId)
    if (!hotel) throw problem(404, 'Hotel not found')
    const db = localDb.load()
    demoUnitPlace(hotel.organizationId)
    const used = new Set(db.rooms.filter((r) => hotel.locations.includes(r.location)).map((r) => r.roomNumber))
    const prefix = hotel.propertyType === 'shortlet' ? 'Unit ' : ''
    let n = prefix ? 1 : 101
    while (used.has(`${prefix}${n}`)) n++
    const room: Room = {
      id: uid(), name: input.name.trim(), location: hotel.locations[0] ?? hotel.name, category: 'standard', price: input.basePrice,
      currency: hotel.currency, rating: 0, capacity: input.maxAdults, image: hotel.coverImage ?? '', gallery: [], description: input.description,
      facilities: [], status: 'available', reopensOn: null, roomNumber: `${prefix}${n}`, beds: input.beds, bedrooms: input.bedrooms ?? null, bathrooms: input.bathrooms ?? null, checkInTime: null, checkOutTime: null,
      isActive: input.isActive, createdAt: new Date().toISOString(),
    }
    db.rooms.push(room)
    localDb.save(db)
    return latency(demoRoomType(room))
  },

  async updateRoomType(id, patch) {
    const db = localDb.load()
    const room = db.rooms.find((r) => r.id === id)
    if (!room) throw problem(404, 'Room type not found')
    if (patch.name !== undefined) room.name = patch.name.trim()
    if (patch.description !== undefined) room.description = patch.description
    if (patch.basePrice !== undefined) room.price = patch.basePrice
    if (patch.maxAdults !== undefined) room.capacity = patch.maxAdults
    if (patch.beds !== undefined) room.beds = patch.beds
    if (patch.bedrooms !== undefined) room.bedrooms = patch.bedrooms
    if (patch.bathrooms !== undefined) room.bathrooms = patch.bathrooms
    if (patch.isActive !== undefined) room.isActive = patch.isActive
    room.isSample = false // editing a sample makes it the team's own (as in Postgres)
    localDb.save(db)
    return latency(demoRoomType(room))
  },

  // A second unit in demo mode is a copy of the room with its own number (shown as its own type).
  async addUnit(roomTypeId, input) {
    const db = localDb.load()
    const source = db.rooms.find((r) => r.id === roomTypeId)
    if (!source) throw problem(404, 'Room type not found')
    if (db.rooms.some((r) => r.location === source.location && r.roomNumber === input.roomNumber.trim())) {
      throw problem(409, `This property already has ${input.roomNumber.trim()}`)
    }
    demoUnitPlace(demoHotelOf(source)?.organizationId)
    const room: Room = { ...structuredClone(source), id: uid(), roomNumber: input.roomNumber.trim(), floor: input.floor, status: 'available', reopensOn: null, createdAt: new Date().toISOString() }
    db.rooms.push(room)
    localDb.save(db)
    return latency(room)
  },

  async updateUnit(roomId, patch) {
    const db = localDb.load()
    const room = db.rooms.find((r) => r.id === roomId)
    if (!room) throw problem(404, 'Room not found')
    if (patch.roomNumber !== undefined) {
      const n = patch.roomNumber.trim()
      if (!n) throw problem(400, 'The room number cannot be empty')
      if (db.rooms.some((r) => r.id !== roomId && r.location === room.location && r.roomNumber === n)) throw problem(409, `This property already has ${n}`)
      room.roomNumber = n
    }
    if (patch.floor !== undefined) room.floor = patch.floor
    if (patch.isActive && room.isActive === false) demoUnitPlace(demoHotelOf(room)?.organizationId)
    if (patch.isActive !== undefined) room.isActive = patch.isActive
    localDb.save(db)
    return latency(room)
  },

  async updateGuest(id, patch) {
    const db = localDb.load()
    const g = db.guests.find((x) => x.id === id)
    if (!g) throw problem(404, 'Guest not found')
    if (patch.fullName !== undefined && !patch.fullName.trim()) throw problem(400, "The guest's name can't be empty")
    const clean = (v: string | null | undefined) => (v == null ? null : v.trim() || null)
    if (patch.fullName !== undefined) g.fullName = patch.fullName.trim()
    for (const k of ['phone', 'addressLine', 'city', 'state', 'postalCode', 'country'] as const) {
      if (patch[k] !== undefined) g[k] = clean(patch[k])
    }
    localDb.save(db)
    return latency(g)
  },
}

const demoRoomType = (r: Room): ContentRoomType => ({
  id: r.id, name: r.name, basePrice: r.price, roomCount: 1, images: [...r.gallery], photos: [], description: r.description,
  maxAdults: r.capacity, maxChildren: r.capacity >= 3 ? 1 : 0, beds: r.beds, sizeSqm: null, bedrooms: r.bedrooms ?? null, bathrooms: r.bathrooms ?? null, isActive: r.isActive !== false, isSample: !!r.isSample,
})

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

async function call<T>(path: string, init: { method?: 'POST' | 'PATCH' | 'DELETE'; body?: unknown } = {}) {
  return fetchAPI<T>(path, { ...init, token: await staffToken() })
}

type RawDetail = Omit<BookingDetail, 'room' | 'guest'> & { room: AdminRoom; guest: Guest }
function detailFromServer(d: RawDetail): BookingDetail {
  const num = (v: unknown) => (v == null ? null : Number(v))
  return {
    ...d, room: toRoom(d.room), total: Number(d.total),
    nightlyRate: num(d.nightlyRate), roomTotal: num(d.roomTotal), childFees: num(d.childFees), servicesTotal: num(d.servicesTotal), taxTotal: num(d.taxTotal),
    payments: d.payments.map((p) => ({ ...p, amount: Number(p.amount) })),
    refunds: d.refunds.map((r) => ({ ...r, amount: Number(r.amount) })),
    services: d.services.map((s) => ({ ...s, unitPrice: Number(s.unitPrice), total: Number(s.total) })),
    childAges: d.childAges ?? [],
  }
}

const supabaseAdmin: AdminOpsApi = {
  async bookingDetail(id) { return detailFromServer(await call<RawDetail>(`/admin/bookings/${id}`)) },
  async createBooking(input) { return detailFromServer(await call<RawDetail>('/admin/bookings', { method: 'POST', body: input })) },
  async recordPayment(bookingId, amount, method) {
    return detailFromServer(await call<RawDetail>(`/admin/bookings/${bookingId}/payments`, { method: 'POST', body: { amount, method } }))
  },
  async roomCalendar(roomId, from, to) { return call<RoomCalendar>(`/admin/rooms/${roomId}/calendar?from=${from}&to=${to}`) },
  async addBlock(roomId, input) { return call<RoomBlock>(`/admin/rooms/${roomId}/blocks`, { method: 'POST', body: input }) },
  async removeBlock(id) { await call(`/admin/room-blocks/${id}`, { method: 'DELETE' }) },
  async createRoomType(hotelId, input) { return call<ContentRoomType>(`/admin/hotels/${hotelId}/room-types`, { method: 'POST', body: input }) },
  async updateRoomType(id, patch) { return call<ContentRoomType>(`/admin/room-types/${id}`, { method: 'PATCH', body: patch }) },
  async addUnit(roomTypeId, input) { return toRoom(await call<AdminRoom>(`/admin/room-types/${roomTypeId}/rooms`, { method: 'POST', body: input })) },
  async updateUnit(roomId, patch) { return toRoom(await call<AdminRoom>(`/admin/rooms/${roomId}`, { method: 'PATCH', body: patch })) },
  async updateGuest(id, patch) { return call<Guest>(`/admin/guests/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }) },
}

export const adminApi: AdminOpsApi = isSupabaseConfigured ? supabaseAdmin : localAdmin
/** Demo mode keeps one unit per room type (a new unit shows as its own type on the public site). */
export const oneUnitPerType = !isSupabaseConfigured
