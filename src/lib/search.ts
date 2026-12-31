/**
 * The stay and hotel-search state lives in the URL, so a search can be shared, reloaded and
 * navigated back to. These helpers read it (TanStack Router `validateSearch`) and check a stay
 * with the same rules and messages as the server.
 */
import type { HotelQuery, HotelSort, PropertyType, Stay } from './types'
import { PROPERTY_TYPES } from './property-types'
import { site } from './tenant'
import { nightsBetween, todayISO } from './utils'

/** Stay fields as they appear in the URL. */
export interface StaySearch {
  checkIn?: string
  checkOut?: string
  rooms?: number
  adults?: number
  children?: number
  /** Child ages, comma-separated: "4,9". */
  ages?: string
}

export interface HotelsSearch extends StaySearch {
  q?: string
  sort?: HotelSort
  page?: number
  minPrice?: number
  maxPrice?: number
  /** The currency of the price filter (each hotel prices in its own). Default USD. */
  currency?: string
  minStars?: number
  amenities?: string
  /** Hotels, shortlets, guest houses or hostels only. */
  type?: PropertyType
}

const ISO = /^\d{4}-\d{2}-\d{2}$/
const SORTS: HotelSort[] = ['name', 'price_asc', 'price_desc', 'rating']

const str = (v: unknown, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const date = (v: unknown) => (typeof v === 'string' && ISO.test(v) ? v : undefined)
function int(v: unknown, min: number, max: number) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined
}

export function parseStaySearch(s: Record<string, unknown>): StaySearch {
  const ages = typeof s.ages === 'string' || typeof s.ages === 'number' ? String(s.ages) : undefined
  return {
    checkIn: date(s.checkIn),
    checkOut: date(s.checkOut),
    rooms: int(s.rooms, 1, 9),
    adults: int(s.adults, 1, 36),
    children: int(s.children, 0, 36),
    ages: ages && /^\d{1,2}(,\d{1,2})*$/.test(ages) ? ages : undefined,
  }
}

export function parseHotelsSearch(s: Record<string, unknown>): HotelsSearch {
  return {
    ...parseStaySearch(s),
    q: str(s.q),
    sort: SORTS.includes(s.sort as HotelSort) ? (s.sort as HotelSort) : undefined,
    page: int(s.page, 1, 10_000),
    minPrice: int(s.minPrice, 0, 1_000_000_000),
    maxPrice: int(s.maxPrice, 0, 1_000_000_000),
    currency: typeof s.currency === 'string' && /^[A-Z]{3}$/.test(s.currency) ? s.currency : undefined,
    minStars: int(s.minStars, 1, 5),
    type: PROPERTY_TYPES.find((p) => p.id === s.type)?.id,
    amenities: typeof s.amenities === 'string' && /^[a-z0-9-]+(,[a-z0-9-]+)*$/.test(s.amenities) ? s.amenities : undefined,
  }
}

/** Guests without dates: two adults, one room. */
export const DEFAULT_PARTY = { rooms: 1, adults: 2, children: 0 }

/** The stay in the URL, or null when it has no (complete) dates. */
export function stayFromSearch(s: StaySearch): Stay | null {
  if (!s.checkIn || !s.checkOut) return null
  const childAges = s.ages ? s.ages.split(',').map(Number) : []
  return {
    checkIn: s.checkIn,
    checkOut: s.checkOut,
    rooms: s.rooms ?? DEFAULT_PARTY.rooms,
    adults: s.adults ?? DEFAULT_PARTY.adults,
    children: s.children ?? childAges.length,
    childAges,
  }
}

/** Stay → URL fields (drops defaults so URLs stay short). */
export function staySearch(stay: Partial<Stay> | null | undefined): StaySearch {
  if (!stay) return {}
  return {
    checkIn: stay.checkIn,
    checkOut: stay.checkOut,
    rooms: stay.rooms && stay.rooms !== 1 ? stay.rooms : undefined,
    adults: stay.adults && stay.adults !== 2 ? stay.adults : undefined,
    children: stay.children ? stay.children : undefined,
    ages: stay.childAges?.length ? stay.childAges.join(',') : undefined,
  }
}

/** Same rules and wording as the server and the availability function. null = fine. */
export function stayProblem(stay: Partial<Stay>): string | null {
  if (!stay.checkIn || !stay.checkOut) return stay.checkIn || stay.checkOut ? 'Choose both a check-in and a check-out date.' : null
  if (stay.checkOut <= stay.checkIn) return 'Check-out must be after check-in.'
  if (stay.checkIn < todayISO()) return "Check-in can't be in the past."
  if (nightsBetween(stay.checkIn, stay.checkOut) > 30) return 'Stays can be at most 30 nights.'
  const rooms = stay.rooms ?? 1
  const adults = stay.adults ?? 2
  if (adults < rooms) return `Each room needs at least one adult (${rooms} rooms, ${adults} adults).`
  if ((stay.childAges?.length ?? 0) !== (stay.children ?? 0)) return 'Add the age of each child.'
  return null
}

/** URL search → API query. */
export function hotelQueryFrom(s: HotelsSearch, pageSize = 9): HotelQuery {
  return {
    q: s.q, sort: s.sort, page: s.page ?? 1, pageSize, minPrice: s.minPrice, maxPrice: s.maxPrice, currency: s.currency, minStars: s.minStars,
    amenities: s.amenities?.split(','), stay: stayFromSearch(s),
    type: s.type,
    // On Roomsville's own address the list is the marketplace; a single site lists everything it has.
    marketplace: site.kind === 'marketing' || undefined,
  }
}

export const nightsLabel = (n: number) => `${n} night${n === 1 ? '' : 's'}`
export const guestsLabel = (stay: Pick<Stay, 'adults' | 'children' | 'rooms'>) =>
  [
    `${stay.adults} adult${stay.adults === 1 ? '' : 's'}`,
    stay.children ? `${stay.children} child${stay.children === 1 ? '' : 'ren'}` : null,
    `${stay.rooms} room${stay.rooms === 1 ? '' : 's'}`,
  ].filter(Boolean).join(' · ')
