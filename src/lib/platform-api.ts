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
import { DEMO_HOST, DEMO_STAFF, isSupabaseConfigured } from './supabase'
import type {
  NotificationKind, PlanName, PlatformOrganization, PlatformOverview, PlatformProperty, PropertyStatus, PropertyStatusResult, Subscription, SubscriptionResult,
} from './types'
import { isShortletPlan, orgHas, PLAN_NAME, TRIAL_DAYS, type PlanFeature } from './plans'
import { uid } from './utils'

export interface PlatformApi {
  overview(): Promise<PlatformOverview>
  /** 409 for a move that isn't allowed (already there, unfinished, not submitted); 400 without a reason to suspend. */
  setPropertyStatus(hotelId: string, status: 'active' | 'suspended', reason?: string | null): Promise<PropertyStatusResult>
  /** Stage 18.10: mark an organization subscribed (with a plan) or give it more trial days. */
  setSubscription(organizationId: string, change: { action: 'activate'; plan: PlanName } | { action: 'extend'; days: number }): Promise<SubscriptionResult>
}

export const SUSPEND_REASON_MAX = 500

/* ---------------------------------------------------------------- demo organizations */

const ORGS_KEY = 'roomsville:demo-organizations'
export interface DemoOrganization {
  id: string; name: string; ownerName: string; ownerEmail: string; createdAt: string
  /** Stage 18.10. Missing on organizations recorded before the trial existed: those count as subscribed, as in Postgres. */
  subscription?: Subscription; trialEndsAt?: string | null; plan?: PlanName | null; subscribedAt?: string | null
  /** Registered by the super admin and not handed over yet: no owner, trial not started. */
  awaitingOwner?: boolean
  /** Billing: end of the paid time (null = no end). */
  paidUntil?: string | null
}
const writeOrgs = (orgs: DemoOrganization[]) => { try { localStorage.setItem(ORGS_KEY, JSON.stringify(orgs)) } catch { /* ignore */ } }
/** Days a lapsed subscription keeps working (app_config billing_grace_days in Postgres). */
export const BILLING_GRACE_DAYS = 7
/** Same rule as app.subscription_locked: an ended trial, or paid time over for longer than the grace days. */
export const orgLocked = (o: Pick<DemoOrganization, 'subscription' | 'trialEndsAt' | 'paidUntil'>) =>
  o.subscription === 'trial' ? !!o.trialEndsAt && Date.parse(o.trialEndsAt) <= Date.now()
    : (o.subscription ?? 'active') === 'active' && !!o.paidUntil && Date.parse(o.paidUntil) + BILLING_GRACE_DAYS * 86_400_000 <= Date.now()
const HOST_ORG: DemoOrganization = {
  ...DEMO_HOST.organization, ownerName: DEMO_HOST.name, ownerEmail: DEMO_HOST.email, createdAt: '2026-09-01T09:00:00.000Z', subscribedAt: '2026-09-08T09:00:00.000Z',
}
/** The organizations signed up on this browser, and the demo shortlet host's (until it is changed and saved with them). */
const readOrgs = (): DemoOrganization[] => {
  let saved: DemoOrganization[] = []
  try { saved = JSON.parse(localStorage.getItem(ORGS_KEY) ?? '[]') as DemoOrganization[] } catch { /* storage unavailable */ }
  return saved.some((o) => o.id === HOST_ORG.id) ? saved : [...saved, HOST_ORG]
}
/** Billing (demo mode): the organizations signed up on this browser, and saving a change to one. */
export const readDemoOrganizations = readOrgs
export function saveDemoOrganization(next: DemoOrganization) {
  const orgs = readOrgs()
  writeOrgs(orgs.some((o) => o.id === next.id) ? orgs.map((o) => (o.id === next.id ? next : o)) : [...orgs, next])
}

/** Owner sign-up in demo mode: the organization behind the new pending property. */
export function demoRecordOrganization(o: { name: string; ownerName: string; ownerEmail: string; awaitingOwner?: boolean }): string {
  const id = `org-${uid()}`
  const now = Date.now()
  writeOrgs([...readOrgs(), { id, ...o, createdAt: new Date(now).toISOString(), subscription: 'trial', trialEndsAt: o.awaitingOwner ? null : new Date(now + TRIAL_DAYS * 86_400_000).toISOString() }])
  return id
}
export const removeDemoOrganization = (id: string) => writeOrgs(readOrgs().filter((o) => o.id !== id))

