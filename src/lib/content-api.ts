/**
 * Hotel content (Stage 5): hotels and their config, services, room-type photos, lookup lists and
 * amenities. Same pattern as `api.ts`: one interface, a localStorage backend for demo mode and the
 * Edge Function for Supabase.
 */
import { staffAuth } from './auth'
import { localDb, latency, staffToken } from './api'
import { ApiRequestError, fetchAPI } from './http'
import { IMG } from './seed'
import { DEMO_HOST, isSupabaseConfigured } from './supabase'
import { isShortletPlan, orgHas, PLAN_LIMITS, PLAN_NAME } from './plans'
import { wordsFor } from './property-types'
import type {
  Amenity, AmenityInput, CustomDomain, ContentHotel, ContentHotelDetail, ContentRoomType, HotelPatch, HotelService, HotelSettings,
  HotelSettingsPatch, HotelSetup, LookupItem, LookupItemInput, LookupList, PropertyStatus, PropertyType, Room, RoomPhoto, SampleResolution, ServiceInput, SetupProblem, SetupStep,
} from './types'
import { demoNotifyMainAdmins } from './demo-notifications'
import { demoHoldIsLive, readDemoHolds } from './demo-holds'
import { PAYSTACK_CURRENCIES, uid } from './utils'
import { RESERVED_SLUGS } from './tenant'

export interface ContentApi {
  listHotels(): Promise<ContentHotel[]>
  getHotel(id: string): Promise<ContentHotelDetail>
  updateHotel(id: string, patch: HotelPatch): Promise<ContentHotel | ContentHotelDetail>
  updateSettings(hotelId: string, patch: HotelSettingsPatch): Promise<HotelSettings>
  createService(hotelId: string, input: ServiceInput): Promise<HotelService>
  updateService(id: string, patch: Partial<ServiceInput>): Promise<HotelService>
  deleteService(id: string): Promise<void>
  uploadPhoto(roomTypeId: string, file: File, alt?: string): Promise<RoomPhoto>
  movePhoto(id: string, sortOrder: number): Promise<RoomPhoto>
  deletePhoto(id: string): Promise<void>
  /** The hotel's own logo as a file (PNG, JPEG, WebP or AVIF, at most 2 MB); it replaces a logo link. */
  uploadLogo(hotelId: string, file: File): Promise<HotelLogo>
  removeLogo(hotelId: string): Promise<void>
  listLookups(): Promise<LookupList[]>
  createLookupItem(listCode: string, input: LookupItemInput & { label: string }): Promise<LookupItem>
  updateLookupItem(id: string, patch: LookupItemInput): Promise<LookupItem>
  deleteLookupItem(id: string): Promise<void>
  listAmenities(): Promise<Amenity[]>
  createAmenity(input: AmenityInput): Promise<Amenity>
  updateAmenity(id: string, patch: Partial<AmenityInput>): Promise<Amenity>
  deleteAmenity(id: string): Promise<void>
  /** Stage 18.5: remember the wizard step, and submit a finished property for review. */
  setSetupStep(hotelId: string, step: SetupStep): Promise<HotelSetup>
  submitForReview(hotelId: string): Promise<HotelSetup>
  /** Stage 18.12: keep every remaining sample as it is, or remove them all. */
  resolveSamples(hotelId: string, action: 'keep' | 'remove'): Promise<SampleResolution>
  /** Stage 18.9: an owner adds another property (branch) to their organization; it starts pending, with its wizard. */
  addProperty(input: AddPropertyInput): Promise<AddedProperty>
  /** The property's own domain (Scale and Enterprise): ask for one, or take it off. The super admin connects it by hand. */
  requestDomain(hotelId: string, domain: string): Promise<CustomDomain>
  removeDomain(hotelId: string): Promise<void>
  connectDomain(hotelId: string): Promise<CustomDomain>
}

export interface AddPropertyInput { organizationId: string; name: string; slug: string; city: string; country: string; phone?: string | null; currency: string; propertyType?: PropertyType }
export interface AddedProperty { id: string; slug: string; name: string; organizationId: string; status: 'pending' }

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif']
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024

/** Checked before any upload, in both modes, so the message names the real problem. */
export function checkPhoto(file: File): string | null {
  if (!PHOTO_TYPES.includes(file.type)) return `${file.name} is not a JPEG, PNG, WebP or AVIF image.`
  if (file.size > PHOTO_MAX_BYTES) return `${file.name} is ${(file.size / 1048576).toFixed(1)} MB; photos can be at most 5 MB.`
  return null
}

export const slugify = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)

/* ---------------------------------------------------------------- local (browser) */

export interface DemoHotel extends Omit<ContentHotel, 'settings' | 'unitCount'> {
  /** Rooms in the demo dashboard whose `location` belongs to this hotel. */
  locations: string[]
  /** Stage 18.8: set once the status is moved (older demo hotels derive it: see demoStatus). */
  status?: PropertyStatus
  /** Stage 18.8: status changes, newest first (Postgres: property_status_events). */
  statusLog?: DemoStatusChange[]
  /** Stage 18.8: the organization a signed-up property belongs to (none = the demo organization). */
  organizationId?: string
  createdAt?: string
  /** Stage 18.12: the cancellation policy is still the sample one (Postgres: hotel_setup.sample_policy). */
  samplePolicy?: boolean
}
export interface DemoStatusChange { from: PropertyStatus | null; to: PropertyStatus; reason: string | null; at: string }

/** A demo hotel's status: live, being set up (it has a setup wizard) or switched off. */
export const demoStatus = (h: Pick<DemoHotel, 'status' | 'isActive' | 'setup'>): PropertyStatus =>
  h.status ?? (h.isActive ? 'active' : h.setup ? 'pending' : 'suspended')

