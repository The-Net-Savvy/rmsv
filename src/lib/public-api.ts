/**
 * The public site (Stage 6): search, hotel and room pages, availability for a stay.
 * Same pattern as api.ts: one interface, a demo backend over the browser's demo data, and the
 * Edge Function. Availability is always computed from bookings and room status, never stored.
 */
import { demoRoomBlocked, demoRoomTakenElsewhere } from './demo-admin'
import { latency, localDb } from './api'
import { demoCatalog, demoStatus, type DemoHotel } from './content-api'
import { demoHotelHas, demoHotelLocked } from './platform-api'
import { loadPrivateSite, type PrivateKey } from './private-view'
import { readDemoRegistrations, writeDemoRegistrations } from './register-api'
import { ApiRequestError, fetchAPI } from './http'
import { stayProblem } from './search'
import { IMG } from './seed'
import { isSupabaseConfigured } from './supabase'
import { site } from './tenant'
import type {
  AmenityRef, HotelPage, HotelQuery, NightAvailability, Paged, PlaceSuggestion, PrivateSite, PublicHotel, PublicRoomType, Quote, QuoteRequest,
  Room, RoomTypePage, SiteStatus, Stay,
} from './types'
import { priceStay, type ServicePricingMode } from './pricing'
import { demoRoomHeld } from './demo-holds'
import { approvedDemoReviews, demoRatingSummary, demoRoomRatings } from './demo-reviews'
import { hotelColours, readDemoSiteContent } from './site-content-api'
import { addDays, nightsBetween, overlaps, parseISO, toISO } from './utils'

export interface PublicApi {
  searchHotels(q: HotelQuery): Promise<Paged<PublicHotel>>
  getHotel(idOrSlug: string, stay?: Stay | null): Promise<HotelPage>
  /** Hotels by id (or address), in that order; ones that are gone or inactive are left out. */
  hotelsByIds(ids: string[]): Promise<PublicHotel[]>
  getRoomType(id: string, stay?: Stay | null): Promise<RoomTypePage>
  roomTypeCalendar(id: string, from: string, to: string): Promise<NightAvailability[]>
  /** The price of a stay, from the same rules the server applies to bookings. */
  quote(req: QuoteRequest): Promise<Quote>
  locations(q: string): Promise<PlaceSuggestion[]>
  /** Amenities guests can filter hotels by. */
  hotelAmenities(): Promise<AmenityRef[]>
  /** Stage 18.6: what a property address shows; a 404 ApiRequestError when no property uses it. */
  siteStatus(slug: string): Promise<SiteStatus>
  /** A registered hotel's private link: its page while pending; 404 for no such link, 410 once it has expired. */
  openPrivateSite(key: PrivateKey, count: boolean): Promise<PrivateSite | { live: true }>
}

/** Does one room sleep its share of the party? Children may use adult beds, not the reverse. */
export function fitsShare(type: Pick<PublicRoomType, 'maxAdults' | 'maxChildren'>, stay: Pick<Stay, 'rooms' | 'adults' | 'children'>) {
  const adults = Math.ceil(stay.adults / stay.rooms)
  const children = Math.ceil(stay.children / stay.rooms)
  return type.maxAdults >= adults && type.maxAdults + type.maxChildren >= adults + children
}

/* ---------------------------------------------------------------- demo (browser) */

function demoProblem(message: string, status = 400) {
  return new ApiRequestError(status, message)
}

