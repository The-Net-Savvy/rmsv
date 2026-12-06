/**
 * The public site (Stage 6): search, hotel and room pages, availability for a stay.
 * Same pattern as api.ts: one interface, a demo backend over the browser's demo data, and the
 * Edge Function. Availability is always computed from bookings and room status, never stored.
 */
import { latency, localDb } from './api'
import { demoCatalog, type DemoHotel } from './content-api'
import { ApiRequestError, fetchAPI } from './http'
import { stayProblem } from './search'
import { isSupabaseConfigured } from './supabase'
import type {
  AmenityRef, HotelPage, HotelQuery, NightAvailability, Paged, PlaceSuggestion, PublicHotel, PublicRoomType, Quote, QuoteRequest,
  Review, Room, RoomTypePage, Stay,
} from './types'
import { priceStay, type ServicePricingMode } from './pricing'
import { demoRoomHeld } from './demo-holds'
import { addDays, overlaps, parseISO, toISO } from './utils'

export interface PublicApi {
  searchHotels(q: HotelQuery): Promise<Paged<PublicHotel>>
  getHotel(idOrSlug: string, stay?: Stay | null): Promise<HotelPage>
  /** Hotels by id, in that order; ones that are gone or inactive are left out. */
  hotelsByIds(ids: string[]): Promise<PublicHotel[]>
  getRoomType(id: string, stay?: Stay | null): Promise<RoomTypePage>
  roomTypeCalendar(id: string, from: string, to: string): Promise<NightAvailability[]>
  /** The price of a stay, from the same rules the server applies to bookings. */
  quote(req: QuoteRequest): Promise<Quote>
  locations(q: string): Promise<PlaceSuggestion[]>
  /** Amenities guests can filter hotels by. */
  hotelAmenities(): Promise<AmenityRef[]>
}

/** Does one room sleep its share of the party? Children may use adult beds, not the reverse. */
export function fitsShare(type: Pick<PublicRoomType, 'maxAdults' | 'maxChildren'>, stay: Pick<Stay, 'rooms' | 'adults' | 'children'>) {
  const adults = Math.ceil(stay.adults / stay.rooms)
  const children = Math.ceil(stay.children / stay.rooms)
  return type.maxAdults >= adults && type.maxAdults + type.maxChildren >= adults + children
}

/* ---------------------------------------------------------------- demo (browser) */

const DEMO_REVIEWS: Record<string, Omit<Review, 'id'>[]> = {
  'h-valletta': [
    { rating: 5, title: 'Harbour views all day', body: 'Quiet rooms, a breakfast worth waking up for and the old town on the doorstep.', createdAt: '2026-10-02T09:00:00Z', author: 'Amara O.' },
    { rating: 4, title: 'Lovely, a little steep', body: 'The stairs are part of the charm. Staff carried our bags without being asked.', createdAt: '2026-09-14T09:00:00Z', author: 'Luca B.' },
  ],
  'h-oia': [
    { rating: 5, title: 'The sunset is not oversold', body: 'Our cave suite was cool even in August. Book the boat trip.', createdAt: '2026-08-21T09:00:00Z', author: 'Sofia M.' },
  ],
  'h-lagoon': [
    { rating: 5, title: 'Fish from the bedroom floor', body: 'The glass panel never got old. Seaplane transfer was smooth.', createdAt: '2026-07-30T09:00:00Z', author: 'Kenji W.' },
    { rating: 5, title: 'Worth every penny', body: 'Quiet, private and the spa credit went a long way.', createdAt: '2026-06-11T09:00:00Z', author: 'Elena P.' },
  ],
  'h-sliema': [
    { rating: 4, title: 'Easy base for Malta', body: 'Good parking and the ferry to Valletta is a short walk.', createdAt: '2026-05-03T09:00:00Z', author: 'Noah F.' },
  ],
}

function demoProblem(message: string, status = 400) {
  return new ApiRequestError(status, message)
}

/** Demo rooms are room types with one unit each; `capacity` sleeps adults, a third bed takes a child. */
function demoRoomType(r: Room, hotelId: string, amenities: AmenityRef[]): PublicRoomType {
  return {
    id: r.id, hotelId, name: r.name, description: r.description, basePrice: r.price,
    maxAdults: r.capacity, maxChildren: r.capacity >= 3 ? 1 : 0, beds: r.beds, sizeSqm: null,
    images: r.gallery.length ? r.gallery : r.image ? [r.image] : [],
    amenities: r.facilities.flatMap((code) => amenities.filter((a) => a.code === code)),
    roomCount: 1,
  }
}