/** Move a demo property's status as the hotel_tenancy trigger does (rules live in platform-api). */
export function demoWriteStatus(id: string, to: PropertyStatus, reason: string | null) {
  const db = loadContent()
  const h = findHotel(db, id)
  applyStatus(h, to, reason)
  saveContent(db)
  return h
}
function applyStatus(h: DemoHotel, to: PropertyStatus, reason: string | null) {
  const from = demoStatus(h)
  if (from === to) return
  h.status = to
  h.isActive = to === 'active'
  if (!h.isActive) h.isFeatured = false
  h.statusLog = [{ from, to, reason, at: new Date().toISOString() }, ...(h.statusLog ?? [])].slice(0, 50)
}
/** What still stops a demo property going live (the panel counts them). */
export function demoProblemsFor(id: string): SetupProblem[] {
  const db = loadContent()
  return demoSetupProblems(db, findHotel(db, id))
}
interface ContentDb {
  hotels: DemoHotel[]
  settings: Record<string, HotelSettings>
  services: HotelService[]
  lookups: LookupList[]
  amenities: Amenity[]
}
const CONTENT_KEY = 'roomsville:content:v1'

const settings = (p: Partial<HotelSettings>): HotelSettings => ({
  checkInTime: '15:00', checkOutTime: '11:00', infantMaxAge: 2, childMaxAge: 12, minCheckInAge: 18,
  cancellationPolicy: 'Free cancellation up to 7 days before arrival.', houseRules: 'Quiet hours 22:00–07:00. No parties or events.',
  petsAllowed: false, smokingAllowed: false,
  infantFee: 0, childFee: 0, teenFee: 0, taxRate: 0, taxLabel: 'Taxes and fees', acceptPayAtHotel: true, acceptOnlinePayment: true, freeCancellationHours: 24, lateCancellationRefundPercent: 0, extra: {}, ...p,
})
const PRICING_KEYS = ['infantFee', 'childFee', 'teenFee', 'taxRate', 'taxLabel'] as const

function hotel(p: Partial<DemoHotel> & Pick<DemoHotel, 'id' | 'name' | 'city' | 'country' | 'locations'>): DemoHotel {
  return {
    slug: slugify(p.name), description: '', address: '', starRating: 5, coverImage: null, isActive: true, isFeatured: false, currency: 'USD',
    latitude: null, longitude: null, placeId: null, formattedAddress: null, ...p,
  }
}

function freshContent(): ContentDb {
  const hotels = [
    hotel({ id: 'h-valletta', name: 'Harbour House Valletta', city: 'Valletta', country: 'Malta', locations: ['Valletta, Malta'],
      address: '12 Triq il-Merkanti', coverImage: IMG.santoriniStreet, isFeatured: true, latitude: 35.8989, longitude: 14.5146,
      description: 'A restored merchant house above the Grand Harbour, five minutes from the old town gates.' }),
    hotel({ id: 'h-oia', name: 'Caldera Cliffs Oia', city: 'Oia', country: 'Greece', locations: ['Oia, Greece'],
      address: 'Main Street, Oia 847 02', coverImage: IMG.santoriniDome, isFeatured: true, latitude: 36.4618, longitude: 25.3753,
      description: 'Cave suites and villas carved into the caldera, with a sunset terrace and infinity pool.' }),
    hotel({ id: 'h-lagoon', name: 'Lagoon Atoll Resort', city: 'Malé', country: 'Maldives', locations: ['Malé, Maldives'],
      coverImage: IMG.maldives, isFeatured: true, latitude: 4.1755, longitude: 73.5093,
      description: 'Overwater villas on a private lagoon, a seaplane ride from Malé.' }),
    hotel({ id: 'h-sliema', name: 'Sliema Marina Hotel', city: 'Sliema', country: 'Malta', locations: ['Sliema, Malta'], starRating: 4,
      address: 'Tower Road', coverImage: IMG.exterior, description: 'A modern hotel on the Sliema promenade.' }),
    hotel({ id: 'h-eko', name: 'Eko Bay Suites', city: 'Lagos', country: 'Nigeria', locations: ['Lagos, Nigeria'], starRating: 4,
      currency: 'NGN', address: 'Ozumba Mbadiwe Avenue, Victoria Island', coverImage: IMG.hotel2, latitude: 6.4281, longitude: 3.4219,
      description: 'Business-friendly suites on Victoria Island, priced in naira, with lagoon views and an airport shuttle.' }),
    hotel({ id: 'h-medina', name: 'Medina Riad Marrakech', city: 'Marrakech', country: 'Morocco', locations: [], starRating: 4,
      coverImage: IMG.hotel3, isActive: false, description: 'A courtyard riad in the medina. Closed for renovation.' }),
    // The demo shortlet host's two properties (lib/supabase.ts: DEMO_HOST).
    hotel({ id: 'h-haven', name: 'Lekki Haven', city: 'Lagos', country: 'Nigeria', locations: ['Lekki Haven, Lagos'], starRating: null, propertyType: 'shortlet',
      organizationId: DEMO_HOST.organization.id, currency: 'NGN', address: '14 Admiralty Way, Lekki Phase 1', coverImage: IMG.hotel3, latitude: 6.4478, longitude: 3.4723,
      description: 'Serviced apartments in Lekki Phase 1 with a pool, 24-hour power and self check-in.' }),
    hotel({ id: 'h-ikeja', name: 'The Duplex Ikeja', city: 'Lagos', country: 'Nigeria', locations: ['Ikeja GRA, Lagos'], starRating: null, propertyType: 'shortlet',
      organizationId: DEMO_HOST.organization.id, currency: 'NGN', address: '9 Oduduwa Crescent, GRA Ikeja', coverImage: IMG.exterior, latitude: 6.5833, longitude: 3.3547,
      description: 'A whole three-bedroom house in GRA Ikeja, ten minutes from the airport.' }),
  ]
  const svc = (hotelId: string, name: string, price: number, pricing: HotelService['pricing'], description = ''): HotelService =>
    ({ id: uid(), hotelId, name, description, price, pricing, isActive: true })
  return {
    hotels,
    settings: {
      'h-valletta': settings({ childFee: 25, teenFee: 40, taxRate: 18, taxLabel: 'VAT' }),
      'h-oia': settings({ checkInTime: '14:00', cancellationPolicy: 'Non-refundable within 14 days of arrival.',
        childFee: 40, teenFee: 60, taxRate: 13, taxLabel: 'VAT and stay tax' }),
      'h-lagoon': settings({ checkInTime: '14:00', checkOutTime: '12:00', childMaxAge: 11, cancellationPolicy: 'Free cancellation up to 30 days before arrival.',
        childFee: 75, teenFee: 120, taxRate: 17, taxLabel: 'GST and service charge' }),
      'h-sliema': settings({ petsAllowed: true, childFee: 15, teenFee: 25, taxRate: 18, taxLabel: 'VAT' }),
      'h-eko': settings({ checkInTime: '14:00', checkOutTime: '12:00', cancellationPolicy: 'Free cancellation up to 24 hours before arrival.',
        childFee: 22500, teenFee: 37500, taxRate: 7.5, taxLabel: 'VAT' }),
      'h-medina': settings({}),
      'h-haven': settings({ checkInTime: '14:00', checkOutTime: '12:00', cancellationPolicy: 'Free cancellation up to 48 hours before arrival.', freeCancellationHours: 48 }),
      'h-ikeja': settings({ checkInTime: '14:00', checkOutTime: '12:00', cancellationPolicy: 'Free cancellation up to 7 days before arrival.', freeCancellationHours: 168 }),
    },
    services: [
      svc('h-valletta', 'Airport transfer', 35, 'per_booking', 'Private car from Malta International Airport.'),
      svc('h-valletta', 'Breakfast', 18, 'per_guest_night'),
      svc('h-oia', 'Sunset boat trip', 90, 'per_guest'),
      svc('h-oia', 'Breakfast', 22, 'per_guest_night'),
      svc('h-lagoon', 'Seaplane transfer', 650, 'per_guest'),
      svc('h-lagoon', 'Spa credit', 120, 'per_booking'),
      svc('h-sliema', 'Parking', 15, 'per_night'),
      svc('h-eko', 'Airport pickup', 90000, 'per_booking', 'One-way private transfer from Murtala Muhammed Airport.'),
      svc('h-eko', 'Breakfast', 37500, 'per_guest_night'),
      svc('h-haven', 'Extra cleaning', 10000, 'per_booking', 'A full clean during your stay.'),
      svc('h-ikeja', 'Airport pickup', 15000, 'per_booking', 'A driver meets you at the airport.'),
    ],
    lookups: [
      list('bed_types', 'Bed types', ['1 king bed', '1 queen bed', '2 single beds', '1 king + 1 single', '2 king beds', 'Sofa bed']),
      list('room_views', 'Room views', ['Sea view', 'City view', 'Garden view', 'Mountain view', 'Courtyard']),
      list('cancellation_policies', 'Cancellation policies', [
        'Free cancellation up to 24 hours before arrival', 'Free cancellation up to 7 days before arrival', 'Non-refundable within 14 days of arrival',
      ]),
      list('service_categories', 'Service categories', ['Food and drink', 'Transport', 'Wellness', 'Stay extras']),
    ],
    amenities: [
      ['wifi', 'Wi-Fi', 'wifi', 'both'], ['pool', 'Pool', 'waves', 'hotel'], ['spa', 'Spa', 'sparkles', 'hotel'],
      ['gym', 'Gym', 'dumbbell', 'hotel'], ['parking', 'Parking', 'car', 'hotel'], ['breakfast', 'Breakfast', 'utensils', 'both'],
      ['ac', 'Air conditioning', 'wind', 'room'], ['tv', 'TV', 'tv', 'room'], ['sea-view', 'Sea view', 'mountain', 'room'],
    ].map(([code, name, icon, scope], i) => ({ id: `a-${code}`, code, name, icon, scope: scope as Amenity['scope'], sortOrder: i })),
  }
}