/** Demo rooms are room types with one unit each; `capacity` sleeps adults, a third bed takes a child. */
function demoRoomType(r: Room, hotelId: string, amenities: AmenityRef[]): PublicRoomType {
  return {
    id: r.id, hotelId, name: r.name, description: r.description, basePrice: r.price,
    maxAdults: r.capacity, maxChildren: r.capacity >= 3 ? 1 : 0, beds: r.beds, sizeSqm: null, bedrooms: r.bedrooms ?? null, bathrooms: r.bathrooms ?? null,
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
  if (room.isActive === false || demoRoomBlocked(room.id, from, to) || demoRoomTakenElsewhere(room.id, from, to)) return false // switched off, blocked by staff, or booked on another site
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
  const prices = rooms.map((r) => r.price)
  const { locations: _l, placeId: _p, isActive: _a, ...rest } = h
  const base: PublicHotel = {
    ...rest,
    ...demoRatingSummary(h.id),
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

function demoHotelPage(h: DemoHotel, stay: Stay | null | undefined): HotelPage {
  const { cat, amenities, hotelOf } = demoWorld()
  const rooms = hotelOf(h)
  const rated = demoRoomRatings()
  const roomTypes = rooms.map((r) => {
    const t = { ...demoRoomType(r, h.id, amenities), ...rated(r.id) }
    return stay ? { ...t, availableRooms: demoRoomFree(r, stay.checkIn, stay.checkOut) ? 1 : 0, fitsParty: fitsShare(t, stay) } : t
  }).sort((a, b) => a.basePrice - b.basePrice)
  return {
    ...demoHotel(h, rooms, stay ?? null, amenities),
    amenities: demoHotelAmenities(rooms, cat),
    roomTypes,
    services: cat.services.filter((s) => s.hotelId === h.id && s.isActive).map(({ id, name, description, price, pricing }) => ({ id, name, description, price, pricing })),
    settings: cat.settings[h.id] ?? null,
    reviews: approvedDemoReviews(h.id, 30),
    siteContent: readDemoSiteContent(h.id),
  }
}

const localPublic: PublicApi = {
  async siteStatus(slug) {
    await latency(null)
    const h = demoCatalog().hotels.find((x) => x.slug === slug.toLowerCase())
    if (!h) throw new ApiRequestError(404, 'No property uses this address')
    // As site_status: the hotel's logo and its organization's live properties, by name.
    const properties = demoCatalog().hotels
      .filter((x) => (x.organizationId ?? null) === (h.organizationId ?? null) && x.isActive && demoStatus(x) === 'active' && !demoHotelLocked(x))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((x) => ({ slug: x.slug, name: x.name, logoUrl: x.logoUrl ?? null }))
    return { slug: h.slug, name: h.name, status: demoStatus(h), locked: demoHotelLocked(h), logoUrl: h.logoUrl ?? null, properties, propertyType: h.propertyType ?? 'hotel', website: demoHotelHas(h, 'website'), ...hotelColours(readDemoSiteContent(h.id)) }
  },
  async searchHotels(q) {
    checkStay(q.stay)
    const { cat, amenities, hotelOf } = demoWorld()
    const text = q.q?.toLowerCase()
    let list = cat.hotels.filter((h) => h.isActive && (!q.type || (h.propertyType ?? 'hotel') === q.type) && (!q.marketplace || h.onMarketplace !== false)).map((h) => {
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
    return latency(demoHotelPage(findDemoHotel(idOrSlug), stay))
  },

  async openPrivateSite(key, count) {
    await latency(null)
    const rows = readDemoRegistrations()
    const { hotels } = demoCatalog()
    const row = rows.find((r) => ('code' in key ? r.code === key.code : hotels.some((x) => x.id === r.hotelId && x.slug === key.slug)))
    const h = row && hotels.find((x) => x.id === row.hotelId)
    if (!row || !h) throw demoProblem("This private link doesn't work. It may have been replaced, or part of the link is missing.", 404)
    if (demoStatus(h) !== 'pending') return { live: true }
    if (Date.parse(row.linkExpiresAt) <= Date.now() || demoHotelLocked(h)) throw demoProblem('This private link has expired. Ask Roomsville for a new one.', 410)
    if (count && (!row.lastViewedAt || Date.parse(row.lastViewedAt) < Date.now() - 600_000)) {
      writeDemoRegistrations(rows.map((r) => (r === row ? { ...r, views: r.views + 1, lastViewedAt: new Date().toISOString() } : r)))
    }
    return { live: false, slug: h.slug, awaitingOwner: !row.handedOverAt, hotel: demoHotelPage(h, null) }
  },

  async hotelsByIds(ids) {
    const { cat, amenities, hotelOf } = demoWorld()
    return latency(ids.flatMap((id) => {
      const h = cat.hotels.find((x) => (x.id === id || x.slug === id) && x.isActive) // by id or address, as GET /hotels/:id
      return h ? [demoHotel(h, hotelOf(h), null, amenities)] : []
    }))
  },

  async getRoomType(id, stay) {
    checkStay(stay)
    const { cat, amenities } = demoWorld()
    const room = localDb.load().rooms.find((r) => r.id === id)
    const h = room && cat.hotels.find((x) => x.isActive && x.locations.includes(room.location))
    if (!room || !h) throw demoProblem('Room type not found', 404)
    const t = { ...demoRoomType(room, h.id, amenities), ...demoRoomRatings()(room.id) }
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
    if (!rules) throw demoProblem('This property has not published its prices yet', 409)
    const offered = demoServices(cat, h.id)
    const seen = new Set<string>()
    const services = req.services.map(({ serviceId, quantity }) => {
      const sv = offered.find((x) => x.id === serviceId)
      if (!sv) throw demoProblem("That extra isn't offered by this property")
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
  openPrivateSite: (key, count) => fetchAPI('/private-site/open', { method: 'POST', body: { ...key, count }, readOnly: true }),
  siteStatus: (slug) => fetchAPI(`/site/${encodeURIComponent(slug)}`, { timeoutMs: 8000 }),
  searchHotels(q) {
    const p = stayQuery(q.stay)
    const set = (k: string, v: string | number | boolean | undefined) => { if (v !== undefined && v !== '') p.set(k, String(v)) }
    set('q', q.q); set('sort', q.sort); set('page', q.page); set('pageSize', q.pageSize)
    set('minPrice', q.minPrice); set('maxPrice', q.maxPrice); if (q.minPrice !== undefined || q.maxPrice !== undefined) set('currency', q.currency); set('minStars', q.minStars); set('minRating', q.minRating)
    set('type', q.type); if (q.marketplace) set('marketplace', true)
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
    return (await fetchAPI<{ items: PlaceSuggestion[] }>(withQuery('/locations', new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(site.kind === 'marketing' ? { marketplace: 'true' } : {}) })))).items
  },
  async hotelAmenities() {
    return (await fetchAPI<{ items: AmenityRef[] }>('/amenities?scope=hotel')).items
  },
}

interface ServerQuoteLine { serviceId: string; name: string; pricing: ServicePricingMode; quantity: number; unitPrice: number | string; total: number | string }

const backend = isSupabaseConfigured ? supabasePublic : localPublic

/**
 * The registered hotel this tab shows, if there is one: from its private link, or from its own address (lib/private-view.ts). Rooms the hotel has no photos of yet show
 * an example one; the notice on every page says so.
 */
let pendingHere: string | null = null // this address's hotel, once site_status has said it isn't live yet
export const privateSite = () => loadPrivateSite(async (key, count) => {
  const r = await backend.openPrivateSite(key, count)
  if (r.live) return r
  const examples = [IMG.room1, IMG.room2, IMG.room3]
  const roomTypes = r.hotel.roomTypes.map((t, i) => (t.images.length ? t : { ...t, images: [examples[i % examples.length]!] }))
  return { ...r, hotel: { ...r.hotel, roomTypes } }
}, pendingHere)

/** Not live yet, so nothing is booked: every room of the type is free. */
const privateRoom = (t: PublicRoomType, stay?: Stay | null): PublicRoomType =>
  (stay ? { ...t, availableRooms: t.roomCount, fitsParty: fitsShare(t, stay) } : t)

/** A hotel seen through its private link is read with that link, and priced here from its own rates (the server only quotes live hotels). */
export const publicApi: PublicApi = {
  ...backend,
  // The public address keeps a hotel's colours to itself until it is live; its private link shows them too.
  async siteStatus(slug) {
    const status = await backend.siteStatus(slug)
    if (slug === site.slug) pendingHere = status.status === 'pending' ? slug : null
    const p = await privateSite().catch(() => null)
    return p?.slug === slug ? { ...status, ...hotelColours(p.hotel.siteContent ?? {}) } : status
  },
  async getHotel(idOrSlug, stay) {
    const p = await privateSite()
    return p && (p.slug === idOrSlug || p.hotel.id === idOrSlug)
      ? { ...p.hotel, roomTypes: p.hotel.roomTypes.map((t) => privateRoom(t, stay)) }
      : backend.getHotel(idOrSlug, stay)
  },
  async getRoomType(id, stay) {
    const p = await privateSite()
    const type = p?.hotel.roomTypes.find((t) => t.id === id)
    return p && type ? { ...privateRoom(type, stay), hotel: p.hotel, services: p.hotel.services } : backend.getRoomType(id, stay)
  },
  async roomTypeCalendar(id, from, to) {
    return (await privateSite())?.hotel.roomTypes.some((t) => t.id === id) ? [] : backend.roomTypeCalendar(id, from, to)
  },
  async quote(req) {
    const p = await privateSite()
    const type = p?.hotel.roomTypes.find((t) => t.id === req.roomTypeId)
    if (!p || !type) return backend.quote(req)
    const rules = p.hotel.settings
    if (!rules) throw new ApiRequestError(409, 'This property has not published its prices yet')
    const services = req.services.flatMap(({ serviceId, quantity }) => {
      const s = p.hotel.services.find((x) => x.id === serviceId)
      return s ? [{ id: s.id, name: s.name, price: Number(s.price), pricing: s.pricing, quantity }] : []
    })
    const price = priceStay({
      nightlyRate: Number(type.basePrice), nights: nightsBetween(req.checkIn, req.checkOut), rooms: req.rooms, adults: req.adults,
      childAges: req.childAges, rules, services,
    })
    return { ...price, roomTypeId: type.id, hotelId: p.hotel.id, currency: p.hotel.currency, childAges: req.childAges, taxLabel: rules.taxLabel }
  },
}