/** Stage 18.10: whether a demo property's organization is on a trial that has run out (its site is paused). */
export function demoHotelLocked(h: DemoHotel): boolean {
  return orgLocked(orgOf(h, readOrgs()))
}
/** Demo mode's app.hotel_has: does this property's plan include the feature? */
export function demoHotelHas(h: DemoHotel, feature: PlanFeature): boolean {
  const o = orgOf(h, readOrgs())
  return orgHas({ subscription: o.subscription ?? 'active', plan: o.plan ?? null }, feature)
}
/** Demo calls: an organization's name and whether it is the platform's own (demo mode). */
export function demoOrganizationInfo(id: string): { name: string; isDefault: boolean } | null {
  if (id === DEMO_ORG.id) return { name: DEMO_ORG.name, isDefault: true }
  const o = readOrgs().find((x) => x.id === id)
  return o ? { name: o.name, isDefault: false } : null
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
      propertyType: h.propertyType ?? 'hotel', customDomain: h.customDomain ?? null,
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
    subscription: org.subscription ?? 'active', plan: org.plan ?? null, trialEndsAt: org.trialEndsAt ?? null,
    subscribedAt: org.subscribedAt ?? null, paidUntil: org.paidUntil ?? null, removalHeldAt: null, locked: orgLocked(org),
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
      onTrial: organizations.filter((o) => o.subscription === 'trial' && !!o.trialEndsAt && !o.locked).length,
      trialEnded: organizations.filter((o) => o.locked).length,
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

  if (status === 'active' && orgOf(h, readOrgs()).awaitingOwner) throw new ApiRequestError(409, `${h.name} has no owner yet: hand it over to its owner before it goes live`)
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

function demoSetSubscription(organizationId: string, change: { action: 'activate'; plan: PlanName } | { action: 'extend'; days: number }): SubscriptionResult {
  if (staffAuth.user?.role !== 'main_admin') throw new ApiRequestError(403, 'Only the super admin changes a subscription or trial')
  const orgs = readOrgs()
  const o = orgs.find((x) => x.id === organizationId)
  if (!o) {
    if (organizationId === DEMO_ORG.id && change.action === 'extend') throw new ApiRequestError(400, "The default organization can't be put on a trial")
    throw new ApiRequestError(404, organizationId === DEMO_ORG.id ? 'The demo organization is already subscribed' : 'Organization not found')
  }
  if (o.awaitingOwner) throw new ApiRequestError(409, `${o.name} has no owner yet: hand it over first, and its trial starts then`)
  if (change.action === 'activate') {
    if (isShortletPlan(change.plan) && demoCatalog().hotels.some((h) => h.organizationId === o.id && (h.propertyType ?? 'hotel') !== 'shortlet')) {
      throw new ApiRequestError(409, `The ${PLAN_NAME[change.plan]} plan is for shortlets only, and ${o.name} has other properties`)
    }
    Object.assign(o, { subscription: 'active', plan: change.plan, subscribedAt: o.subscribedAt ?? new Date().toISOString() })
    if (o.ownerEmail) {
      demoNotifyStaffEmail(o.ownerEmail, {
        kind: 'subscription_active', hotelId: null, bookingReference: null, title: 'Your subscription is active',
        body: `${change.plan[0]!.toUpperCase()}${change.plan.slice(1)} plan · your booking sites are open`, link: '/dashboard',
        source: 'db:organizations.subscribed', dedupeKey: `subscription_active:${o.id}:${change.plan}`,
      })
    }
  } else {
    if (!Number.isInteger(change.days) || change.days < 1 || change.days > 90) throw new ApiRequestError(400, 'Extend a trial by 1 to 90 days')
    const from = Math.max(Date.parse(o.trialEndsAt ?? '') || 0, Date.now())
    Object.assign(o, { subscription: 'trial', plan: null, trialEndsAt: new Date(from + change.days * 86_400_000).toISOString() })
  }
  writeOrgs(orgs)
  return { id: o.id, subscription: o.subscription ?? 'active', plan: o.plan ?? null, trialEndsAt: o.trialEndsAt ?? null, subscribedAt: o.subscribedAt ?? null, locked: orgLocked(o) }
}

/* ---------------------------------------------------------------- the two backends */

const demoPlatform: PlatformApi = {
  async overview() {
    if (staffAuth.user?.role !== 'main_admin') throw new ApiRequestError(403, 'Only the main admin can see the whole platform')
    return latency(demoOverview())
  },
  async setPropertyStatus(hotelId, status, reason) { return latency(demoSetStatus(hotelId, status, reason)) },
  async setSubscription(organizationId, change) { return latency(demoSetSubscription(organizationId, change)) },
}

const supabasePlatform: PlatformApi = {
  overview: async () => fetchAPI<PlatformOverview>('/admin/platform', { token: await staffToken() }),
  setPropertyStatus: async (hotelId, status, reason) => fetchAPI<PropertyStatusResult>(`/admin/properties/${hotelId}/status`,
    { method: 'POST', body: { status, reason: reason?.trim() || null }, token: await staffToken() }),
  setSubscription: async (organizationId, change) => fetchAPI<SubscriptionResult>(`/admin/organizations/${organizationId}/subscription`,
    { method: 'POST', body: change, token: await staffToken() }),
}

export const platformApi: PlatformApi = isSupabaseConfigured ? supabasePlatform : demoPlatform
export type { PropertyStatus }