function list(code: string, name: string, labels: string[]): LookupList {
  return {
    code, name, description: null, isSystem: true,
    items: labels.map((label, i) => ({ id: uid(), listCode: code, code: slugify(label), label, sortOrder: i + 1, isActive: true, meta: {} })),
  }
}

function loadContent(): ContentDb {
  try {
    const raw = localStorage.getItem(CONTENT_KEY)
    if (raw) {
      const db = JSON.parse(raw) as ContentDb
      // Saved before Stage 7: take the pricing rules from the fresh demo data (or the defaults).
      if (Object.values(db.settings).some((s) => s.taxRate === undefined)) {
        const fresh = freshContent().settings
        for (const [id, s] of Object.entries(db.settings)) {
          if (s.taxRate !== undefined) continue
          const base = fresh[id] ?? settings({})
          for (const k of PRICING_KEYS) (s as unknown as Record<string, unknown>)[k] = base[k]
        }
        saveContent(db)
      }
      // Saved before Stage 10: currencies, payment options and the naira hotel; and before the demo shortlets.
      if (db.hotels.some((h) => !h.currency) || !db.hotels.some((h) => h.id === 'h-eko') || !db.hotels.some((h) => h.id === 'h-haven')) {
        const fresh = freshContent()
        for (const h of db.hotels) h.currency ??= 'USD'
        for (const s of Object.values(db.settings)) {
          s.acceptPayAtHotel ??= true; s.acceptOnlinePayment ??= true
          s.freeCancellationHours ??= 24; s.lateCancellationRefundPercent ??= 0
        }
        for (const h of fresh.hotels.filter((x) => !db.hotels.some((y) => y.id === x.id))) {
          db.hotels.push(h)
          db.settings[h.id] = fresh.settings[h.id] ?? settings({})
          db.services.push(...fresh.services.filter((s) => s.hotelId === h.id))
        }
        saveContent(db)
      }
      return db
    }
  } catch { /* storage unavailable */ }
  const db = freshContent()
  saveContent(db)
  return db
}
function saveContent(db: ContentDb) {
  try {
    localStorage.setItem(CONTENT_KEY, JSON.stringify(db))
  } catch (err) {
    if ((err as Error).name === 'QuotaExceededError') {
      throw new Error("This browser's demo storage is full. Delete some uploaded photos, or reset the demo data.")
    }
  }
}
export function resetDemoContent() { saveContent(freshContent()) }

