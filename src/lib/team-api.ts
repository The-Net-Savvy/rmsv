/**
 * Stage 14b: the team (staff with hotel-scoped roles, invited by email), money (transactions and
 * earnings by confirmation date) and platform settings. Same pattern as `api.ts`: one interface, a
 * localStorage backend for demo mode and the Edge Function for Supabase.
 */
import { localDb, latency, staffToken } from './api'
import { demoHotelOf } from './admin-api'
import { staffAuth } from './auth'
import { demoCatalog } from './content-api'
import {
  DEMO_ORG, demoMembership, readAllDemoDeskPayments, readDemoHostStaff, readDemoSettings, readDemoStaff, writeDemoHostStaff, writeDemoSettings, writeDemoStaff, type DemoStaff,
} from './demo-admin'
import { ORG_ROLE_LABEL } from './permissions'
import { orgHas, PLAN_LIMITS, PLAN_NAME } from './plans'
import { demoHoldMinutes, setDemoHoldMinutes } from './demo-holds'
import { logDemoEmail } from './hold'
import { ApiRequestError, fetchAPI } from './http'
import { DEMO_GUEST, isSupabaseConfigured } from './supabase'
import type {
  Booking, Earnings, EarningsDay, EarningsQuery, LedgerProvider, OrgRole, PlatformSettings, PlatformSettingsPatch, StaffInput, StaffMember,
  StaffPatch, Team, TeamRole, LedgerTransaction, TransactionPage, TransactionQuery,
} from './types'
import { uid } from './utils'

export interface TeamApi {
  team(): Promise<Team>
  addStaff(input: StaffInput): Promise<StaffMember & { invited: boolean }>
  updateStaff(id: string, patch: StaffPatch): Promise<StaffMember>
  /** Take them out of an organization (their only one if left out), or a main admin off the team. */
  removeStaff(id: string, organizationId?: string): Promise<void>
  resendInvite(id: string): Promise<{ email: string }>
  earnings(q: EarningsQuery): Promise<Earnings>
  transactions(q: TransactionQuery): Promise<TransactionPage>
  settings(): Promise<PlatformSettings>
  updateSettings(patch: PlatformSettingsPatch): Promise<PlatformSettings>
}

export const TEAM_ROLE_LABEL: Record<TeamRole, string> = { main_admin: 'Main admin', ...ORG_ROLE_LABEL }
/** A person's role as one label: main admin, or their role in the organization shown. */
export const roleOf = (s: Pick<StaffMember, 'role' | 'memberships'>): TeamRole => (s.role === 'main_admin' ? 'main_admin' : s.memberships[0]?.role ?? 'manager')
export const PROVIDER_LABEL: Record<LedgerProvider, string> = { paystack: 'Paystack', simulated: 'Simulated (test)', desk: 'At the desk' }

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const problem = (status: number, message: string) => new ApiRequestError(status, message)
const round2 = (n: number) => Math.round(n * 100) / 100

/* ---------------------------------------------------------------- demo (browser) */

