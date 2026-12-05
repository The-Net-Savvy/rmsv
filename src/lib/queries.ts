import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import type { BookingStatus, NewBooking, NewGuest, NewRoom } from './types'

export const roomsQuery = () => queryOptions({ queryKey: ['rooms'], queryFn: () => api.listRooms() })
export const roomQuery = (id: string) => queryOptions({ queryKey: ['rooms', id], queryFn: () => api.getRoom(id) })
export const guestsQuery = () => queryOptions({ queryKey: ['guests'], queryFn: () => api.listGuests() })
export const bookingsQuery = () => queryOptions({ queryKey: ['bookings'], queryFn: () => api.listBookings() })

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
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['bookings'] }), qc.invalidateQueries({ queryKey: ['public'] })]),
  })
}

export function useUpdateBookingStatus() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: BookingStatus }) => api.updateBookingStatus(id, status),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['bookings'] }), qc.invalidateQueries({ queryKey: ['public'] })]),
  })
}