/** Demo owner signup (Stage 18.4): the new property waits, inactive, for the main admin to approve it. */
export function demoAddPendingHotel(p: { name: string; slug: string; city: string; country: string; currency: string; propertyType?: PropertyType; organizationId?: string; phone?: string | null }) {
  const db = loadContent()
  if (db.hotels.some((h) => h.slug === p.slug)) throw new Error('That address is already taken: choose another')
  const id = `h-${uid()}`
  // Its own location, so room types added in the wizard belong to it; a wizard from step 1.
  db.hotels.push(hotel({ id, name: p.name, slug: p.slug, city: p.city, country: p.country, currency: p.currency, phone: p.phone ?? null, starRating: null, isActive: false,
    propertyType: p.propertyType ?? 'hotel', locations: [p.name], setup: { step: 1, submittedAt: null }, status: 'pending', organizationId: p.organizationId, createdAt: new Date().toISOString(),
    statusLog: [{ from: null, to: 'pending', reason: null, at: new Date().toISOString() }] }))
  // Stage 18.12: sample rooms, extras and policy, as app.seed_sample_property does (demo rooms are room types).
  const [standard, deluxe, breakfast, pickup] = SAMPLE_PRICES[p.currency.toUpperCase()] ?? SAMPLE_PRICES.default!
  const rooms = localDb.load()
  const now = new Date().toISOString()
  const sampleRoom = (name: string, price: number, capacity: number, beds: string, roomNumber: string, description: string): Room => ({
    id: uid(), name, location: p.name, category: 'standard', price, currency: p.currency, rating: 0, capacity, image: '', gallery: [], description,
    facilities: [], status: 'available', reopensOn: null, roomNumber, beds, checkInTime: null, checkOutTime: null, isActive: true, isSample: true, createdAt: now,
  })
  // A shortlet starts with one sample apartment instead (as Postgres).
  if (p.propertyType === 'shortlet') rooms.rooms.push({
    ...sampleRoom('Two-bedroom apartment', deluxe, 4, '2 queen beds', 'Unit 1', 'A whole apartment with two bedrooms, a living room, a kitchen, air conditioning and Wi-Fi.'), bedrooms: 2, bathrooms: 2,
  })
  else rooms.rooms.push(
    sampleRoom('Standard Room', standard, 2, '1 queen bed', '101', 'A comfortable room with a queen bed, air conditioning, a work desk and a private bathroom.'),
    sampleRoom('Deluxe Room', deluxe, 4, '1 king bed', '201', 'A larger room with a king bed, a seating area and a view. Room for a family of four.'),
  )
  localDb.save(rooms)
  db.services.push(
    p.propertyType === 'shortlet'
      ? { id: uid(), hotelId: id, name: 'Extra cleaning', description: 'A full clean during the stay.', price: pickup, pricing: 'per_booking', isActive: true, isSample: true }
      : { id: uid(), hotelId: id, name: 'Breakfast', description: 'Breakfast in the restaurant, each morning of the stay.', price: breakfast, pricing: 'per_guest_night', isActive: true, isSample: true },
    { id: uid(), hotelId: id, name: 'Airport pickup', description: 'A driver meets you at the airport and brings you to the property.', price: pickup, pricing: 'per_booking', isActive: true, isSample: true },
  )
  db.settings[id] = settings({ cancellationPolicy: SAMPLE_POLICY })
  db.hotels.find((h) => h.id === id)!.samplePolicy = true
  saveContent(db)
  return id
}

/** Delete a hotel with its rooms, extras and settings (Postgres: the cascades). */
export function demoRemoveHotel(id: string) {
  const db = loadContent()
  const h = findHotel(db, id)
  const rooms = localDb.load()
  rooms.rooms = rooms.rooms.filter((r) => !h.locations.includes(r.location))
  localDb.save(rooms)
  db.hotels = db.hotels.filter((x) => x.id !== id)
  db.services = db.services.filter((s) => s.hotelId !== id)
  delete db.settings[id]
  saveContent(db)
}

/** Mirrors app.sample_prices: standard room, deluxe room, breakfast (per guest per night), airport pickup. */
const SAMPLE_PRICES: Record<string, [number, number, number, number]> = {
  NGN: [35000, 55000, 5000, 15000], GHS: [600, 950, 80, 250], KES: [6000, 9500, 900, 3000], ZAR: [1200, 1900, 180, 450],
  GBP: [75, 120, 12, 35], EUR: [85, 130, 14, 38], default: [90, 140, 15, 40],
}
const SAMPLE_POLICY = "Free cancellation up to 48 hours before check-in. After that, the first night is charged. If you don't arrive, the whole stay is charged."

/** Read-only view of the demo content, for the public site's demo backend (public-api.ts). */
export function demoCatalog() {
  const db = loadContent()
  return { hotels: db.hotels, settings: db.settings, services: db.services, amenities: db.amenities }
}

/** In demo mode a room type is one of the dashboard's rooms; its photos are the room's gallery. */
const photoId = (roomId: string, i: number) => `${roomId}~${i}`
function parsePhotoId(id: string) {
  const at = id.lastIndexOf('~')
  return { roomId: id.slice(0, at), index: Number(id.slice(at + 1)) }
}
const toPhotos = (r: Room): RoomPhoto[] =>
  r.gallery.map((url, i) => ({ id: photoId(r.id, i), url, alt: r.name, sortOrder: i, stored: url.startsWith('data:') }))
const toRoomType = (r: Room): ContentRoomType => ({
  id: r.id, name: r.name, basePrice: r.price, roomCount: 1, images: [...r.gallery], photos: toPhotos(r), description: r.description,
  maxAdults: r.capacity, maxChildren: r.capacity >= 3 ? 1 : 0, beds: r.beds, sizeSqm: null, bedrooms: r.bedrooms ?? null, bathrooms: r.bathrooms ?? null, isActive: r.isActive !== false, isSample: !!r.isSample,
})

function demoHotel(db: ContentDb, h: DemoHotel): ContentHotel {
  const rooms = localDb.load().rooms.filter((r) => h.locations.includes(r.location))
  const { locations: _ignored, ...rest } = h
  return {
    ...rest, settings: db.settings[h.id] ?? settings({}), unitCount: rooms.length,
    minPrice: rooms.length ? Math.min(...rooms.map((r) => r.price)) : null,
  }
}

