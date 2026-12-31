/**
 * Calendar sync (iCal): a room follows calendars from Airbnb, Booking.com and others, and gives them its own link.
 * Same pattern as `api.ts`. In demo mode nothing is fetched: a new calendar brings in a few sample dates.
 */
import { latency, localDb, staffToken } from './api'
import { demoCalendar, readDemoCalendars, saveDemoCalendar } from './demo-admin'
import { staffAuth } from './auth'
import { orgHas } from './plans'
import { ApiRequestError, fetchAPI } from './http'
import { functionsUrl, isSupabaseConfigured } from './supabase'
import type { CalendarSync, OutsideDates } from './types'
import { addDays, overlaps, toISO, todayISO, uid } from './utils'

export interface CalendarSyncApi {
  get(roomId: string): Promise<CalendarSync>
  addFeed(roomId: string, input: { url: string; name: string }): Promise<CalendarSync>
  syncFeed(id: string): Promise<CalendarSync>
  removeFeed(id: string): Promise<void>
  /** Make the room's link, or replace it (the old one stops working). */
  link(roomId: string, renew: boolean): Promise<CalendarSync>
}

/** The address other sites read. Dates only: no guest, price or reference. */
export const calendarLinkUrl = (token: string) => `${functionsUrl ?? 'https://demo.roomsville.example'}/calendar/${token}.ics`

/* ---------------------------------------------------------------- demo (browser) */

const problem = (status: number, message: string) => new ApiRequestError(status, message)
const SITES: [RegExp, string][] = [
  [/(^|\.)airbnb\./, 'Airbnb'], [/(^|\.)booking\.com$/, 'Booking.com'], [/(^|\.)(vrbo|homeaway)\./, 'Vrbo'], [/(^|\.)expedia\./, 'Expedia'],
  [/(^|\.)agoda\./, 'Agoda'], [/(^|\.)tripadvisor\./, 'Tripadvisor'], [/(^|\.)google\.com$/, 'Google Calendar'],
]

function demoState(roomId: string): CalendarSync {
  const cal = demoCalendar(roomId)
  const bookings = localDb.load().bookings.filter((b) => b.roomId === roomId && b.status !== 'cancelled')
  const events: OutsideDates[] = cal.events.filter((e) => e.endsOn > todayISO()).map((e) => {
    const b = e.kind === 'reserved' ? bookings.find((x) => overlaps(x.checkIn, x.checkOut, e.startsOn, e.endsOn)) : undefined
    return { ...e, clash: b ? { bookingId: b.id, reference: b.reference ?? '', checkIn: b.checkIn, checkOut: b.checkOut } : null }
  }).sort((a, b) => a.startsOn.localeCompare(b.startsOn))
  return {
    link: cal.token ? { token: cal.token, createdAt: cal.linkedAt!, lastReadAt: null } : null,
    feeds: cal.feeds.map(({ url: _url, ...f }) => f), events,
  }
}
const demoFeed = (id: string) => {
  const cal = readDemoCalendars().find((c) => c.feeds.some((f) => f.id === id))
  if (!cal) throw problem(404, 'Calendar not found (it may have been removed)')
  return cal
}

const demoMaySync = () => {
  const o = staffAuth.user?.role === 'main_admin' ? undefined : staffAuth.user?.organizations?.[0]
  if (o && !orgHas(o, 'calendar_sync')) throw problem(409, 'Calendar sync is part of the Business plan and up')
}

const localCalendars: CalendarSyncApi = {
  async get(roomId) { return latency(demoState(roomId)) },
  async addFeed(roomId, input) {
    let url: URL
    try { url = new URL(input.url.trim().replace(/^webcals?:\/\//i, 'https://')) } catch { throw problem(422, 'That is not a link: paste the whole address, starting with https://') }
    demoMaySync()
    if (url.protocol !== 'https:') throw problem(422, 'The calendar link must start with https://')
    const cal = demoCalendar(roomId)
    if (cal.feeds.some((f) => f.url === url.href)) throw problem(409, 'That calendar is already followed here')
    if (cal.feeds.length >= 5) throw problem(409, 'A room can follow at most 5 calendars: remove one first')
    const id = uid()
    const at = (n: number) => toISO(addDays(new Date(), n + cal.feeds.length * 3))
    saveDemoCalendar({
      ...cal,
      feeds: [...cal.feeds, {
        id, url: url.href, host: url.hostname, name: input.name.trim() || (SITES.find(([re]) => re.test(url.hostname))?.[1] ?? url.hostname.replace(/^www\./, '').slice(0, 40)),
        lastSyncedAt: new Date().toISOString(), failingSince: null, lastError: null,
      }],
      events: [...cal.events, ...([[12, 15, 'reserved'], [27, 31, 'reserved'], [48, 50, 'closed']] as const)
        .map(([from, to, kind]) => ({ id: uid(), feedId: id, startsOn: at(from), endsOn: at(to), kind }))],
    })
    return latency(demoState(roomId))
  },
  async syncFeed(id) {
    const cal = demoFeed(id)
    saveDemoCalendar({ ...cal, feeds: cal.feeds.map((f) => (f.id === id ? { ...f, lastSyncedAt: new Date().toISOString() } : f)) })
    return latency(demoState(cal.roomId))
  },
  async removeFeed(id) {
    const cal = demoFeed(id)
    saveDemoCalendar({ ...cal, feeds: cal.feeds.filter((f) => f.id !== id), events: cal.events.filter((e) => e.feedId !== id) })
    return latency(undefined)
  },
  async link(roomId, renew) {
    const cal = demoCalendar(roomId)
    demoMaySync()
    if (!cal.token || renew) saveDemoCalendar({ ...cal, token: (crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', ''), linkedAt: new Date().toISOString() })
    return latency(demoState(roomId))
  },
}

/* ---------------------------------------------------------------- Supabase */

async function call<T>(path: string, options: { method?: 'POST' | 'DELETE'; body?: unknown } = {}): Promise<T> {
  return fetchAPI<T>(path, { ...options, token: await staffToken() })
}
const supabaseCalendars: CalendarSyncApi = {
  async get(roomId) { return call<CalendarSync>(`/admin/rooms/${roomId}/calendar-sync`) },
  async addFeed(roomId, { url, name }) {
    return call<CalendarSync>(`/admin/rooms/${roomId}/calendar-feeds`, { method: 'POST', body: { url, ...(name.trim() ? { name } : {}) } })
  },
  async syncFeed(id) { return call<CalendarSync>(`/admin/calendar-feeds/${id}/sync`, { method: 'POST' }) },
  async removeFeed(id) { await call(`/admin/calendar-feeds/${id}`, { method: 'DELETE' }) },
  async link(roomId, renew) { return call<CalendarSync>(`/admin/rooms/${roomId}/calendar-link`, { method: 'POST', body: { renew } }) },
}

export const calendarSyncApi: CalendarSyncApi = isSupabaseConfigured ? supabaseCalendars : localCalendars
