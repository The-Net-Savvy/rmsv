/**
 * Stage 18.8: the super-admin panel's data. Every organization with its owner and properties, platform counts,
 * and the one way a property's status moves: approve (pending → active), suspend (active → suspended, with a
 * reason the owners see) and reactivate (suspended → active).
 *
 * With Supabase: GET /admin/platform and POST /admin/properties/:id/status (admin_platform_overview,
 * admin_set_property_status; Postgres enforces every rule). Demo mode mirrors the same rules in localStorage.
 */
import { localDb, latency, staffToken } from './api'
import { staffAuth } from './auth'
import { demoCatalog, demoProblemsFor, demoStatus, demoWriteStatus, type DemoHotel } from './content-api'
import { DEMO_ORG } from './demo-admin'
import { demoNotifyStaffEmail } from './demo-notifications'
import { ApiRequestError, fetchAPI } from './http'
import { DEMO_STAFF, isSupabaseConfigured } from './supabase'
import type { NotificationKind, PlatformOrganization, PlatformOverview, PlatformProperty, PropertyStatus, PropertyStatusResult } from './types'
import { uid } from './utils'

export interface PlatformApi {
  overview(): Promise<PlatformOverview>
  /** 409 for a move that isn't allowed (already there, unfinished, not submitted); 400 without a reason to suspend. */
  setPropertyStatus(hotelId: string, status: 'active' | 'suspended', reason?: string | null): Promise<PropertyStatusResult>
}

export const SUSPEND_REASON_MAX = 500

/* ---------------------------------------------------------------- demo organizations */

const ORGS_KEY = 'roomsville:demo-organizations'
interface DemoOrganization { id: string; name: string; ownerName: string; ownerEmail: string; createdAt: string }
const readOrgs = (): DemoOrganization[] => {
  try { return JSON.parse(localStorage.getItem(ORGS_KEY) ?? '[]') as DemoOrganization[] } catch { return [] }
}

/** Owner sign-up in demo mode: the organization behind the new pending property. */
export function demoRecordOrganization(o: { name: string; ownerName: string; ownerEmail: string }): string {
  const id = `org-${uid()}`
  try { localStorage.setItem(ORGS_KEY, JSON.stringify([...readOrgs(), { id, ...o, createdAt: new Date().toISOString() }])) } catch { /* ignore */ }
  return id
}
export const resetDemoOrganizations = () => { try { localStorage.removeItem(ORGS_KEY) } catch { /* ignore */ } }

/** Which organization a demo hotel belongs to: its own (signed up), one made for it (signed up before 18.8), or the demo one. */
function orgOf(h: DemoHotel, orgs: DemoOrganization[]): DemoOrganization {
  const own = h.organizationId && orgs.find((o) => o.id === h.organizationId)
  if (own) return own
  // A property added to the demo organization (Stage 18.9) stays in it; an older signup without an organization id gets its own.
  if (h.setup && h.organizationId !== DEMO_ORG.id) return { id: `org-for-${h.id}`, name: h.name, ownerName: '', ownerEmail: '', createdAt: h.createdAt ?? h.statusLog?.at(-1)?.at ?? new Date().toISOString() }
  return { id: DEMO_ORG.id, name: DEMO_ORG.name, ownerName: 'Demo Manager', ownerEmail: DEMO_STAFF.email, createdAt: '2026-01-09T23:00:00.000Z' }
}

const DAY = 86_400_000
const LIVE = ['confirmed', 'checked_in', 'checked_out']

function demoOverview(): PlatformOverview {
  const { hotels } = demoCatalog()
  const orgs = readOrgs()
  const { rooms, bookings } = localDb.load()
  const since = Date.now() - 30 * DAY
  const today = new Date().toISOString().slice(0, 10)
  const byOrg = new Map<string, { org: DemoOrganization; properties: PlatformProperty[] }>()

  for (const h of hotels) {
    const roomIds = new Set(rooms.filter((r) => h.locations.includes(r.location)).map((r) => r.id))
    const mine = bookings.filter((b) => roomIds.has(b.roomId))
    const status = demoStatus(h)
    const last = h.statusLog?.[0]
    const p: PlatformProperty = {
      id: h.id, name: h.name, slug: h.slug, city: h.city, country: h.country, status,
      createdAt: h.createdAt ?? '2026-01-09T23:00:00.000Z', submittedAt: h.setup?.submittedAt ?? null,
      problems: status === 'pending' ? demoProblemsFor(h.id).length : 0,
      rooms: roomIds.size,
      bookings30d: mine.filter((b) => LIVE.includes(b.status) && Date.parse(b.createdAt) >= since).length,
      upcoming: mine.filter((b) => b.status === 'confirmed' && b.checkOut > today).length,
      lastChange: last ? { to: last.to, from: last.from, reason: last.reason, at: last.at } : null,
    }
    const org = orgOf(h, orgs)
    const entry = byOrg.get(org.id) ?? { org, properties: [] }
    entry.properties.push(p)
    byOrg.set(org.id, entry)
  }
  // Organizations whose property was removed still show (as in Postgres).
  for (const o of orgs) if (!byOrg.has(o.id)) byOrg.set(o.id, { org: o, properties: [] })

  const organizations: PlatformOrganization[] = [...byOrg.values()].map(({ org, properties }) => ({
    id: org.id, name: org.name, status: 'active' as const, isDefault: org.id === DEMO_ORG.id, createdAt: org.createdAt,
    owner: org.ownerEmail ? { id: `local-${org.ownerEmail.toLowerCase()}`, email: org.ownerEmail, name: org.ownerName || null } : null,
    members: org.id === DEMO_ORG.id ? 3 : org.ownerEmail ? 1 : 0,
    properties: properties.sort((a, b) => Number(awaiting(b)) - Number(awaiting(a)) || a.name.localeCompare(b.name)),
  })).sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.createdAt.localeCompare(a.createdAt))

  const all = organizations.flatMap((o) => o.properties)
  return {
    totals: {
      organizations: organizations.length,
      newOrganizations30d: organizations.filter((o) => Date.parse(o.createdAt) >= since).length,
      properties: all.length,
      pending: all.filter((p) => p.status === 'pending').length,
      awaitingReview: all.filter(awaiting).length,
      active: all.filter((p) => p.status === 'active').length,
      suspended: all.filter((p) => p.status === 'suspended').length,
      bookings30d: all.reduce((n, p) => n + p.bookings30d, 0),
      staff: organizations.reduce((n, o) => n + o.members, 0),
    },
    organizations,
  }
}