/** Mirrors app.setup_problems (supabase/migrations/20261210200000_setup_wizard.sql). */
function demoSetupProblems(db: ContentDb, h: DemoHotel): SetupProblem[] {
  const out: SetupProblem[] = []
  if (h.description.trim().length < 30) out.push({ step: 1, message: 'Describe the property in a sentence or two (at least 30 characters)' })
  if (!h.address.trim()) out.push({ step: 1, message: 'Add the street address' })
  // Demo mode: a room type is one bookable room, so "rooms" follow from the types.
  const types = localDb.load().rooms.filter((r) => h.locations.includes(r.location) && r.isActive !== false).sort((a, b) => a.name.localeCompare(b.name))
  const w = wordsFor(h.propertyType)
  if (types.length === 0) out.push({ step: 2, message: `Add at least one ${w.type} guests can book` })
  for (const t of types) if (!(t.price > 0)) out.push({ step: 4, message: `Set a nightly price for ${t.name}` })
  if (!(db.settings[h.id]?.cancellationPolicy ?? '').trim()) out.push({ step: 5, message: 'Write the cancellation policy guests will see' })
  // Stage 18.12 (demo rooms are room types, so there is no separate check for sample rooms).
  if (types.some((t) => t.isSample)) out.push({ step: 2, message: `Check the sample ${w.types}: edit them to match your property, keep them, or remove them` })
  if (db.services.some((s) => s.hotelId === h.id && s.isActive && s.isSample)) out.push({ step: 4, message: `Check the sample extras (${h.propertyType === 'shortlet' ? 'cleaning' : 'breakfast'}, airport pickup): edit their prices, keep them, or remove them` })
  if (h.samplePolicy && (db.settings[h.id]?.cancellationPolicy ?? '').trim()) out.push({ step: 5, message: 'Check the sample cancellation policy: edit it to match yours, or keep it' })
  return out.sort((a, b) => a.step - b.step)
}
function demoSamples(db: ContentDb, h: DemoHotel) {
  const types = localDb.load().rooms.filter((r) => h.locations.includes(r.location) && r.isSample).length
  return { roomTypes: types, rooms: types, services: db.services.filter((s) => s.hotelId === h.id && s.isSample).length, policy: !!h.samplePolicy }
}
function demoSetup(db: ContentDb, h: DemoHotel): HotelSetup | null {
  if (!h.setup) return null
  return { ...h.setup, status: demoStatus(h), problems: demoSetupProblems(db, h), samples: demoSamples(db, h) }
}

function findHotel(db: ContentDb, id: string) {
  const h = db.hotels.find((x) => x.id === id)
  if (!h) throw new Error('Property not found')
  return h
}

export interface HotelLogo { logoUrl: string | null; logoUploaded: boolean }

const LOGO_MAX_BYTES = 2 * 1024 * 1024

export function checkLogo(file: File): string | null {
  if (!PHOTO_TYPES.includes(file.type)) return `${file.name} is not a PNG, JPEG, WebP or AVIF image.`
  if (file.size > LOGO_MAX_BYTES) return `${file.name} is ${(file.size / 1048576).toFixed(1)} MB; a logo can be at most 2 MB.`
  return null
}

