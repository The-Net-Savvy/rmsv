/**
 * Time-limited holds (Stage 8). Reserving puts a status-1 hold on each requested room until the
 * server's `hold_minutes` run out; expired holds stop blocking by themselves. One hold per browser:
 * the browser id below goes with every call, and a new hold releases this browser's old one.
 * Same pattern as api.ts: the Edge Function, or a demo backend over localStorage.
 */
import { customerAuth, staffAuth } from './auth'
import { demoHoldIsLive, demoHoldMinutes, readDemoHolds, setDemoHoldMinutes, writeDemoHolds, type DemoHold } from './demo-holds'
import { ApiRequestError, fetchAPI } from './http'
import { publicApi } from './public-api'
import type { StaySearch } from './search'
import { isSupabaseConfigured } from './supabase'
import { toast } from './toast'
import type { Hold, HoldRequest, ReleasedHold } from './types'
import { uid } from './utils'

const CLIENT_KEY = 'roomsville:client-id'
const LAST_HOLD_KEY = 'roomsville:hold'

/** This browser's id (kept in localStorage). The server only accepts 8–64 of [A-Za-z0-9_-]. */
export function browserClientId(): string {
  try {
    const known = localStorage.getItem(CLIENT_KEY)
    if (known && /^[A-Za-z0-9_-]{8,64}$/.test(known)) return known
    const id = uid().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64).padEnd(8, '0')
    localStorage.setItem(CLIENT_KEY, id)
    return id
  } catch {
    return 'no-storage-browser' // storage blocked: holds still work, just not across reloads
  }
}

/** Where a hold came from, so an expired hold can send the guest back to the same room and stay. */
export interface HoldOrigin { holdGroup: string; roomTypeId: string; search: StaySearch }

export function rememberHold(origin: HoldOrigin) {
  try { localStorage.setItem(LAST_HOLD_KEY, JSON.stringify(origin)) } catch { /* ignore */ }
}
export function holdOrigin(group: string): HoldOrigin | null {
  try {
    const o = JSON.parse(localStorage.getItem(LAST_HOLD_KEY) ?? 'null') as HoldOrigin | null
    return o?.holdGroup === group ? o : null
  } catch { return null }
}

/** One toast per released hold, in the words guests see everywhere. */
export function announceReleased(released: ReleasedHold[]) {
  for (const r of released) toast.info(`${r.reference} at ${r.hotelName} is now cancelled for holding and opened for booking`)
}

export interface HoldApi {
  /** Hold rooms; releases this browser's previous hold (listed in `released`). 409 names how many rooms are left. */
  create(req: HoldRequest): Promise<Hold & { released: ReleasedHold[] }>
  /** A live hold of this browser or guest. 404 if it isn't theirs, 410 once expired or released. */
  get(group: string): Promise<Hold>
  /** Release a hold. Safe to repeat: an already released hold releases nothing. */
  release(group: string): Promise<ReleasedHold[]>
  holdMinutes(): Promise<number>
  /** Main admin only. */
  setHoldMinutes(minutes: number): Promise<number>
}

/* ---------------------------------------------------------------- demo (browser) */

const pad = (n: number) => String(n).padStart(2, '0')
const sum = (rows: DemoHold[], k: 'roomTotal' | 'childFees' | 'servicesTotal' | 'taxTotal' | 'total') =>
  Math.round(rows.reduce((s, r) => s + r[k] * 100, 0)) / 100

function demoMine(h: DemoHold) {
  const user = customerAuth.user
  return h.clientId === browserClientId() || (!!user && h.userId === user.id)
}

function demoHoldJson(rows: DemoHold[]): Hold {
  const first = rows[0]!
  const now = Date.now()
  const expiresAt = rows.map((r) => r.expiresAt).sort()[0]!
  return {
    holdGroup: first.group,
    status: rows.every((r) => demoHoldIsLive(r, now)) ? 'held'
      : rows.some((r) => !r.released && Date.parse(r.expiresAt) <= now) ? 'expired'
      : rows.every((r) => r.released) ? 'released' : 'changed',
    expiresAt,
    secondsLeft: Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000)),
    holdMinutes: demoHoldMinutes(),
    references: rows.map((r) => r.reference),
    hotel: first.hotel,
    roomType: first.roomType,
    checkIn: first.checkIn,
    checkOut: first.checkOut,
    rooms: rows.length,
    adults: rows.reduce((s, r) => s + r.adults, 0),
    children: rows.reduce((s, r) => s + r.childAges.length, 0),
    childAges: rows.flatMap((r) => r.childAges),
    roomTotal: sum(rows, 'roomTotal'), childFees: sum(rows, 'childFees'), servicesTotal: sum(rows, 'servicesTotal'),
    taxTotal: sum(rows, 'taxTotal'), total: sum(rows, 'total'),
  }
}

function demoRelease(all: DemoHold[], group?: string): { all: DemoHold[]; released: ReleasedHold[] } {
  const released: ReleasedHold[] = []
  const next = all.map((h) => {
    if (!demoHoldIsLive(h) || !demoMine(h) || (group && h.group !== group)) return h
    released.push({ reference: h.reference, hotelName: h.hotel.name, holdGroup: h.group })
    return { ...h, released: true }
  })
  return { all: next, released }
}