const me = () => ({ email: staffAuth.user?.email ?? 'admin@roomsville.test', name: staffAuth.user?.name ?? 'Demo Manager' })
const isMainAdmin = () => !staffAuth.user || staffAuth.user.role === 'main_admin'
const withMe = (s: DemoStaff): StaffMember => ({ ...s, isMe: s.email.toLowerCase() === me().email.toLowerCase() })
function mustBeMain(action: string) {
  if (!isMainAdmin()) throw problem(403, `Only the main admin can ${action}`)
}
/** Whose team the demo pages show: Roomsville's for the demo manager, the demo shortlet host's own for the host. */
const myOrg = () => (isMainAdmin() ? DEMO_ORG : staffAuth.user!.organizations![0]!)
const readTeam = () => (isMainAdmin() ? readDemoStaff(me()) : readDemoHostStaff())
const writeTeam = (rows: DemoStaff[]) => (isMainAdmin() ? writeDemoStaff(rows) : writeDemoHostStaff(rows))
/** As app.limit_team: a shortlet plan includes so many team members besides the owner. */
function teamPlace(rows: DemoStaff[]) {
  const o = isMainAdmin() ? null : staffAuth.user?.organizations?.[0]
  const limit = o?.subscription === 'active' && o.plan && o.plan !== 'enterprise' ? PLAN_LIMITS[o.plan].team : undefined
  if (limit === undefined || rows.length <= limit) return
  throw problem(409, limit === 0 ? 'The Basic plan is for you alone: move to the Business plan on Billing to add your team'
    : `The ${PLAN_NAME[o!.plan!]} plan includes ${limit} team members besides you: choose a bigger plan on Billing to add more`)
}
/** Same rules as admin_set_member: a limited member needs at least one property; owners cover every property. */
function checkProperties(role: OrgRole, allProperties: boolean, hotelIds: string[]) {
  if (role === 'owner' || allProperties) return []
  const ids = [...new Set(hotelIds)]
  if (!ids.length) throw problem(400, 'Choose at least one property, or give them every property')
  const known = new Set(demoCatalog().hotels.map((h) => h.id))
  if (ids.some((id) => !known.has(id))) throw problem(400, 'Those properties are not all in this organization')
  return ids
}
/** A demo person placed as a main admin or with a role in the demo organization. */
function placed(row: DemoStaff, role: TeamRole, allProperties: boolean, hotelIds: string[]): DemoStaff {
  if (role === 'main_admin') return { ...row, role: 'main_admin', hotelIds: [], memberships: row.memberships.length ? row.memberships : demoMembership('owner') }
  const ids = checkProperties(role, allProperties, hotelIds)
  return { ...row, role: row.role === 'main_admin' ? 'main_admin' : 'hotel_admin', hotelIds: ids, memberships: demoMembership(role, ids, myOrg()) }
}
/** An organization keeps an owner (RVS04 in Postgres). */
function keepsAnOwner(rows: DemoStaff[]) {
  if (!rows.some((r) => r.memberships.some((m) => m.role === 'owner'))) {
    throw problem(409, 'Every organization needs at least one owner: make someone else owner first')
  }
}
/** Guest accounts in demo mode: registered guests in the bookings DB and guest sign-ups in this browser. */
function isDemoGuestEmail(email: string) {
  const e = email.toLowerCase()
  if (e === DEMO_GUEST.email.toLowerCase()) return true
  if (localDb.load().guests.some((g) => g.registered !== false && g.email.toLowerCase() === e)) return true
  try {
    const accounts = JSON.parse(localStorage.getItem('roomsville:accounts') ?? '{}') as Record<string, { role?: string }>
    return accounts[e]?.role === 'user'
  } catch { return false }
}
function inviteEmail(email: string, name: string, role: TeamRole) {
  logDemoEmail(email, "You're invited to the Roomsville team", [
    `Hi ${name || email},`,
    `${me().name} added you to Roomsville as ${TEAM_ROLE_LABEL[role].toLowerCase()}.`,
    `Choose a password to sign in: ${location.origin}/admin/accept-invite`,
    '(Demo mode: no email is sent, and the demo manager signs in with one click.)',
  ])
}

/** The money held for each demo booking: simulated online payments (and refunds) plus desk payments. */
interface DemoLedgerRow { id: string; booking: Booking; kind: 'payment' | 'refund'; amount: number; currency: string; provider: LedgerProvider; method: LedgerTransaction['method']; recordedByName: string | null; createdAt: string }
function demoLedger(): DemoLedgerRow[] {
  const db = localDb.load()
  const rows: DemoLedgerRow[] = []
  for (const b of db.bookings) {
    const currency = b.currency ?? 'USD'
    if (b.paymentMethod === 'online' && (b.paymentStatus === 'paid' || b.paymentStatus === 'refunded')) {
      rows.push({ id: `${b.id}~online`, booking: b, kind: 'payment', amount: Number(b.total), currency, provider: 'simulated', method: null, recordedByName: null, createdAt: b.createdAt })
      if (b.paymentStatus === 'refunded') {
        rows.push({ id: `${b.id}~refund`, booking: b, kind: 'refund', amount: -Number(b.total), currency, provider: 'simulated', method: null, recordedByName: null, createdAt: b.createdAt })
      }
    }
  }
  for (const p of readAllDemoDeskPayments()) {
    const b = db.bookings.find((x) => x.id === p.bookingId)
    if (b) rows.push({ id: p.id, booking: b, kind: 'payment', amount: p.amount, currency: p.currency, provider: 'desk', method: p.method, recordedByName: p.recordedByName, createdAt: p.createdAt })
  }
  return rows
}
const hotelOfBooking = (b: Booking) => {
  const room = localDb.load().rooms.find((r) => r.id === b.roomId)
  return room ? demoHotelOf(room) : null
}
const demoMine = (hotelId: string) => staffAuth.user?.hotelIds == null || staffAuth.user.hotelIds.includes(hotelId)
function checkRange(from: string, to: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw problem(400, 'Dates must look like 2027-01-31')
  if (to < from) throw problem(400, '"to" can\'t be before "from"')
  if (Date.parse(to) - Date.parse(from) > 366 * 86_400_000) throw problem(400, 'Ask for at most a year at a time')
}
function demoSettings(): PlatformSettings {
  const s = readDemoSettings()
  return { holdMinutes: demoHoldMinutes(), onlinePayments: s.onlinePayments, ownerSignup: s.ownerSignup, contact: s.contact, paymentProvider: 'simulated', emailMode: 'log', canEdit: isMainAdmin() }
}