/** Shrink an uploaded photo so the demo's localStorage can hold a few of them (PNG keeps a logo's transparency). */
export async function downscale(file: File, max = 1200, type: 'image/jpeg' | 'image/png' = 'image/jpeg'): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} could not be read as an image.`) })
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL(type, 0.8)
}

function editRoomGallery(roomId: string, fn: (gallery: string[]) => string[]) {
  const db = localDb.load()
  const room = db.rooms.find((r) => r.id === roomId)
  if (!room) throw new Error('Room type not found')
  room.gallery = fn([...room.gallery])
  room.image = room.gallery[0] ?? ''
  localDb.save(db)
  return room
}

function sameLabel(items: { label: string; id: string }[], label: string, except?: string) {
  return items.some((i) => i.id !== except && i.label.trim().toLowerCase() === label.trim().toLowerCase())
}

const localContent: ContentApi = {
  async listHotels() {
    const db = loadContent()
    const mine = staffAuth.user?.hotelIds
    return latency(db.hotels.filter((h) => !mine || mine.includes(h.id)).map((h) => demoHotel(db, h)).sort((a, b) => a.name.localeCompare(b.name)))
  },
  async getHotel(id) {
    const db = loadContent()
    const h = findHotel(db, id)
    const { unitCount: _n, ...base } = demoHotel(db, h)
    const rooms = localDb.load().rooms.filter((r) => h.locations.includes(r.location))
    return latency({
      ...base,
      setup: demoSetup(db, h),
      roomTypes: rooms.map(toRoomType),
      services: db.services.filter((s) => s.hotelId === id).sort((a, b) => a.name.localeCompare(b.name)),
      amenities: db.amenities.filter((a) => a.scope !== 'room'),
    })
  },
  async updateHotel(id, patch) {
    const db = loadContent()
    const h = findHotel(db, id)
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new Error('The property needs a name.')
      if (db.hotels.some((x) => x.id !== id && x.name.toLowerCase() === patch.name!.trim().toLowerCase())) {
        throw new Error(`Another property is already called "${patch.name.trim()}". Hotel names must be unique.`)
      }
    }
    if (patch.propertyType !== undefined && patch.propertyType !== (h.propertyType ?? 'hotel') && staffAuth.user?.role !== 'main_admin' && demoStatus(h) !== 'pending') {
      throw new ApiRequestError(409, 'The property type is fixed once the property is live: ask Roomsville to change it')
    }
    if (patch.logoUrl && !/^https:\/\/\S+$/.test(patch.logoUrl)) throw new Error('The logo must be an https:// link.')
    // As the server: a link replaces an uploaded logo; null only clears a link.
    const next = { ...h, ...patch }
    if (patch.logoUrl) next.logoUploaded = false
    else if (patch.logoUrl === null && h.logoUploaded) next.logoUrl = h.logoUrl
    if (patch.currency !== undefined && patch.currency !== h.currency) {
      if (!/^[A-Z]{3}$/.test(patch.currency)) throw new Error('Choose a 3-letter currency code like USD or NGN.')
      // As in the database: prices already quoted stay true, so the currency is locked while stays are live.
      const rooms = new Set(localDb.load().rooms.filter((r) => h.locations.includes(r.location)).map((r) => r.id))
      const live = localDb.load().bookings.some((b) => rooms.has(b.roomId) && ['pending', 'confirmed', 'checked_in'].includes(b.status))
        || readDemoHolds().some((x) => rooms.has(x.roomId) && demoHoldIsLive(x))
      if (live) throw new Error(`${h.name} has live holds or confirmed bookings priced in ${h.currency}: its currency can change once none are left.`)
      if (!(db.settings[id]?.acceptPayAtHotel ?? true) && !(PAYSTACK_CURRENCIES as readonly string[]).includes(patch.currency)) {
        throw new Error(`Online payment isn't available in ${patch.currency}: turn pay at the property on first.`)
      }
      // Demo rooms carry their price's currency (with Supabase the hotel row is the only source).
      const all = localDb.load()
      for (const r of all.rooms) if (rooms.has(r.id)) r.currency = patch.currency
      localDb.save(all)
    }
    if (patch.isActive === false) next.isFeatured = false
    if (next.isFeatured && !next.isActive) throw new Error('Activate the property before featuring it.')
    const switched = patch.isActive !== undefined && patch.isActive !== h.isActive
    const to: PropertyStatus = patch.isActive ? 'active' : demoStatus(h) === 'pending' ? 'pending' : 'suspended'
    delete (next as Partial<DemoHotel>).isActive
    Object.assign(h, next)
    // The Active switch moves the status too (as hotel_tenancy does), and the change is logged.
    if (switched) applyStatus(h, to, null)
    saveContent(db)
    return latency(demoHotel(db, h))
  },
  async updateSettings(hotelId, patch) {
    const db = loadContent()
    const h = findHotel(db, hotelId)
    const next = { ...(db.settings[hotelId] ?? settings({})), ...patch, updatedAt: new Date().toISOString() }
    if (next.infantMaxAge >= next.childMaxAge) throw new Error('The infant age limit must be below the child age limit.')
    for (const k of ['infantFee', 'childFee', 'teenFee'] as const) {
      if (!(next[k] >= 0 && next[k] <= 10_000_000)) throw new Error('Child fees must be from 0 to 10,000,000.')
    }
    if (!next.acceptPayAtHotel && !next.acceptOnlinePayment) throw new Error('Keep at least one way to pay: pay at the property or online.')
    if (!next.acceptPayAtHotel && !(PAYSTACK_CURRENCIES as readonly string[]).includes(h.currency)) {
      throw new Error(`Online payment isn't available in ${h.currency} (Paystack charges NGN, GHS, ZAR, KES and USD): keep pay at the property on.`)
    }
    if (!Number.isInteger(next.freeCancellationHours) || next.freeCancellationHours < 0 || next.freeCancellationHours > 720) {
      throw new Error('Free cancellation must be a whole number of hours from 0 to 720.')
    }
    if (!Number.isInteger(next.lateCancellationRefundPercent) || next.lateCancellationRefundPercent < 0 || next.lateCancellationRefundPercent > 100) {
      throw new Error('The late refund must be a whole percentage from 0 to 100.')
    }
    if (!(next.taxRate >= 0 && next.taxRate <= 50)) throw new Error('Tax must be from 0% to 50%.')
    if (!next.taxLabel.trim()) throw new Error('Give the tax a name guests will recognise, e.g. VAT.')
    if (patch.cancellationPolicy !== undefined && patch.cancellationPolicy !== db.settings[hotelId]?.cancellationPolicy) h.samplePolicy = false
    db.settings[hotelId] = next
    saveContent(db)
    // The hotel's rooms show its arrival and departure times (as they do with Supabase).
    const rooms = localDb.load()
    for (const r of rooms.rooms) {
      if (h.locations.includes(r.location)) { r.checkInTime = next.checkInTime; r.checkOutTime = next.checkOutTime }
    }
    localDb.save(rooms)
    return latency(next)
  },
  async createService(hotelId, input) {
    const db = loadContent()
    findHotel(db, hotelId)
    const mine = db.services.filter((s) => s.hotelId === hotelId)
    if (mine.some((s) => s.name.toLowerCase() === input.name.trim().toLowerCase())) throw new Error(`This property already has a service called "${input.name.trim()}".`)
    const service: HotelService = { ...input, name: input.name.trim(), id: uid(), hotelId }
    db.services.push(service)
    saveContent(db)
    return latency(service)
  },
  async updateService(id, patch) {
    const db = loadContent()
    const s = db.services.find((x) => x.id === id)
    if (!s) throw new Error('Service not found')
    if (patch.name && db.services.some((x) => x.id !== id && x.hotelId === s.hotelId && x.name.toLowerCase() === patch.name!.trim().toLowerCase())) {
      throw new Error(`This property already has a service called "${patch.name.trim()}".`)
    }
    Object.assign(s, patch, { isSample: false })
    saveContent(db)
    return latency(s)
  },
  async deleteService(id) {
    const db = loadContent()
    db.services = db.services.filter((s) => s.id !== id)
    saveContent(db)
    await latency(null)
  },
  async uploadPhoto(roomTypeId, file) {
    const problem = checkPhoto(file)
    if (problem) throw new Error(problem)
    const url = await downscale(file)
    let room: Room
    try {
      room = editRoomGallery(roomTypeId, (g) => [...g, url])
    } catch (err) {
      if ((err as Error).name === 'QuotaExceededError') throw new Error("This browser's demo storage is full. Delete a photo first, or reset the demo data.")
      throw err
    }
    return latency(toPhotos(room).at(-1)!)
  },
  async movePhoto(id, sortOrder) {
    const { roomId, index } = parsePhotoId(id)
    const room = editRoomGallery(roomId, (g) => {
      const [url] = g.splice(index, 1)
      if (url === undefined) throw new Error('Photo not found')
      g.splice(Math.min(sortOrder, g.length), 0, url)
      return g
    })
    return latency(toPhotos(room)[Math.min(sortOrder, room.gallery.length - 1)]!)
  },
  async deletePhoto(id) {
    const { roomId, index } = parsePhotoId(id)
    editRoomGallery(roomId, (g) => {
      if (index >= g.length) throw new Error('Photo not found')
      return g.filter((_, i) => i !== index)
    })
    await latency(null)
  },
  async uploadLogo(hotelId, file) {
    const problem = checkLogo(file)
    if (problem) throw new Error(problem)
    const url = await downscale(file, 400, 'image/png')
    const db = loadContent()
    const h = findHotel(db, hotelId)
    Object.assign(h, { logoUrl: url, logoUploaded: true })
    try {
      saveContent(db)
    } catch (err) {
      if ((err as Error).name === 'QuotaExceededError') throw new Error("This browser's demo storage is full. Delete a photo first, or reset the demo data.")
      throw err
    }
    return latency({ logoUrl: url, logoUploaded: true })
  },
  async removeLogo(hotelId) {
    const db = loadContent()
    const h = findHotel(db, hotelId)
    if (!h.logoUploaded) throw new Error('This property has no uploaded logo.')
    Object.assign(h, { logoUrl: null, logoUploaded: false })
    saveContent(db)
    await latency(null)
  },
  async listLookups() { return latency(loadContent().lookups) },
  async createLookupItem(listCode, input) {
    const db = loadContent()
    const l = db.lookups.find((x) => x.code === listCode)
    if (!l) throw new Error(`Lookup list "${listCode}" not found`)
    if (sameLabel(l.items, input.label)) throw new Error(`"${input.label.trim()}" is already in this list.`)
    const item: LookupItem = {
      id: uid(), listCode, code: input.code ?? slugify(input.label), label: input.label.trim(),
      sortOrder: input.sortOrder ?? l.items.length + 1, isActive: input.isActive ?? true, meta: {},
    }
    l.items.push(item)
    saveContent(db)
    return latency(item)
  },
  async updateLookupItem(id, patch) {
    const db = loadContent()
    const l = db.lookups.find((x) => x.items.some((i) => i.id === id))
    const item = l?.items.find((i) => i.id === id)
    if (!l || !item) throw new Error('Lookup item not found')
    if (patch.label !== undefined && sameLabel(l.items, patch.label, id)) throw new Error('Another item in this list already has that label.')
    Object.assign(item, patch)
    saveContent(db)
    return latency(item)
  },
  async deleteLookupItem(id) {
    const db = loadContent()
    for (const l of db.lookups) l.items = l.items.filter((i) => i.id !== id)
    saveContent(db)
    await latency(null)
  },
  async listAmenities() { return latency([...loadContent().amenities].sort((a, b) => a.sortOrder - b.sortOrder)) },
  async createAmenity(input) {
    const db = loadContent()
    const code = input.code ?? slugify(input.name)
    if (db.amenities.some((a) => a.code === code)) throw new Error(`An amenity with the code "${code}" already exists.`)
    const amenity: Amenity = { icon: 'sparkles', scope: 'both', sortOrder: db.amenities.length, ...input, code, id: uid() }
    db.amenities.push(amenity)
    saveContent(db)
    return latency(amenity)
  },
  async updateAmenity(id, patch) {
    const db = loadContent()
    const a = db.amenities.find((x) => x.id === id)
    if (!a) throw new Error('Amenity not found')
    Object.assign(a, patch)
    saveContent(db)
    return latency(a)
  },
  async deleteAmenity(id) {
    const db = loadContent()
    db.amenities = db.amenities.filter((a) => a.id !== id)
    saveContent(db)
    await latency(null)
  },
  async setSetupStep(hotelId, step) {
    const db = loadContent()
    const h = findHotel(db, hotelId)
    if (!h.setup) throw new Error('This property has no setup wizard')
    h.setup = { ...h.setup, step }
    saveContent(db)
    return latency(demoSetup(db, h)!)
  },
  async submitForReview(hotelId) {
    const db = loadContent()
    const h = findHotel(db, hotelId)
    if (!h.setup) throw new Error('This property has no setup to submit')
    if (demoStatus(h) !== 'pending') throw new Error(`This property is already ${demoStatus(h)}`)
    const problems = demoSetupProblems(db, h)
    if (problems.length) throw new Error(`Not ready yet: ${problems.map((p) => p.message).join('; ')}`)
    if (!h.setup.submittedAt) {
      h.setup = { step: 6, submittedAt: new Date().toISOString() }
      saveContent(db)
      demoNotifyMainAdmins({
        kind: 'property_submitted', hotelId, bookingReference: null, title: `${h.name} is ready for review`,
        body: `${h.city}, ${h.country} · submitted by its team`, link: `/dashboard/hotels/${hotelId}`,
        source: 'db:hotel_setup.submitted', dedupeKey: `property_submitted:${hotelId}`,
      })
    }
    return latency(demoSetup(db, h)!)
  },
  async resolveSamples(hotelId, action) {
    const db = loadContent()
    const h = findHotel(db, hotelId)
    const rooms = localDb.load()
    const mine = rooms.rooms.filter((r) => h.locations.includes(r.location) && r.isSample)
    const services = db.services.filter((s) => s.hotelId === hotelId && s.isSample)
    const policy = !!h.samplePolicy
    if (action === 'keep') {
      for (const r of mine) r.isSample = false
      for (const s of services) s.isSample = false
    } else {
      rooms.rooms = rooms.rooms.filter((r) => !mine.includes(r))
      db.services = db.services.filter((s) => !services.includes(s))
      if (policy) db.settings[hotelId] = { ...(db.settings[hotelId] ?? settings({})), cancellationPolicy: '' }
    }
    h.samplePolicy = false
    localDb.save(rooms)
    saveContent(db)
    return latency({ action, roomTypes: mine.length, rooms: mine.length, services: services.length, policy, setup: demoSetup(db, h) })
  },
  async addProperty(input) {
    const db = loadContent()
    const slug = input.slug.trim().toLowerCase()
    if (!input.name.trim() || !input.city.trim() || !input.country.trim()) throw new ApiRequestError(400, 'The property name, its city and country are needed')
    if (RESERVED_SLUGS.includes(slug)) throw new ApiRequestError(409, `The address "${slug}" is reserved: choose another`)
    if (db.hotels.some((h) => h.slug === slug)) throw new ApiRequestError(409, `The address "${slug}" is already taken: choose another`)
    if (db.hotels.some((h) => h.name.toLowerCase() === input.name.trim().toLowerCase())) throw new ApiRequestError(409, `There is already a property called "${input.name.trim()}": add the branch or area to the name, like "${input.name.trim()} Ikeja"`)
    const started = db.hotels.filter((h) => h.organizationId === input.organizationId && demoStatus(h) === 'pending' && h.setup && !h.setup.submittedAt)
    if (started.length >= 5) throw new ApiRequestError(409, 'You have 5 properties still being set up: finish and submit one before adding another')
    // As refuse_locked_property: a paid plan covers so many properties, and a shortlet plan only shortlets.
    const org = staffAuth.user?.role === 'main_admin' ? undefined : staffAuth.user?.organizations?.find((o) => o.id === input.organizationId)
    const plan = org?.subscription === 'active' && org.plan && org.plan !== 'enterprise' ? org.plan : null
    if (plan && isShortletPlan(plan) && input.propertyType !== 'shortlet') throw new ApiRequestError(409, `The ${PLAN_NAME[plan]} plan is for shortlets only: move to Starter or Group on Billing, or talk to us`)
    if (plan && db.hotels.filter((h) => h.organizationId === input.organizationId).length >= PLAN_LIMITS[plan].properties) {
      throw new ApiRequestError(409, `The ${PLAN_NAME[plan]} plan covers ${PLAN_LIMITS[plan].properties} propert${PLAN_LIMITS[plan].properties === 1 ? 'y' : 'ies'}: choose a bigger plan on Billing to add more`)
    }
    const id = demoAddPendingHotel({ name: input.name.trim(), slug, city: input.city.trim(), country: input.country.trim(), currency: input.currency, organizationId: input.organizationId, propertyType: input.propertyType })
    if (org) staffAuth.demoChange((u) => ({ ...u, hotelIds: [...(u.hotelIds ?? []), id], hotelRoles: { ...u.hotelRoles, [id]: 'owner' } }))
    return latency({ id, slug, name: input.name.trim(), organizationId: input.organizationId, status: 'pending' as const })
  },
  async requestDomain(hotelId, domain) {
    const db = loadContent()
    const h = findHotel(db, hotelId)
    const org = staffAuth.user?.organizations?.find((o) => o.id === h.organizationId)
    if (org && !orgHas(org, 'custom_domain')) throw new ApiRequestError(409, 'Your own domain is part of the Scale and Enterprise plans')
    const host = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/:].*$/, '')
    if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host)) throw new ApiRequestError(400, 'Write the domain like yourname.com')
    if (db.hotels.some((x) => x.id !== hotelId && x.customDomain?.domain === host)) throw new ApiRequestError(409, `${host} is already used by another property`)
    if (h.customDomain?.domain !== host) h.customDomain = { domain: host, status: 'requested', connectedAt: null }
    saveContent(db)
    return latency(h.customDomain!)
  },
  async removeDomain(hotelId) {
    const db = loadContent()
    findHotel(db, hotelId).customDomain = null
    saveContent(db)
    return latency(undefined)
  },
  async connectDomain(hotelId) {
    const db = loadContent()
    const h = findHotel(db, hotelId)
    if (!h.customDomain) throw new ApiRequestError(404, 'That property has not asked for a domain')
    h.customDomain = { ...h.customDomain, status: 'connected', connectedAt: new Date().toISOString() }
    saveContent(db)
    return latency(h.customDomain)
  },
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