/** Is a demo room free for every night of [from, to)? Same rule as the database function. */
function demoRoomFree(room: Room, from: string, to: string) {
  const open = room.status === 'available' || (room.status === 'maintenance' && !!room.reopensOn && room.reopensOn <= from)
  if (!open) return false
  if (demoRoomHeld(room.id, from, to)) return false // a live hold blocks like a booking; expired ones don't
  return !localDb.load().bookings.some((b) => b.roomId === room.id && b.status !== 'cancelled' && overlaps(b.checkIn, b.checkOut, from, to))
}

function demoWorld() {
  const cat = demoCatalog()
  const rooms = localDb.load().rooms
  const amenities: AmenityRef[] = cat.amenities.map(({ id, code, name, icon }) => ({ id, code, name, icon }))
  const hotelOf = (h: DemoHotel) => rooms.filter((r) => h.locations.includes(r.location))
  return { cat, amenities, hotelOf }
}

function demoHotel(h: DemoHotel, rooms: Room[], stay: Stay | null, amenities: AmenityRef[]): PublicHotel {
  const reviews = DEMO_REVIEWS[h.id] ?? []
  const prices = rooms.map((r) => r.price)
  const { locations: _l, placeId: _p, isActive: _a, ...rest } = h
  const base: PublicHotel = {
    ...rest,
    rating: reviews.length ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) * 10) / 10 : null,
    reviewCount: reviews.length,
    minPrice: prices.length ? Math.min(...prices) : null,
    maxPrice: prices.length ? Math.max(...prices) : null,
  }
  if (!stay) return base
  const free = rooms.filter((r) => fitsShare(demoRoomType(r, h.id, amenities), stay) && demoRoomFree(r, stay.checkIn, stay.checkOut))
  return { ...base, availableRooms: free.length }
}

/** Hotel amenities in demo mode: what its rooms list, minus room-only amenities. */
function demoHotelAmenities(rooms: Room[], cat: ReturnType<typeof demoCatalog>): AmenityRef[] {
  const codes = new Set(rooms.flatMap((r) => r.facilities))
  return cat.amenities.filter((a) => codes.has(a.code) && a.scope !== 'room').map(({ id, code, name, icon }) => ({ id, code, name, icon }))
}

function demoServices(cat: ReturnType<typeof demoCatalog>, hotelId: string) {
  return cat.services.filter((s) => s.hotelId === hotelId && s.isActive)
    .map(({ id, name, description, price, pricing }) => ({ id, name, description, price, pricing }))
    .sort((a, b) => a.price - b.price)
}

function checkStay(stay: Stay | null | undefined) {
  if (!stay) return
  const problem = stayProblem(stay)
  if (problem) throw demoProblem(problem)
}

function findDemoHotel(idOrSlug: string) {
  const { cat } = demoWorld()
  const h = cat.hotels.find((x) => (x.id === idOrSlug || x.slug === idOrSlug) && x.isActive)
  if (!h) throw demoProblem(`Hotel "${idOrSlug}" not found`, 404)
  return h
}