const localTeam: TeamApi = {
  async team() {
    return latency({ items: readTeam().map(withMe), canEdit: true, canAddMainAdmins: isMainAdmin(),
      organizations: [{ id: myOrg().id, name: myOrg().name }] })
  },

  async addStaff(input) {
    if (input.role === 'main_admin') mustBeMain('add main admins')
    const email = input.email.trim().toLowerCase()
    if (!EMAIL_RE.test(email)) throw problem(400, '"email" must be an email address')
    const rows = readTeam()
    if (rows.some((r) => r.email.toLowerCase() === email)) throw problem(409, `${email} is already on the team: change their role or properties instead`)
    if (isDemoGuestEmail(email)) throw problem(409, `${email} is a guest account: staff need their own work email`)
    teamPlace(rows)
    const fullName = input.fullName?.trim() || email.split('@')[0]!
    const blank: DemoStaff = { id: `st-${uid()}`, email, fullName, role: 'hotel_admin', hotelIds: [], memberships: [],
      createdAt: new Date().toISOString(), lastSignInAt: null, invitePending: true }
    const row = placed(blank, input.role, input.allProperties ?? input.hotelIds.length === 0, input.hotelIds)
    writeTeam([...rows, row])
    inviteEmail(email, fullName, input.role)
    return latency({ ...withMe(row), invited: true })
  },

  async updateStaff(id, patch) {
    if (patch.role === 'main_admin') mustBeMain('add main admins')
    const rows = readTeam()
    const row = rows.find((r) => r.id === id)
    if (!row) throw problem(404, 'That person is not on the team')
    const current = roleOf(row)
    const role = patch.role ?? current
    if (withMe(row).isMe && role !== current) throw problem(409, "You can't change your own role: ask another owner")
    if (row.role === 'main_admin' && role !== 'main_admin' && rows.filter((r) => r.role === 'main_admin').length === 1) {
      throw problem(409, 'Roomsville needs at least one main admin')
    }
    const m = row.memberships[0]
    const hotelIds = patch.hotelIds ?? m?.hotelIds ?? []
    const all = patch.allProperties ?? (patch.hotelIds !== undefined ? patch.hotelIds.length === 0 : m?.allProperties ?? true)
    let next = placed(row, role, all, hotelIds)
    // A main admin given an organization role becomes organization staff (as admin_set_staff does).
    if (row.role === 'main_admin' && role !== 'main_admin') next = { ...next, role: 'hotel_admin' }
    next = { ...next, fullName: patch.fullName?.trim() || row.fullName }
    const after = rows.map((r) => (r.id === id ? next : r))
    keepsAnOwner(after)
    writeTeam(after)
    return latency(withMe(next))
  },

  async removeStaff(id) {
    const rows = readTeam()
    const row = rows.find((r) => r.id === id)
    if (!row) throw problem(404, 'That person is not on the team')
    if (withMe(row).isMe) throw problem(409, "You can't remove yourself: ask another owner")
    const after = rows.filter((r) => r.id !== id)
    keepsAnOwner(after)
    writeTeam(after)
    await latency(null)
  },

  async resendInvite(id) {
    const row = readTeam().find((r) => r.id === id)
    if (!row) throw problem(404, 'That person is not on the team')
    if (!row.invitePending) throw problem(409, `${row.email} has already signed in: they can reset their password from the staff login`)
    inviteEmail(row.email, row.fullName, roleOf(row))
    return latency({ email: row.email })
  },

  async earnings({ from, to, hotelId }) {
    checkRange(from, to)
    const db = localDb.load()
    const orgs = staffAuth.user?.organizations ?? []
    if (!isMainAdmin() && !orgs.some((o) => orgHas(o, 'analytics'))) throw problem(409, 'Earnings and analytics are part of the Business plan and up')
    const ledger = demoLedger()
    type G = { hotelId: string; hotelName: string; currency: string; day: string; bookings: number; cancelled: number; booked: number; cancelledValue: number; collected: number; refunded: number }
    const groups: G[] = []
    for (const b of db.bookings) {
      if (b.status === 'pending') continue
      const day = b.createdAt.slice(0, 10) // demo bookings are confirmed when made
      if (day < from || day > to) continue
      const hotel = hotelOfBooking(b)
      if (!hotel || (hotelId && hotel.id !== hotelId) || !demoMine(hotel.id)) continue
      const money = ledger.filter((l) => l.booking.id === b.id)
      const cancelled = b.status === 'cancelled'
      groups.push({ hotelId: hotel.id, hotelName: hotel.name, currency: b.currency ?? 'USD', day, bookings: cancelled ? 0 : 1, cancelled: cancelled ? 1 : 0,
        booked: cancelled ? 0 : Number(b.total), cancelledValue: cancelled ? Number(b.total) : 0,
        collected: money.filter((m) => m.kind === 'payment').reduce((s, m) => s + m.amount, 0),
        refunded: -money.filter((m) => m.kind === 'refund').reduce((s, m) => s + m.amount, 0) })
    }
    const toCollect = (g: G) => Math.max(0, g.booked - (g.collected - g.refunded))
    const sumBy = <K extends string>(key: (g: G) => K) => {
      const m = new Map<K, G[]>()
      for (const g of groups) m.set(key(g), [...(m.get(key(g)) ?? []), g])
      return [...m.values()]
    }
    const add = (gs: G[], f: (g: G) => number) => round2(gs.reduce((s, g) => s + f(g), 0))
    const totals = sumBy((g) => g.currency).map((gs) => ({
      currency: gs[0]!.currency, bookings: add(gs, (g) => g.bookings), cancelled: add(gs, (g) => g.cancelled), booked: add(gs, (g) => g.booked),
      cancelledValue: add(gs, (g) => g.cancelledValue), collected: add(gs, (g) => g.collected), refunded: add(gs, (g) => g.refunded),
      net: add(gs, (g) => g.collected - g.refunded), toCollect: add(gs, toCollect),
    })).sort((a, b) => b.booked - a.booked)
    const byHotel = sumBy((g) => `${g.hotelId}|${g.currency}`).map((gs) => ({
      hotelId: gs[0]!.hotelId, hotelName: gs[0]!.hotelName, currency: gs[0]!.currency, bookings: add(gs, (g) => g.bookings),
      booked: add(gs, (g) => g.booked), collected: add(gs, (g) => g.collected), refunded: add(gs, (g) => g.refunded),
      net: add(gs, (g) => g.collected - g.refunded), toCollect: add(gs, toCollect),
    })).sort((a, b) => b.booked - a.booked || a.hotelName.localeCompare(b.hotelName))
    const daily: EarningsDay[] = sumBy((g) => `${g.day}|${g.currency}`).map((gs) => ({
      day: gs[0]!.day, currency: gs[0]!.currency, bookings: add(gs, (g) => g.bookings), booked: add(gs, (g) => g.booked),
      collected: add(gs, (g) => g.collected - g.refunded),
    })).sort((a, b) => a.day.localeCompare(b.day) || a.currency.localeCompare(b.currency))
    return latency({ from, to, totals, byHotel, daily })
  },

  async transactions({ from, to, hotelId, kind, provider, page = 1, pageSize = 25 }) {
    checkRange(from, to)
    const db = localDb.load()
    const rows = demoLedger().filter((l) => {
      const day = l.createdAt.slice(0, 10)
      if (day < from || day > to || (kind && l.kind !== kind) || (provider && l.provider !== provider)) return false
      const at = hotelOfBooking(l.booking)?.id
      return !!at && demoMine(at) && (!hotelId || at === hotelId)
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const sums = new Map<string, { currency: string; payments: number; refunds: number; net: number; count: number }>()
    for (const r of rows) {
      const s = sums.get(r.currency) ?? { currency: r.currency, payments: 0, refunds: 0, net: 0, count: 0 }
      if (r.kind === 'payment') s.payments = round2(s.payments + r.amount)
      else s.refunds = round2(s.refunds - r.amount)
      s.net = round2(s.payments - s.refunds)
      s.count++
      sums.set(r.currency, s)
    }
    const items: LedgerTransaction[] = rows.slice((page - 1) * pageSize, page * pageSize).map((r) => {
      const hotel = hotelOfBooking(r.booking)
      return {
        id: r.id, kind: r.kind, amount: r.amount, currency: r.currency, provider: r.provider, method: r.method, providerReference: null,
        bookingReference: r.booking.reference ?? r.booking.id.slice(0, 8).toUpperCase(), hotelId: hotel?.id ?? '', hotel: hotel ? { name: hotel.name } : null,
        guestName: db.guests.find((g) => g.id === r.booking.guestId)?.fullName ?? null, recordedByName: r.recordedByName, createdAt: r.createdAt,
      }
    })
    return latency({ items, total: rows.length, page, pageSize, totals: [...sums.values()] })
  },

  async settings() { return latency(demoSettings()) },

  async updateSettings(patch) {
    mustBeMain('change platform settings')
    if (patch.holdMinutes !== undefined) {
      if (!Number.isInteger(patch.holdMinutes) || patch.holdMinutes < 1 || patch.holdMinutes > 60) throw problem(400, '"holdMinutes" must be from 1 to 60')
      setDemoHoldMinutes(patch.holdMinutes)
    }
    if (patch.contactEmail && !EMAIL_RE.test(patch.contactEmail.trim())) throw problem(400, '"contactEmail" must be an email address')
    const s = readDemoSettings()
    writeDemoSettings({
      onlinePayments: patch.onlinePayments ?? s.onlinePayments,
      ownerSignup: patch.ownerSignup ?? s.ownerSignup,
      contact: {
        email: patch.contactEmail?.trim() ?? s.contact.email,
        phone: patch.contactPhone?.trim() ?? s.contact.phone,
        address: patch.contactAddress?.trim() ?? s.contact.address,
      },
    })
    return latency(demoSettings())
  },
}

/* ---------------------------------------------------------------- Supabase (Edge Function) */

async function call<T>(path: string, init: { method?: 'POST' | 'PATCH' | 'DELETE'; body?: unknown } = {}) {
  return fetchAPI<T>(path, { ...init, token: await staffToken() })
}
const num = (v: unknown) => Number(v ?? 0)
const qs = (q: Record<string, string | number | null | undefined>) =>
  new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString()

const supabaseTeam: TeamApi = {
  async team() { return call<Team>('/admin/staff') },
  async addStaff(input) { return call<StaffMember & { invited: boolean }>('/admin/staff', { method: 'POST', body: input }) },
  async updateStaff(id, patch) { return call<StaffMember>(`/admin/staff/${id}`, { method: 'PATCH', body: patch }) },
  async removeStaff(id, organizationId) {
    await call(`/admin/staff/${id}${organizationId ? `?organizationId=${encodeURIComponent(organizationId)}` : ''}`, { method: 'DELETE' })
  },
  async resendInvite(id) { return call<{ email: string }>(`/admin/staff/${id}/invite`, { method: 'POST' }) },
  async earnings({ from, to, hotelId }) {
    const e = await call<Earnings>(`/admin/earnings?${qs({ from, to, hotelId })}`)
    return {
      ...e,
      totals: e.totals.map((t) => ({ ...t, bookings: num(t.bookings), cancelled: num(t.cancelled), booked: num(t.booked), cancelledValue: num(t.cancelledValue),
        collected: num(t.collected), refunded: num(t.refunded), net: num(t.net), toCollect: num(t.toCollect) })),
      byHotel: e.byHotel.map((h) => ({ ...h, bookings: num(h.bookings), booked: num(h.booked), collected: num(h.collected), refunded: num(h.refunded),
        net: num(h.net), toCollect: num(h.toCollect) })),
      daily: e.daily.map((d) => ({ ...d, bookings: num(d.bookings), booked: num(d.booked), collected: num(d.collected) })),
    }
  },
  async transactions({ from, to, hotelId, kind, provider, page, pageSize }) {
    const p = await call<TransactionPage>(`/admin/transactions?${qs({ from, to, hotelId, kind, provider, page, pageSize })}`)
    return { ...p, items: p.items.map((t) => ({ ...t, amount: num(t.amount) })) }
  },
  async settings() { return call<PlatformSettings>('/admin/settings') },
  async updateSettings(patch) { return call<PlatformSettings>('/admin/config', { method: 'PATCH', body: patch }) },
}

const backend: TeamApi = isSupabaseConfigured ? supabaseTeam : localTeam

/** The busiest currency comes first: pages open on it (amounts in different currencies are never compared). */
function busiestFirst(e: Earnings): Earnings {
  return { ...e, totals: [...e.totals].sort((a, b) => b.bookings - a.bookings || a.currency.localeCompare(b.currency)) }
}

export const teamApi: TeamApi = { ...backend, earnings: async (q) => busiestFirst(await backend.earnings(q)) }