async function call<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET', body?: unknown) {
  return fetchAPI<T>(path, { method, body, token: await staffToken() })
}

const supabaseContent: ContentApi = {
  async listHotels() { return (await call<{ items: ContentHotel[] }>('/admin/hotels')).items },
  getHotel: (id) => call(`/admin/hotels/${id}`),
  updateHotel: (id, patch) => call(`/admin/hotels/${id}`, 'PATCH', patch),
  updateSettings: (id, patch) => call(`/admin/hotels/${id}/settings`, 'PATCH', patch),
  createService: (hotelId, input) => call(`/admin/hotels/${hotelId}/services`, 'POST', input),
  updateService: (id, patch) => call(`/admin/services/${id}`, 'PATCH', patch),
  deleteService: (id) => call(`/admin/services/${id}`, 'DELETE'),
  async uploadPhoto(roomTypeId, file, alt) {
    const problem = checkPhoto(file)
    if (problem) throw new Error(problem)
    const form = new FormData()
    form.append('file', file)
    if (alt) form.append('alt', alt)
    const token = await staffAuth.token()
    if (!token) throw new ApiRequestError(401, 'Your staff session has expired. Sign in again.')
    return fetchAPI(`/admin/room-types/${roomTypeId}/images`, { method: 'POST', form, token })
  },
  movePhoto: (id, sortOrder) => call(`/admin/room-images/${id}`, 'PATCH', { sortOrder }),
  deletePhoto: (id) => call(`/admin/room-images/${id}`, 'DELETE'),
  async uploadLogo(hotelId, file) {
    const problem = checkLogo(file)
    if (problem) throw new Error(problem)
    const form = new FormData()
    form.append('file', file)
    const token = await staffAuth.token()
    if (!token) throw new ApiRequestError(401, 'Your staff session has expired. Sign in again.')
    return fetchAPI(`/admin/hotels/${hotelId}/logo`, { method: 'POST', form, token })
  },
  removeLogo: (hotelId) => call(`/admin/hotels/${hotelId}/logo`, 'DELETE'),
  async listLookups() { return (await call<{ items: LookupList[] }>('/lookups')).items },
  createLookupItem: (list, input) => call(`/admin/lookups/${list}/items`, 'POST', input),
  updateLookupItem: (id, patch) => call(`/admin/lookup-items/${id}`, 'PATCH', patch),
  deleteLookupItem: (id) => call(`/admin/lookup-items/${id}`, 'DELETE'),
  async listAmenities() { return (await call<{ items: Amenity[] }>('/amenities')).items },
  createAmenity: (input) => call('/admin/amenities', 'POST', input),
  updateAmenity: (id, patch) => call(`/admin/amenities/${id}`, 'PATCH', patch),
  deleteAmenity: (id) => call(`/admin/amenities/${id}`, 'DELETE'),
  setSetupStep: (hotelId, step) => call(`/admin/hotels/${hotelId}/setup`, 'PATCH', { step }),
  submitForReview: (hotelId) => call(`/admin/hotels/${hotelId}/setup/submit`, 'POST'),
  resolveSamples: (hotelId, action) => call(`/admin/hotels/${hotelId}/samples`, 'POST', { action }),
  addProperty: (input) => call('/admin/properties', 'POST', input),
  requestDomain: (hotelId, domain) => call(`/admin/hotels/${hotelId}/domain`, 'PUT', { domain }),
  removeDomain: (hotelId) => call(`/admin/hotels/${hotelId}/domain`, 'DELETE'),
  connectDomain: (hotelId) => call(`/admin/properties/${hotelId}/domain/connect`, 'POST'),
}

export const content: ContentApi = isSupabaseConfigured ? supabaseContent : localContent
