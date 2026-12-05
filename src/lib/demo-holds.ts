/**
 * Demo-mode holds, kept in this browser's localStorage. They follow the database rules
 * (supabase/migrations/20261205150000_reservation_holds.sql): a live hold blocks its room like a
 * booking, an expired one stops blocking at once, and a released one never blocks.
 * No imports from the API modules, so public-api.ts can read holds without a cycle.
 */
import type { Hold } from './types'
import { overlaps } from './utils'

export interface DemoHold {
  group: string
  clientId: string
  userId: string | null
  roomId: string
  reference: string
  hotel: Hold['hotel']
  roomType: Hold['roomType']
  checkIn: string
  checkOut: string
  adults: number
  childAges: number[]
  expiresAt: string
  released: boolean
  roomTotal: number
  childFees: number
  servicesTotal: number
  taxTotal: number
  total: number
}

const HOLDS_KEY = 'roomsville:demo-holds'
const CONFIG_KEY = 'roomsville:demo-config'

export function readDemoHolds(): DemoHold[] {
  try { return JSON.parse(localStorage.getItem(HOLDS_KEY) ?? '[]') as DemoHold[] } catch { return [] }
}

export function writeDemoHolds(holds: DemoHold[]) {
  // Keep the list short: released and long-expired holds only matter for a day.
  const cutoff = Date.now() - 864e5
  const kept = holds.filter((h) => Date.parse(h.expiresAt) > cutoff)
  try { localStorage.setItem(HOLDS_KEY, JSON.stringify(kept)) } catch { /* storage full or blocked */ }
}

export const demoHoldIsLive = (h: DemoHold, now = Date.now()) => !h.released && Date.parse(h.expiresAt) > now

/** Is this room held by anyone for any night of [from, to)? */
export function demoRoomHeld(roomId: string, from: string, to: string) {
  return readDemoHolds().some((h) => h.roomId === roomId && demoHoldIsLive(h) && overlaps(h.checkIn, h.checkOut, from, to))
}

/** Hold duration in minutes (the server's `hold_minutes` setting): 1–60, default 15. */
export function demoHoldMinutes(): number {
  try {
    const v = Number((JSON.parse(localStorage.getItem(CONFIG_KEY) ?? '{}') as { holdMinutes?: number }).holdMinutes)
    return Number.isInteger(v) && v >= 1 && v <= 60 ? v : 15
  } catch { return 15 }
}

export function setDemoHoldMinutes(minutes: number) {
  try { localStorage.setItem(CONFIG_KEY, JSON.stringify({ holdMinutes: minutes })) } catch { /* ignore */ }
}
