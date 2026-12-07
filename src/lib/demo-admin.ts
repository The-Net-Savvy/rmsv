/**
 * Demo-mode storage for the admin operations (Stage 14a): the booking status log, money taken at the
 * desk and room blocks. Kept apart from api.ts / hold.ts so both can write the log without a cycle.
 */
import type { ActorKind, DeskPaymentMethod, DeskStatus, RoomBlock } from './types'
import { uid } from './utils'

const LOG_KEY = 'roomsville:demo-status-log'
const PAYMENTS_KEY = 'roomsville:demo-desk-payments'
const BLOCKS_KEY = 'roomsville:demo-room-blocks'

export interface DemoLogRow { id: string; bookingId: string; fromStatus: DeskStatus | null; toStatus: DeskStatus; actorKind: ActorKind; actorName: string | null; createdAt: string }
export interface DemoDeskPayment { id: string; bookingId: string; amount: number; currency: string; method: DeskPaymentMethod; recordedByName: string | null; createdAt: string }
export interface DemoBlock extends RoomBlock { roomId: string }

function read<T>(key: string): T[] {
  try { return JSON.parse(localStorage.getItem(key) ?? '[]') as T[] } catch { return [] }
}
function write<T>(key: string, rows: T[]) {
  try { localStorage.setItem(key, JSON.stringify(rows)) } catch { /* storage full or unavailable */ }
}

export const readDemoLog = (bookingId: string) => read<DemoLogRow>(LOG_KEY).filter((r) => r.bookingId === bookingId)
/** One status change, as the database trigger records it. Same status in and out is not a change. */
export function logDemoStatus(bookingId: string, fromStatus: DeskStatus | null, toStatus: DeskStatus, actorKind: ActorKind, actorName: string | null) {
  if (fromStatus === toStatus) return
  write(LOG_KEY, [...read<DemoLogRow>(LOG_KEY), { id: uid(), bookingId, fromStatus, toStatus, actorKind, actorName, createdAt: new Date().toISOString() }])
}

export const readDemoDeskPayments = (bookingId: string) => read<DemoDeskPayment>(PAYMENTS_KEY).filter((p) => p.bookingId === bookingId)
export function addDemoDeskPayment(p: Omit<DemoDeskPayment, 'id' | 'createdAt'>) {
  const row = { ...p, id: uid(), createdAt: new Date().toISOString() }
  write(PAYMENTS_KEY, [...read<DemoDeskPayment>(PAYMENTS_KEY), row])
  return row
}

export const readDemoBlocks = (roomId?: string) => read<DemoBlock>(BLOCKS_KEY).filter((b) => !roomId || b.roomId === roomId)
export function writeDemoBlocks(rows: DemoBlock[]) { write(BLOCKS_KEY, rows) }
/** Is any night of [from, to) blocked on this demo room? */
export const demoRoomBlocked = (roomId: string, from: string, to: string) =>
  readDemoBlocks(roomId).some((b) => b.startsOn < to && from < b.endsOn)

/** "Reset demo data": the status log, desk payments and blocks go back to empty with the bookings. */
export function resetDemoAdmin() {
  try { for (const key of [LOG_KEY, PAYMENTS_KEY, BLOCKS_KEY]) localStorage.removeItem(key) } catch { /* storage unavailable */ }
}
