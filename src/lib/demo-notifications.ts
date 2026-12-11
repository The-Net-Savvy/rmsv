/**
 * Demo-mode notifications (Stage 13): the same events and rules as the database triggers in
 * `20261207150000_notifications.sql`, kept in localStorage. "Realtime" is a window event in this tab
 * and the `storage` event in other tabs, so a booking made in one tab pops up in the dashboard in another.
 */
import { DEMO_STAFF } from './supabase'
import { STAFF_NOTIFICATION_KINDS, type AppNotification, type NotificationKind, type Role, type StaffNotificationKind } from './types'

const KEY = 'roomsville:demo-notifications'
const STAFF_KEY = 'roomsville:demo-staff'
const SETTINGS_KEY = 'roomsville:demo-notify-settings'
export const DEMO_NOTIFICATION_EVENT = 'roomsville:notification'

export interface DemoNotification extends AppNotification { userId: string; dedupeKey: string; actorId: string | null }
export interface DemoStaff { id: string; email: string; name: string; role: Role }

const read = <T,>(key: string, fallback: T): T => {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback } catch { return fallback }
}
const write = (key: string, value: unknown) => {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* storage full or blocked */ }
}

export const readDemoNotifications = () => read<DemoNotification[]>(KEY, [])
export const writeDemoNotifications = (list: DemoNotification[]) => write(KEY, list.slice(0, 300))

/** The demo manager always exists; other staff who sign in on this browser are remembered. */
export const demoStaffId = (email: string) => `local-${email.toLowerCase()}`
export function readDemoStaff(): DemoStaff[] {
  const known = read<DemoStaff[]>(STAFF_KEY, [])
  const manager: DemoStaff = { id: demoStaffId(DEMO_STAFF.email), email: DEMO_STAFF.email, name: 'Demo Manager', role: 'main_admin' }
  return [manager, ...known.filter((s) => s.id !== manager.id)]
}
export function rememberDemoStaff(s: DemoStaff) {
  const known = read<DemoStaff[]>(STAFF_KEY, [])
  if (s.id === demoStaffId(DEMO_STAFF.email) || known.some((k) => k.id === s.id)) return
  write(STAFF_KEY, [...known, s])
}

/** staff id → event → on/off (missing = on), as staff_notification_settings. */
export const readDemoNotifySettings = () => read<Record<string, Partial<Record<StaffNotificationKind, boolean>>>>(SETTINGS_KEY, {})
export function writeDemoNotifySetting(staffId: string, kind: StaffNotificationKind, enabled: boolean) {
  const all = readDemoNotifySettings()
  write(SETTINGS_KEY, { ...all, [staffId]: { ...all[staffId], [kind]: enabled } })
}
export const demoStaffEvents = (staffId: string) => {
  const mine = readDemoNotifySettings()[staffId] ?? {}
  return Object.fromEntries(STAFF_NOTIFICATION_KINDS.map((k) => [k, mine[k] ?? true])) as Record<StaffNotificationKind, boolean>
}

export interface DemoEvent {
  kind: NotificationKind
  hotelId: string | null
  bookingReference: string | null
  title: string
  body: string
  link: string | null
  source: string
  dedupeKey: string
  suppressToast?: boolean
}

/** Who is acting right now (signed in on this tab), for suppress_toast and tracing. Set by the auth layer. */
let currentActors: string[] = []
export const setDemoActors = (ids: string[]) => { currentActors = ids }

function insert(userId: string, recipient: 'guest' | 'staff', e: DemoEvent) {
  const all = readDemoNotifications()
  if (all.some((n) => n.userId === userId && n.dedupeKey === e.dedupeKey)) return
  // Background jobs (job:…) have no actor, as on the server where the sweep runs as the service role.
  const actor = e.source.startsWith('job:') ? null : currentActors[0] ?? null
  const row: DemoNotification = {
    id: crypto.randomUUID(), userId, recipient, kind: e.kind, hotelId: e.hotelId, bookingReference: e.bookingReference,
    title: e.title, body: e.body, link: e.link, source: e.source, dedupeKey: e.dedupeKey, actorId: actor,
    metadata: e.suppressToast || actor === userId ? { suppressToast: true } : {},
    readAt: null, createdAt: new Date().toISOString(),
  }
  writeDemoNotifications([row, ...all])
  window.dispatchEvent(new CustomEvent(DEMO_NOTIFICATION_EVENT, { detail: row }))
}

/** A guest notification: only for bookings linked to an account. */
export function demoNotifyGuest(userId: string | null | undefined, e: DemoEvent) {
  if (userId) insert(userId, 'guest', e)
}

/** Every demo staff member with this event switched on (demo staff manage every hotel). */
/** Stage 18.5: a property submitted for review reaches every main admin (the super admin). */
export function demoNotifyMainAdmins(e: DemoEvent) {
  for (const s of readDemoStaff()) if (s.role === 'main_admin') insert(s.id, 'staff', e)
}

/** Stage 18.8: one staff account by email (a property's owner), seen when they sign in on this browser. */
export function demoNotifyStaffEmail(email: string, e: DemoEvent) {
  insert(demoStaffId(email), 'staff', e)
}

export function demoNotifyStaff(e: DemoEvent & { kind: StaffNotificationKind }) {
  for (const s of readDemoStaff()) {
    if (demoStaffEvents(s.id)[e.kind]) insert(s.id, 'staff', e)
  }
}

export const stayLabel = (checkIn: string, checkOut: string) => {
  const f = (d: string, year: boolean) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' })
  return `${f(checkIn, false)} – ${f(checkOut, true)}`
}
export const moneyLabel = (amount: number, currency: string) => `${currency} ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
