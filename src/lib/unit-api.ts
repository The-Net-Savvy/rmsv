/**
 * The unit calendar (every unit, day by day) and how each unit does. Same pattern as `api.ts`: Supabase reads
 * admin_unit_board / admin_unit_performance through the Edge Function; demo mode works them out from this browser's data.
 */
import { queryOptions } from '@tanstack/react-query'
import { demoMyRooms, latency, localDb, staffToken } from './api'
import { staffAuth } from './auth'
import { demoCatalog } from './content-api'
import { demoCalendar, readDemoBlocks } from './demo-admin'
import { ApiRequestError, fetchAPI } from './http'
import { orgHas } from './plans'
import { isSupabaseConfigured } from './supabase'
import type { Room, UnitPerformance, UnitRow, UnitStay } from './types'
import { addDays, nightsBetween, overlaps, parseISO, toISO } from './utils'

export interface UnitApi {
  /** Units with what fills their nights in [from, from + days). */
  board(from: string, days: number): Promise<UnitRow[]>
  /** Nights sold and earned per unit, both dates included. Needs a plan with analytics. */
  performance(from: string, to: string): Promise<UnitPerformance[]>
}

const hotelOf = (r: Room) => demoCatalog().hotels.find((h) => h.locations.includes(r.location))
const unitName = (r: Room) => r.roomNumber ?? r.name

const localUnits: UnitApi = {
  async board(from, days) {
    const to = toISO(addDays(parseISO(from), days))
    const { bookings, guests } = localDb.load()
    return latency(demoMyRooms().filter((r) => r.isActive !== false).flatMap((r): UnitRow[] => {
      const h = hotelOf(r)
      if (!h) return []
      const cal = demoCalendar(r.id)
      const stays: UnitStay[] = [
        ...bookings.filter((b) => b.roomId === r.id && b.status !== 'cancelled' && overlaps(b.checkIn, b.checkOut, from, to)).map((b) => ({
          startsOn: b.checkIn, endsOn: b.checkOut, kind: 'booking' as const, bookingId: b.id, reference: b.reference ?? null,
          label: guests.find((g) => g.id === b.guestId)?.fullName ?? 'Guest', status: b.status })),
        ...readDemoBlocks(r.id).filter((b) => overlaps(b.startsOn, b.endsOn, from, to)).map((b) => ({
          startsOn: b.startsOn, endsOn: b.endsOn, kind: 'blocked' as const, bookingId: null, reference: null, label: 'Blocked', status: null })),
        ...cal.events.filter((e) => overlaps(e.startsOn, e.endsOn, from, to)).map((e) => ({
          startsOn: e.startsOn, endsOn: e.endsOn, kind: 'outside' as const, bookingId: null, reference: null, label: cal.feeds.find((f) => f.id === e.feedId)?.name ?? 'Another site', status: null })),
      ].sort((a, b) => a.startsOn.localeCompare(b.startsOn))
      return [{ roomId: r.id, roomTypeId: r.id, hotelId: h.id, hotelName: h.name, name: unitName(r), typeName: r.name, status: r.status, stays }]
    }).sort((a, b) => a.hotelName.localeCompare(b.hotelName) || a.name.localeCompare(b.name)))
  },
  async performance(from, to) {
    const u = staffAuth.user
    if (u?.role !== 'main_admin' && !(u?.organizations ?? []).some((o) => orgHas(o, 'analytics'))) {
      throw new ApiRequestError(409, 'Earnings and analytics are part of the Business plan and up')
    }
    const end = toISO(addDays(parseISO(to), 1))
    const { bookings } = localDb.load()
    return latency(demoMyRooms().filter((r) => r.isActive !== false).flatMap((r): UnitPerformance[] => {
      const h = hotelOf(r)
      if (!h) return []
      const sold = bookings.filter((b) => b.roomId === r.id && !['cancelled', 'pending'].includes(b.status) && overlaps(b.checkIn, b.checkOut, from, end))
        .map((b) => {
          const nights = nightsBetween(b.checkIn > from ? b.checkIn : from, b.checkOut < end ? b.checkOut : end)
          return { nights, amount: (Number(b.total) * nights) / nightsBetween(b.checkIn, b.checkOut) }
        })
      return [{ roomId: r.id, hotelId: h.id, hotelName: h.name, name: unitName(r), typeName: r.name, currency: r.currency ?? 'USD', days: nightsBetween(from, end),
        nights: sold.reduce((s, x) => s + x.nights, 0), stays: sold.length, amount: Math.round(sold.reduce((s, x) => s + x.amount, 0) * 100) / 100 }]
    }).sort((a, b) => b.nights - a.nights || a.name.localeCompare(b.name)))
  },
}

const supabaseUnits: UnitApi = {
  board: async (from, days) => (await fetchAPI<{ items: UnitRow[] }>(`/admin/units/board?from=${from}&days=${days}`, { token: await staffToken() })).items,
  performance: async (from, to) => (await fetchAPI<{ items: UnitPerformance[] }>(`/admin/units/performance?from=${from}&to=${to}`, { token: await staffToken() })).items
    .map((u) => ({ ...u, amount: Number(u.amount) })),
}

export const unitApi: UnitApi = isSupabaseConfigured ? supabaseUnits : localUnits
// Under 'bookings', so every booking change refreshes them.
export const unitBoardQuery = (from: string, days: number) => queryOptions({ queryKey: ['bookings', 'unit-board', from, days], queryFn: () => unitApi.board(from, days) })
export const unitPerformanceQuery = (from: string, to: string) => queryOptions({ queryKey: ['bookings', 'unit-performance', from, to], queryFn: () => unitApi.performance(from, to) })
