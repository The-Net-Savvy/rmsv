/**
 * Demo-mode storage for the admin operations (Stage 14a): the booking status log, money taken at the
 * desk and room blocks; and (Stage 14b) the team and platform settings. Kept apart from api.ts /
 * hold.ts so both can use them without an import cycle.
 */
import type { ActorKind, CalendarFeed, ContactSettings, DeskPaymentMethod, DeskStatus, OrgRole, OutsideDates, RoomBlock, StaffMember, StaffMembership } from './types'
import { DEMO_HOST } from './supabase'
import { uid } from './utils'

const LOG_KEY = 'roomsville:demo-status-log'
const PAYMENTS_KEY = 'roomsville:demo-desk-payments'
const BLOCKS_KEY = 'roomsville:demo-room-blocks'
const CALENDARS_KEY = 'roomsville:demo-calendars'
const STAFF_KEY = 'roomsville:demo-staff'
const SETTINGS_KEY = 'roomsville:demo-settings'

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

export const readAllDemoDeskPayments = () => read<DemoDeskPayment>(PAYMENTS_KEY)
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

/** Calendar sync: each demo room's feeds, the dates they brought in, and its link for other sites. */
export interface DemoCalendar {
  roomId: string; token: string | null; linkedAt: string | null
  feeds: (CalendarFeed & { url: string })[]; events: Omit<OutsideDates, 'clash'>[]
}
export const readDemoCalendars = () => read<DemoCalendar>(CALENDARS_KEY)
export const demoCalendar = (roomId: string): DemoCalendar =>
  readDemoCalendars().find((c) => c.roomId === roomId) ?? { roomId, token: null, linkedAt: null, feeds: [], events: [] }
export function saveDemoCalendar(c: DemoCalendar) { write(CALENDARS_KEY, [...readDemoCalendars().filter((x) => x.roomId !== c.roomId), c]) }
/** Is any night of [from, to) taken on another site? (`app.room_is_free` checks the same in Postgres.) */
export const demoRoomTakenElsewhere = (roomId: string, from: string, to: string) =>
  demoCalendar(roomId).events.some((e) => e.startsOn < to && from < e.endsOn)

/* ---------------------------------------------------------------- team (Stage 14b) */

/**
 * Demo staff (the signed-in demo manager is added as the main admin, and owner of the demo organization, on
 * first read). Demo mode has one organization, like a fresh install (Stage 18.3).
 */
export type DemoStaff = Omit<StaffMember, 'isMe'>
export const DEMO_ORG = { id: 'org-demo', name: 'Roomsville Demo' }
const member = (role: OrgRole, hotelIds: string[] = [], org = DEMO_ORG): StaffMembership[] => [{
  organizationId: org.id, organizationName: org.name, role, allProperties: role === 'owner' || hotelIds.length === 0,
  hotelIds: role === 'owner' ? [] : hotelIds,
}]
const DEMO_TEAM: DemoStaff[] = [
  { id: 'st-valletta', email: 'maria.vella@roomsville.test', fullName: 'Maria Vella', role: 'hotel_admin', hotelIds: ['h-valletta'],
    memberships: member('manager', ['h-valletta']), createdAt: '2026-02-03T09:00:00.000Z', lastSignInAt: '2026-12-06T08:12:00.000Z', invitePending: false },
  { id: 'st-eko', email: 'tunde.bakare@roomsville.test', fullName: 'Tunde Bakare', role: 'hotel_admin', hotelIds: ['h-eko'],
    memberships: member('front_desk', ['h-eko']), createdAt: '2026-04-21T09:00:00.000Z', lastSignInAt: '2026-12-05T17:40:00.000Z', invitePending: false },
]
export function readDemoStaff(me: { email: string; name: string }): DemoStaff[] {
  const raw = localStorage.getItem(STAFF_KEY)
  // Rows saved before Stage 18.3 have no memberships: hotel admins become managers of their hotels.
  let rows: DemoStaff[] = (raw ? read<DemoStaff>(STAFF_KEY) : DEMO_TEAM).map((r) => (r.memberships ? r
    : { ...r, memberships: r.role === 'main_admin' ? member('owner') : member('manager', r.hotelIds) }))
  if (!rows.some((r) => r.email.toLowerCase() === me.email.toLowerCase())) {
    rows = [{ id: 'st-me', email: me.email, fullName: me.name, role: 'main_admin', hotelIds: [], memberships: member('owner'),
      createdAt: '2026-01-09T23:00:00.000Z', lastSignInAt: new Date().toISOString(), invitePending: false }, ...rows]
    write(STAFF_KEY, rows)
  }
  return rows
}
/** The demo shortlet host's own team: they own their organization, not Roomsville's. */
const HOST_STAFF_KEY = 'roomsville:demo-host-staff'
export function readDemoHostStaff(): DemoStaff[] {
  const rows = read<DemoStaff>(HOST_STAFF_KEY)
  return rows.length ? rows : [{ id: 'st-host', email: DEMO_HOST.email, fullName: DEMO_HOST.name, role: 'hotel_admin', hotelIds: [], memberships: member('owner', [], DEMO_HOST.organization),
    createdAt: '2026-09-01T09:00:00.000Z', lastSignInAt: new Date().toISOString(), invitePending: false }]
}
export const writeDemoHostStaff = (rows: DemoStaff[]) => write(HOST_STAFF_KEY, rows)
/** Team members besides the first owner (app.org_team). */
export const demoTeamSize = (organizationId: string) => (organizationId === DEMO_HOST.organization.id ? readDemoHostStaff().length - 1 : 0)
/** Build a demo membership (exported for the demo team API). */
export const demoMembership = member
export const writeDemoStaff = (rows: DemoStaff[]) => write(STAFF_KEY, rows)

/* ---------------------------------------------------------------- platform settings (Stage 14b) */

export interface DemoSettings { onlinePayments: 'on' | 'off'; ownerSignup: 'on' | 'off'; contact: ContactSettings }
const DEFAULT_SETTINGS: DemoSettings = { onlinePayments: 'on', ownerSignup: 'on', contact: { email: 'hello@roomsville.test', phone: '+356 2100 0000', address: '' } }
export function readDemoSettings(): DemoSettings {
  try {
    const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<DemoSettings>
    return { onlinePayments: v.onlinePayments === 'off' ? 'off' : 'on', ownerSignup: v.ownerSignup === 'off' ? 'off' : 'on', contact: { ...DEFAULT_SETTINGS.contact, ...v.contact } }
  } catch { return DEFAULT_SETTINGS }
}
export function writeDemoSettings(v: DemoSettings) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(v)) } catch { /* storage unavailable */ }
}

/** "Reset demo data": the status log, desk payments, blocks, team and settings go back to the start. */
export function resetDemoAdmin() {
  // 'roomsville:demo-config' holds the demo hold minutes (lib/demo-holds.ts), set on the Settings page.
  try { for (const key of [LOG_KEY, PAYMENTS_KEY, BLOCKS_KEY, CALENDARS_KEY, STAFF_KEY, HOST_STAFF_KEY, SETTINGS_KEY, 'roomsville:demo-config']) localStorage.removeItem(key) } catch { /* storage unavailable */ }
}
