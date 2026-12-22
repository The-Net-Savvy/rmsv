import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { calendarSyncApi } from './calendar-sync-api'
import { adminApi } from './admin-api'
import type { DeskBookingInput, DeskPaymentMethod, GuestPatch, RoomTypeInput, UnitInput, UnitPatch } from './types'

export const bookingDetailQuery = (id: string) => queryOptions({ queryKey: ['bookings', id, 'detail'], queryFn: () => adminApi.bookingDetail(id) })
export const roomCalendarQuery = (roomId: string, from: string, to: string) =>
  queryOptions({ queryKey: ['rooms', roomId, 'calendar', from, to], queryFn: () => adminApi.roomCalendar(roomId, from, to) })

export const calendarSyncQuery = (roomId: string) =>
  queryOptions({ queryKey: ['rooms', roomId, 'calendar-sync'], queryFn: () => calendarSyncApi.get(roomId) })

/** Anything that changes bookings or rooms: the desk lists, room calendars, hotel pages and the public site. */
function useInvalidating<A, R>(fn: (a: A) => Promise<R>, keys: string[][]) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  })
}

const BOOKING_KEYS = [['bookings'], ['rooms'], ['guests'], ['public'], ['notifications']]
const ROOM_KEYS = [['rooms'], ['hotels'], ['bookings'], ['public']]

export const useCreateDeskBooking = () => useInvalidating((input: DeskBookingInput) => adminApi.createBooking(input), BOOKING_KEYS)
export const useRecordPayment = () => useInvalidating(
  ({ bookingId, amount, method }: { bookingId: string; amount: number; method: DeskPaymentMethod }) => adminApi.recordPayment(bookingId, amount, method),
  [['bookings']],
)
export const useAddBlock = () => useInvalidating(
  ({ roomId, startsOn, endsOn, reason }: { roomId: string; startsOn: string; endsOn: string; reason: string }) => adminApi.addBlock(roomId, { startsOn, endsOn, reason }),
  ROOM_KEYS,
)
export const useRemoveBlock = () => useInvalidating((id: string) => adminApi.removeBlock(id), ROOM_KEYS)
export const useAddCalendar = () => useInvalidating(
  ({ roomId, url, name }: { roomId: string; url: string; name: string }) => calendarSyncApi.addFeed(roomId, { url, name }), ROOM_KEYS,
)
export const useSyncCalendar = () => useInvalidating((id: string) => calendarSyncApi.syncFeed(id), [...ROOM_KEYS, ['notifications']])
export const useRemoveCalendar = () => useInvalidating((id: string) => calendarSyncApi.removeFeed(id), ROOM_KEYS)
export const useCalendarLink = () => useInvalidating(({ roomId, renew }: { roomId: string; renew: boolean }) => calendarSyncApi.link(roomId, renew), [['rooms']])
export const useCreateRoomType = () => useInvalidating(
  ({ hotelId, input }: { hotelId: string; input: RoomTypeInput }) => adminApi.createRoomType(hotelId, input), ROOM_KEYS,
)
export const useUpdateRoomType = () => useInvalidating(
  ({ id, patch }: { id: string; patch: Partial<RoomTypeInput> }) => adminApi.updateRoomType(id, patch), ROOM_KEYS,
)
export const useAddUnit = () => useInvalidating(({ roomTypeId, input }: { roomTypeId: string; input: UnitInput }) => adminApi.addUnit(roomTypeId, input), ROOM_KEYS)
export const useUpdateUnit = () => useInvalidating(({ roomId, patch }: { roomId: string; patch: UnitPatch }) => adminApi.updateUnit(roomId, patch), ROOM_KEYS)
export const useUpdateGuest = () => useInvalidating(({ id, patch }: { id: string; patch: GuestPatch }) => adminApi.updateGuest(id, patch), [['guests'], ['bookings']])