/** A pending property its team has submitted: the panel lists these first. */
export const awaiting = (p: Pick<PlatformProperty, 'status' | 'submittedAt'>) => p.status === 'pending' && !!p.submittedAt

function demoSetStatus(hotelId: string, status: 'active' | 'suspended', reason?: string | null): PropertyStatusResult {
  if (staffAuth.user?.role !== 'main_admin') throw new ApiRequestError(403, 'Only the super admin approves, suspends or reactivates properties')
  const h = demoCatalog().hotels.find((x) => x.id === hotelId)
  if (!h) throw new ApiRequestError(404, 'Property not found')
  const why = reason?.trim() || null
  if (why && why.length > SUSPEND_REASON_MAX) throw new ApiRequestError(400, `Keep the reason under ${SUSPEND_REASON_MAX} characters`)
  const from = demoStatus(h)
  if (from === status) throw new ApiRequestError(409, `${h.name} is already ${status}`)

  let kind: NotificationKind
  let title: string
  let body: string
  if (status === 'active' && from === 'pending') {
    if (h.setup && !h.setup.submittedAt) throw new ApiRequestError(409, `${h.name} hasn't been submitted for review yet`)
    const problems = demoProblemsFor(hotelId)
    if (problems.length) throw new ApiRequestError(409, `Not ready yet: ${problems.map((p) => p.message).join('; ')}`)
    ;[kind, title, body] = ['property_approved', `${h.name} is approved and live`, 'Guests can now find and book it.']
  } else if (status === 'active') {
    ;[kind, title, body] = ['property_reactivated', `${h.name} is live again`, 'Roomsville reactivated it: guests can book it again.']
  } else if (from === 'active') {
    if (!why) throw new ApiRequestError(400, 'Say why the property is being suspended: its owners will see it')
    ;[kind, title, body] = ['property_suspended', `${h.name} is suspended`, `Guests can't book it for now. Reason: ${why}`]
  } else {
    throw new ApiRequestError(409, `A ${from} property can't be suspended: only live ones can`)
  }

  const next = demoWriteStatus(hotelId, status, why)
  const owner = orgOf(next, readOrgs()).ownerEmail
  if (owner) {
    demoNotifyStaffEmail(owner, {
      kind, hotelId, bookingReference: null, title, body, link: `/dashboard/hotels/${hotelId}`,
      source: 'db:hotels.status', dedupeKey: `${kind}:${next.statusLog?.[0]?.at ?? Date.now()}`,
    })
  }
  return { hotelId, status, isActive: status === 'active', reason: why }
}

/* ---------------------------------------------------------------- the two backends */

const demoPlatform: PlatformApi = {
  async overview() {
    if (staffAuth.user?.role !== 'main_admin') throw new ApiRequestError(403, 'Only the main admin can see the whole platform')
    return latency(demoOverview())
  },
  async setPropertyStatus(hotelId, status, reason) { return latency(demoSetStatus(hotelId, status, reason)) },
}

const supabasePlatform: PlatformApi = {
  overview: async () => fetchAPI<PlatformOverview>('/admin/platform', { token: await staffToken() }),
  setPropertyStatus: async (hotelId, status, reason) => fetchAPI<PropertyStatusResult>(`/admin/properties/${hotelId}/status`,
    { method: 'POST', body: { status, reason: reason?.trim() || null }, token: await staffToken() }),
}

export const platformApi: PlatformApi = isSupabaseConfigured ? supabasePlatform : demoPlatform
export type { PropertyStatus }
