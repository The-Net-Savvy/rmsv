import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { readDemoSettings } from './demo-admin'
import { holdApi } from './hold'
import { fetchAPI } from './http'
import { publicApi } from './public-api'
import { isSupabaseConfigured } from './supabase'
import type { ContactSettings, HotelQuery, QuoteRequest, Stay } from './types'

const stayKey = (stay: Stay | null | undefined) =>
  stay ? [stay.checkIn, stay.checkOut, stay.rooms, stay.adults, stay.children] : null

export const hotelSearchQuery = (q: HotelQuery) => queryOptions({
  queryKey: ['public', 'hotels', { ...q, stay: stayKey(q.stay) }],
  queryFn: () => publicApi.searchHotels(q),
  placeholderData: keepPreviousData,
})

export const featuredHotelsQuery = () => queryOptions({
  queryKey: ['public', 'hotels', 'featured'],
  queryFn: () => publicApi.searchHotels({ featured: true, sort: 'rating', pageSize: 6 }),
})

export const publicHotelQuery = (idOrSlug: string, stay?: Stay | null) => queryOptions({
  queryKey: ['public', 'hotel', idOrSlug, stayKey(stay)],
  queryFn: () => publicApi.getHotel(idOrSlug, stay),
})

export const hotelsByIdsQuery = (ids: string[]) => queryOptions({
  queryKey: ['public', 'hotels', 'ids', ids],
  queryFn: () => publicApi.hotelsByIds(ids),
})

export const roomTypeQuery = (id: string, stay?: Stay | null) => queryOptions({
  queryKey: ['public', 'room-type', id, stayKey(stay)],
  queryFn: () => publicApi.getRoomType(id, stay),
})

export const roomCalendarQuery = (id: string, from: string, to: string) => queryOptions({
  queryKey: ['public', 'room-type', id, 'calendar', from, to],
  queryFn: () => publicApi.roomTypeCalendar(id, from, to),
  staleTime: 15_000,
})

export const locationsQuery = (q: string) => queryOptions({
  queryKey: ['public', 'locations', q.trim().toLowerCase()],
  queryFn: () => publicApi.locations(q),
  staleTime: 5 * 60_000,
})

export const hotelAmenitiesQuery = () => queryOptions({
  queryKey: ['public', 'amenities', 'hotel'],
  queryFn: () => publicApi.hotelAmenities(),
  staleTime: 10 * 60_000,
})

/** Server (or demo) price for a stay. Retries are off: a 400 names what to fix, retrying won't help. */
export const quoteQuery = (req: QuoteRequest) => queryOptions({
  queryKey: ['public', 'quote', req],
  queryFn: () => publicApi.quote(req),
  placeholderData: keepPreviousData,
  retry: false,
  staleTime: 15_000,
})

/** This browser's live hold. No retries: 404/410 say the hold is gone, which the page shows. */
export const holdQuery = (group: string) => queryOptions({
  queryKey: ['public', 'hold', group],
  queryFn: () => holdApi.get(group),
  retry: false,
  staleTime: Infinity, // the countdown runs locally from secondsLeft
  gcTime: 0,
})

/** How online payment works here: Paystack, simulated (demo / local dev) or not set up. */
export const paymentModeQuery = () => queryOptions({
  queryKey: ['config', 'payment-mode'],
  queryFn: () => holdApi.paymentMode(),
  staleTime: 5 * 60_000,
})

export const holdMinutesQuery = () => queryOptions({
  queryKey: ['config', 'hold-minutes'],
  queryFn: () => holdApi.holdMinutes(),
  staleTime: 60_000,
})

/** A confirmation by reference + email (or the signed-in guest's own). 404/400 name the problem. */
export const bookingQuery = (reference: string, email: string | null) => queryOptions({
  queryKey: ['booking', reference.toUpperCase(), email],
  queryFn: () => holdApi.findBooking(reference, email),
  retry: false,
})

/** Roomsville's contact details (Settings, Stage 14b), for the footer. */
export const contactQuery = () => queryOptions({
  queryKey: ['config', 'contact'],
  queryFn: async (): Promise<ContactSettings> => isSupabaseConfigured
    ? (await fetchAPI<{ contact?: ContactSettings }>('/config')).contact ?? { email: '', phone: '', address: '' }
    : readDemoSettings().contact,
  staleTime: 5 * 60_000,
})