const localPublic: PublicApi = {
  async searchHotels(q) {
    checkStay(q.stay)
    const { cat, amenities, hotelOf } = demoWorld()
    const text = q.q?.toLowerCase()
    let list = cat.hotels.filter((h) => h.isActive).map((h) => {
      const rooms = hotelOf(h)
      return { hotel: demoHotel(h, rooms, q.stay ?? null, amenities), codes: demoHotelAmenities(rooms, cat).map((a) => a.code) }
    })
    list = list.filter(({ hotel: h, codes }) =>
      (!text || [h.name, h.city, h.country].some((v) => v.toLowerCase().includes(text)))
      && (q.featured === undefined || h.isFeatured === q.featured)
      && (q.minStars === undefined || (h.starRating ?? 0) >= q.minStars)
      && (q.minRating === undefined || (h.rating ?? 0) >= q.minRating)
      // A price filter compares within one currency (USD unless asked), as the server does.
      && ((q.minPrice === undefined && q.maxPrice === undefined) || h.currency === (q.currency ?? 'USD'))
      && (q.minPrice === undefined || (h.minPrice ?? 0) >= q.minPrice)
      && (q.maxPrice === undefined || (h.minPrice != null && h.minPrice <= q.maxPrice))
      && (!q.amenities?.length || q.amenities.every((a) => codes.includes(a)))
      && (!q.stay || (h.availableRooms ?? 0) >= q.stay.rooms))
    const hotels = list.map((x) => x.hotel)
    const sort = q.sort ?? 'name'
    hotels.sort((a, b) =>
      sort === 'price_asc' ? (a.minPrice ?? Infinity) - (b.minPrice ?? Infinity)
      : sort === 'price_desc' ? (b.maxPrice ?? -1) - (a.maxPrice ?? -1)
      : sort === 'rating' ? (b.rating ?? -1) - (a.rating ?? -1) || b.reviewCount - a.reviewCount
      : a.name.localeCompare(b.name))
    const page = q.page ?? 1
    const pageSize = q.pageSize ?? 12
    return latency({ items: hotels.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: hotels.length })
  },

  async getHotel(idOrSlug, stay) {
    checkStay(stay)
    const { cat, amenities, hotelOf } = demoWorld()
    const h = findDemoHotel(idOrSlug)
    const rooms = hotelOf(h)
    const roomTypes = rooms.map((r) => {
      const t = demoRoomType(r, h.id, amenities)
      return stay ? { ...t, availableRooms: demoRoomFree(r, stay.checkIn, stay.checkOut) ? 1 : 0, fitsParty: fitsShare(t, stay) } : t
    }).sort((a, b) => a.basePrice - b.basePrice)
    return latency({
      ...demoHotel(h, rooms, stay ?? null, amenities),
      amenities: demoHotelAmenities(rooms, cat),
      roomTypes,
      services: cat.services.filter((s) => s.hotelId === h.id && s.isActive).map(({ id, name, description, price, pricing }) => ({ id, name, description, price, pricing })),
      settings: cat.settings[h.id] ?? null,
      reviews: (DEMO_REVIEWS[h.id] ?? []).map((r, i) => ({ ...r, id: `${h.id}-review-${i}` })),
    })
  },

  async hotelsByIds(ids) {
    const { cat, amenities, hotelOf } = demoWorld()
    return latency(ids.flatMap((id) => {
      const h = cat.hotels.find((x) => x.id === id && x.isActive)
      return h ? [demoHotel(h, hotelOf(h), null, amenities)] : []
    }))
  },

  async getRoomType(id, stay) {
    checkStay(stay)
    const { cat, amenities } = demoWorld()
    const room = localDb.load().rooms.find((r) => r.id === id)
    const h = room && cat.hotels.find((x) => x.isActive && x.locations.includes(room.location))
    if (!room || !h) throw demoProblem('Room type not found', 404)
    const t = demoRoomType(room, h.id, amenities)
    return latency({
      ...t,
      ...(stay ? { availableRooms: demoRoomFree(room, stay.checkIn, stay.checkOut) ? 1 : 0, fitsParty: fitsShare(t, stay) } : {}),
      hotel: { id: h.id, slug: h.slug, name: h.name, city: h.city, country: h.country, starRating: h.starRating, coverImage: h.coverImage, currency: h.currency, settings: cat.settings[h.id] ?? null },
      services: demoServices(cat, h.id),
    })
  },

  // Demo mode has no server: the same priceStay the UI uses, with the same checks /quote makes.
  async quote(req) {
    checkStay({ checkIn: req.checkIn, checkOut: req.checkOut, rooms: req.rooms, adults: req.adults, children: req.childAges.length, childAges: req.childAges })
    const { cat, amenities } = demoWorld()
    const room = localDb.load().rooms.find((r) => r.id === req.roomTypeId)
    const h = room && cat.hotels.find((x) => x.isActive && x.locations.includes(room.location))
    if (!room || !h) throw demoProblem('Room type not found', 404)
    const t = demoRoomType(room, h.id, amenities)
    const rules = cat.settings[h.id]
    if (!rules) throw demoProblem('This hotel has not published its prices yet', 409)
    const offered = demoServices(cat, h.id)
    const seen = new Set<string>()
    const services = req.services.map(({ serviceId, quantity }) => {
      const sv = offered.find((x) => x.id === serviceId)
      if (!sv) throw demoProblem("That extra isn't offered by this hotel")
      if (seen.has(serviceId)) throw demoProblem('Each extra can be added once (change its quantity instead)')
      if (!(quantity >= 1 && quantity <= 20)) throw demoProblem('Service quantity must be from 1 to 20')
      seen.add(serviceId)
      return { id: sv.id, name: sv.name, price: sv.price, pricing: sv.pricing, quantity }
    })
    const nights = Math.round((parseISO(req.checkOut).getTime() - parseISO(req.checkIn).getTime()) / 864e5)
    const price = priceStay({ nightlyRate: t.basePrice, nights, rooms: req.rooms, adults: req.adults, childAges: req.childAges, rules, services })
    return latency({ ...price, roomTypeId: t.id, hotelId: h.id, currency: h.currency, childAges: req.childAges, taxLabel: rules.taxLabel })
  },

  async roomTypeCalendar(id, from, to) {
    const room = localDb.load().rooms.find((r) => r.id === id)
    if (!room) throw demoProblem('Room type not found', 404)
    const nights: NightAvailability[] = []
    for (let d = parseISO(from); toISO(d) < to; d = addDays(d, 1)) {
      const night = toISO(d)
      const next = toISO(addDays(d, 1))
      nights.push({ night, availableRooms: demoRoomFree(room, night, next) ? 1 : 0, heldRooms: demoRoomHeld(room.id, night, next) ? 1 : 0 })
    }
    return latency(nights)
  },

  async locations(q) {
    const { cat } = demoWorld()
    const text = q.trim().toLowerCase()
    const places = new Map<string, PlaceSuggestion>()
    for (const h of cat.hotels.filter((x) => x.isActive)) {
      if (text && !`${h.city} ${h.country}`.toLowerCase().includes(text)) continue
      const key = `${h.city}|${h.country}`
      const p = places.get(key) ?? { city: h.city, country: h.country, hotels: 0 }
      p.hotels++
      places.set(key, p)
    }
    return latency([...places.values()].sort((a, b) => b.hotels - a.hotels || a.city.localeCompare(b.city)))
  },

  async hotelAmenities() {
    const { cat } = demoWorld()
    return latency(cat.amenities.filter((a) => a.scope !== 'room').sort((a, b) => a.sortOrder - b.sortOrder)
      .map(({ id, code, name, icon }) => ({ id, code, name, icon })))
  },
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

function stayQuery(stay: Stay | null | undefined, into = new URLSearchParams()) {
  if (stay) {
    into.set('checkIn', stay.checkIn)
    into.set('checkOut', stay.checkOut)
    into.set('rooms', String(stay.rooms))
    into.set('adults', String(stay.adults))
    into.set('children', String(stay.children))
  }
  return into
}
const withQuery = (path: string, p: URLSearchParams) => (p.size ? `${path}?${p}` : path)

const supabasePublic: PublicApi = {
  searchHotels(q) {
    const p = stayQuery(q.stay)
    const set = (k: string, v: string | number | boolean | undefined) => { if (v !== undefined && v !== '') p.set(k, String(v)) }
    set('q', q.q); set('sort', q.sort); set('page', q.page); set('pageSize', q.pageSize)
    set('minPrice', q.minPrice); set('maxPrice', q.maxPrice); if (q.minPrice !== undefined || q.maxPrice !== undefined) set('currency', q.currency); set('minStars', q.minStars); set('minRating', q.minRating)
    set('featured', q.featured); set('amenities', q.amenities?.join(','))
    return fetchAPI(withQuery('/hotels', p))
  },
  getHotel: (idOrSlug, stay) => fetchAPI(withQuery(`/hotels/${encodeURIComponent(idOrSlug)}`, stayQuery(stay))),
  async hotelsByIds(ids) {
    const found = await Promise.all(ids.map((id) =>
      fetchAPI<PublicHotel>(`/hotels/${id}`).catch((err: { status?: number }) => {
        if (err.status === 404 || err.status === 400) return null // gone, deactivated or not a hotel id
        throw err
      })))
    return found.filter((h): h is PublicHotel => !!h)
  },
  getRoomType: (id, stay) => fetchAPI(withQuery(`/room-types/${id}`, stayQuery(stay))),
  async roomTypeCalendar(id, from, to) {
    return (await fetchAPI<{ items: NightAvailability[] }>(`/room-types/${id}/calendar?from=${from}&to=${to}`)).items
  },
  async quote(req) {
    const p = new URLSearchParams({
      roomTypeId: req.roomTypeId, checkIn: req.checkIn, checkOut: req.checkOut,
      rooms: String(req.rooms), adults: String(req.adults), children: String(req.childAges.length),
    })
    if (req.childAges.length) p.set('ages', req.childAges.join(','))
    if (req.services.length) p.set('services', req.services.map((s) => `${s.serviceId}:${s.quantity}`).join(','))
    const q = await fetchAPI<Quote>(`/quote?${p}`)
    // Postgres numerics may arrive as strings; the UI works in numbers.
    const num = (v: unknown) => Number(v)
    return {
      ...q, nightlyRate: num(q.nightlyRate), roomTotal: num(q.roomTotal), childFees: num(q.childFees), servicesTotal: num(q.servicesTotal),
      subtotal: num(q.subtotal), taxRate: num(q.taxRate), taxTotal: num(q.taxTotal), total: num(q.total),
      childBands: q.childBands.map((b) => ({ ...b, feePerNight: num(b.feePerNight), total: num(b.total) })),
      services: (q.services as unknown as ServerQuoteLine[]).map((l) => ({
        id: l.serviceId, name: l.name, pricing: l.pricing, quantity: l.quantity, price: num(l.unitPrice), total: num(l.total),
      })),
    }
  },
  async locations(q) {
    return (await fetchAPI<{ items: PlaceSuggestion[] }>(withQuery('/locations', new URLSearchParams(q.trim() ? { q: q.trim() } : {})))).items
  },
  async hotelAmenities() {
    return (await fetchAPI<{ items: AmenityRef[] }>('/amenities?scope=hotel')).items
  },
}

interface ServerQuoteLine { serviceId: string; name: string; pricing: ServicePricingMode; quantity: number; unitPrice: number | string; total: number | string }

export const publicApi: PublicApi = isSupabaseConfigured ? supabasePublic : localPublic