const localHolds: HoldApi = {
  async create(req) {
    const before = readDemoHolds()
    // As in the database: release the old hold first, and put it back if the new one can't be placed.
    const { all, released } = demoRelease(before)
    writeDemoHolds(all)
    try {
      const stay = { checkIn: req.checkIn, checkOut: req.checkOut, rooms: req.rooms, adults: req.adults, children: req.childAges.length, childAges: req.childAges }
      const room = await publicApi.getRoomType(req.roomTypeId, stay) // checks the stay; 404 for unknown rooms
      if (room.fitsParty === false) {
        throw new ApiRequestError(400, `${room.name} sleeps ${room.maxAdults} adults${room.maxChildren > 0 ? ` + ${room.maxChildren} children` : ''} per room: add rooms or pick a bigger room type`)
      }
      const free = room.availableRooms ?? 0
      if (free < req.rooms) {
        throw new ApiRequestError(409, free === 0 ? `No ${room.name} is left for those dates`
          : `Only ${free} ${room.name} ${free === 1 ? 'is' : 'are'} left for those dates (you asked for ${req.rooms}); nothing was held`)
      }
      const price = await publicApi.quote({ ...req, services: [] })
      const group = uid()
      const row: DemoHold = {
        group, clientId: browserClientId(), userId: customerAuth.user?.id ?? null, roomId: room.id,
        reference: `RV-${uid().replace(/[^a-f0-9]/gi, '').slice(0, 8).toUpperCase()}`,
        hotel: { id: room.hotel.id, slug: room.hotel.slug, name: room.hotel.name, city: room.hotel.city },
        roomType: { id: room.id, name: room.name, basePrice: Number(room.basePrice) },
        checkIn: req.checkIn, checkOut: req.checkOut, adults: req.adults, childAges: req.childAges,
        expiresAt: new Date(Date.now() + demoHoldMinutes() * 60_000).toISOString(), released: false,
        roomTotal: price.roomTotal, childFees: price.childFees, servicesTotal: price.servicesTotal, taxTotal: price.taxTotal, total: price.total,
      }
      writeDemoHolds([...readDemoHolds(), row])
      return { ...demoHoldJson([row]), released }
    } catch (err) {
      writeDemoHolds(before)
      throw err
    }
  },

  async get(group) {
    const rows = readDemoHolds().filter((h) => h.group === group)
    if (!rows.length || !rows.some(demoMine)) throw new ApiRequestError(404, 'Hold not found')
    const hold = demoHoldJson(rows)
    if (hold.status === 'expired') {
      const at = new Date(hold.expiresAt)
      throw new ApiRequestError(410, `This hold expired at ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC: choose your room and dates again`)
    }
    if (hold.status !== 'held') throw new ApiRequestError(410, 'This hold was released: choose your room and dates again')
    return hold
  },

  async release(group) {
    const { all, released } = demoRelease(readDemoHolds(), group)
    writeDemoHolds(all)
    return released
  },

  async holdMinutes() { return demoHoldMinutes() },
  async setHoldMinutes(minutes) {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw new ApiRequestError(400, '"holdMinutes" must be a whole number from 1 to 60')
    setDemoHoldMinutes(minutes)
    return minutes
  },
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

type Numeric = number | string
/** Postgres numerics can arrive as strings; the UI works in numbers. */
function holdFromServer<T extends Hold>(h: T): T {
  const n = (v: Numeric) => Number(v)
  return {
    ...h, roomTotal: n(h.roomTotal), childFees: n(h.childFees), servicesTotal: n(h.servicesTotal), taxTotal: n(h.taxTotal), total: n(h.total),
    roomType: { ...h.roomType, basePrice: n(h.roomType.basePrice) },
  }
}

const clientQuery = () => `clientId=${encodeURIComponent(browserClientId())}`

const supabaseHolds: HoldApi = {
  async create(req) {
    const hold = await fetchAPI<Hold & { released: ReleasedHold[] }>('/holds', {
      method: 'POST', body: { ...req, clientId: browserClientId() }, token: await customerAuth.token(),
    })
    return holdFromServer(hold)
  },
  async get(group) {
    return holdFromServer(await fetchAPI<Hold>(`/holds/${group}?${clientQuery()}`, { token: await customerAuth.token() }))
  },
  async release(group) {
    return (await fetchAPI<{ released: ReleasedHold[] }>(`/holds/${group}?${clientQuery()}`, { method: 'DELETE', token: await customerAuth.token() })).released
  },
  async holdMinutes() {
    return (await fetchAPI<{ holdMinutes: number }>('/config')).holdMinutes
  },
  async setHoldMinutes(minutes) {
    const token = await staffAuth.token()
    if (!token) throw new ApiRequestError(401, 'Your staff session has expired. Sign in again to change settings.')
    return (await fetchAPI<{ holdMinutes: number }>('/admin/config', { method: 'PATCH', body: { holdMinutes: minutes }, token })).holdMinutes
  },
}

export const holdApi: HoldApi = isSupabaseConfigured ? supabaseHolds : localHolds
