import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import type { BookingSearch, BookingStatus, GuestSearch, NewBooking, NewGuest, NewRoom } from './types'

export const roomsQuery = () => queryOptions({ queryKey: ['rooms'], queryFn: () => api.listRooms() })
export const roomQuery = (id: string) => queryOptions({ queryKey: ['rooms', id], queryFn: () => api.getRoom(id) })
/** Desk lists come one page at a time. Everything under ['bookings'] / ['guests'] refreshes together. */
export const guestSearchQuery = (q: GuestSearch) => queryOptions({ queryKey: ['guests', 'search', q], queryFn: () => api.searchGuests(q) })
export const bookingSearchQuery = (q: BookingSearch) => queryOptions({ queryKey: ['bookings', 'search', q], queryFn: () => api.searchBookings(q) })
export const deskOverviewQuery = () => queryOptions({ queryKey: ['bookings', 'overview'], queryFn: () => api.deskOverview() })
/** What the pages open on; the route loaders fetch the same. */
export const BOOKINGS_START = { filter: 'upcoming', q: '', page: 1, pageSize: 8 } satisfies BookingSearch
export const GUESTS_START = { q: '', page: 1, pageSize: 6 } satisfies GuestSearch
export const roomStaysQuery = (roomId: string) => bookingSearchQuery({ filter: 'scheduled', roomId, pageSize: 50 })

export function useCreateRoom() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: NewRoom) => api.createRoom(input),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['rooms'] }), qc.invalidateQueries({ queryKey: ['public'] })]),
  })
}

export function useUpdateRoom() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<NewRoom> }) => api.updateRoom(id, patch),
    // Bookings embed their room, so refresh them too.
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['rooms'] }), qc.invalidateQueries({ queryKey: ['bookings'] }), qc.invalidateQueries({ queryKey: ['public'] })]),
  })
}

export function useCreateGuest() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: NewGuest) => api.createGuest(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['guests'] }),
  })
}

export function useCreateBooking() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: NewBooking) => api.createBooking(input),
    onSuccess: () => Promise.all([['bookings'], ['guests'], ['public']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })
}

export function useUpdateBookingStatus() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: BookingStatus }) => api.updateBookingStatus(id, status),
    onSuccess: () => Promise.all([['bookings'], ['guests'], ['public']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })
}
