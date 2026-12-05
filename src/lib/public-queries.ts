import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { publicApi } from './public-api'
import type { HotelQuery, Stay } from './types'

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
