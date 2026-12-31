/**
 * Register a hotel: the super admin sets up a hotel's real property before its owner has an account, sends them a private
 * link to it, and hands it over when they agree. Their free trial starts at the hand-over; a hotel without an owner never
 * goes live.
 *
 * With Supabase: /admin/registrations (register_hotel, renew_private_link, hand_over_hotel, remove_registered_hotel;
 * Postgres enforces every rule). Demo mode mirrors them in localStorage.
 */
import { queryOptions } from '@tanstack/react-query'
import { latency, staffToken } from './api'
import { staffAuth } from './auth'
import { demoAddPendingHotel, demoCatalog, demoRemoveHotel, demoStatus } from './content-api'
import { logDemoEmail } from './hold'
import { ApiRequestError, fetchAPI } from './http'
import { demoRecordOrganization, readDemoOrganizations, removeDemoOrganization, saveDemoOrganization } from './platform-api'
import { TRIAL_DAYS } from './plans'
import { isSupabaseConfigured } from './supabase'
import { SLUG_MESSAGE, slugShapeProblem } from './signup-api'
import { originOf, site } from './tenant'
import type { HandOverResult, PropertyType, RegisteredHotel } from './types'

export interface RegisterInput { name: string; slug: string; city: string; country: string; phone: string; currency: string; propertyType?: PropertyType }

export interface RegistrationsApi {
  /** Super admin only, like everything here. Newest first. */
  list(): Promise<RegisteredHotel[]>
  /** 409 when the address or the name is taken. */
  register(input: RegisterInput): Promise<{ id: string; name: string }>
  /** A new private link for 30 days; the old one stops working. */
  renewLink(hotelId: string): Promise<void>
  /** Makes the account with this email the owner (a new email gets an invite) and starts the trial. */
  handOver(hotelId: string, owner: { email: string; fullName: string }): Promise<HandOverResult>
  /** Only while it has no owner. */
  remove(hotelId: string): Promise<void>
}

/** The link to send. The code is in the #fragment, so it never reaches a server's logs. */
export const privateLink = (h: Pick<RegisteredHotel, 'slug' | 'code'>) =>
  site.root ? `${originOf({ slug: h.slug })}/#view=${h.code}` : `${window.location.origin}/hotels/${h.slug}#view=${h.code}`

/* ---------------------------------------------------------------- demo mode */

const KEY = 'roomsville:demo-registrations'
const DAY = 86_400_000
export interface DemoRegistration {
  hotelId: string; code: string; linkExpiresAt: string; views: number; lastViewedAt: string | null
  ownerEmail: string | null; handedOverAt: string | null; createdAt: string
}
export const readDemoRegistrations = (): DemoRegistration[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as DemoRegistration[] } catch { return [] } }
export const writeDemoRegistrations = (rows: DemoRegistration[]) => { try { localStorage.setItem(KEY, JSON.stringify(rows)) } catch { /* ignore */ } }
export const resetDemoRegistrations = () => { try { localStorage.removeItem(KEY) } catch { /* ignore */ } }

const superOnly = () => { if (staffAuth.user?.role !== 'main_admin') throw new ApiRequestError(403, 'Only the super admin registers hotels') }
const newLink = () => ({
  code: [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join(''),
  linkExpiresAt: new Date(Date.now() + 30 * DAY).toISOString(), views: 0, lastViewedAt: null,
})
function demoRow(hotelId: string) {
  superOnly()
  const row = readDemoRegistrations().find((r) => r.hotelId === hotelId)
  const hotel = demoCatalog().hotels.find((h) => h.id === hotelId)
  if (!row || !hotel) throw new ApiRequestError(404, 'Hotel not found: it may have been removed')
  return { row, hotel }
}
const patchRow = (hotelId: string, patch: Partial<DemoRegistration>) =>
  writeDemoRegistrations(readDemoRegistrations().map((r) => (r.hotelId === hotelId ? { ...r, ...patch } : r)))

const demoRegistrations: RegistrationsApi = {
  async list() {
    superOnly()
    const { hotels } = demoCatalog()
    return latency(readDemoRegistrations().flatMap((r) => {
      const h = hotels.find((x) => x.id === r.hotelId)
      return h ? [{ ...r, name: h.name, slug: h.slug, city: h.city, country: h.country, phone: h.phone ?? null, status: demoStatus(h) }] : []
    }))
  },
  async register(input) {
    superOnly()
    const f = { ...input, name: input.name.trim(), slug: input.slug.trim().toLowerCase(), city: input.city.trim(), country: input.country.trim(), phone: input.phone.trim() }
    if (f.name.length < 2 || f.name.length > 120) throw new ApiRequestError(400, "Give the hotel's name (2 to 120 characters)")
    if (!f.city || !f.country) throw new ApiRequestError(400, 'The property name, its city and country are needed')
    const shape = slugShapeProblem(f.slug)
    if (shape) throw new ApiRequestError(shape === 'invalid' ? 400 : 409, SLUG_MESSAGE[shape])
    const { hotels } = demoCatalog()
    if (hotels.some((h) => h.slug === f.slug)) throw new ApiRequestError(409, `The address "${f.slug}" is already taken: choose another`)
    if (hotels.some((h) => h.name.toLowerCase() === f.name.toLowerCase())) throw new ApiRequestError(409, `There is already a property called "${f.name}": add the branch or area to the name, like "${f.name} Ikeja"`)
    const organizationId = demoRecordOrganization({ name: f.name, ownerName: '', ownerEmail: '', awaitingOwner: true })
    const id = demoAddPendingHotel({ ...f, organizationId, phone: f.phone || null })
    writeDemoRegistrations([{ hotelId: id, ...newLink(), ownerEmail: null, handedOverAt: null, createdAt: new Date().toISOString() }, ...readDemoRegistrations()])
    return latency({ id, name: f.name })
  },
  async renewLink(hotelId) {
    demoRow(hotelId)
    patchRow(hotelId, newLink())
    return latency(undefined)
  },
  async handOver(hotelId, owner) {
    const { row, hotel } = demoRow(hotelId)
    const email = owner.email.trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiRequestError(400, '"email" must be an email address')
    if (row.handedOverAt) throw new ApiRequestError(409, 'This hotel already has an owner')
    if (email === staffAuth.user?.email?.toLowerCase()) throw new ApiRequestError(409, "That is a Roomsville main admin's account: use the owner's own email")
    const org = readDemoOrganizations().find((o) => o.id === hotel.organizationId)
    if (!org) throw new ApiRequestError(404, 'Organization not found')
    const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * DAY).toISOString()
    saveDemoOrganization({ ...org, ownerName: owner.fullName.trim(), ownerEmail: email, awaitingOwner: false, trialEndsAt })
    patchRow(hotelId, { ownerEmail: email, handedOverAt: new Date().toISOString() })
    logDemoEmail(email, "You've been invited to Roomsville", [`${hotel.name} is ready for you.`, 'Accept the invite and choose a password to sign in to the dashboard.', '', `${location.origin}/admin/accept-invite`])
    return latency({ email, invited: true, trialEndsAt })
  },
  async remove(hotelId) {
    const { row, hotel } = demoRow(hotelId)
    if (row.handedOverAt) throw new ApiRequestError(409, `${hotel.name} has an owner now, so it can't be removed here`)
    demoRemoveHotel(hotelId)
    if (hotel.organizationId) removeDemoOrganization(hotel.organizationId)
    writeDemoRegistrations(readDemoRegistrations().filter((r) => r.hotelId !== hotelId))
    return latency(undefined)
  },
}

const supabaseRegistrations: RegistrationsApi = {
  list: async () => (await fetchAPI<{ items: RegisteredHotel[] }>('/admin/registrations', { token: await staffToken() })).items,
  register: async (f) => fetchAPI('/admin/registrations', { method: 'POST', token: await staffToken(), body: { ...f, phone: f.phone.trim() || null } }),
  renewLink: async (id) => { await fetchAPI(`/admin/registrations/${id}/link`, { method: 'POST', token: await staffToken() }) },
  handOver: async (id, owner) => fetchAPI<HandOverResult>(`/admin/registrations/${id}/owner`, { method: 'POST', token: await staffToken(), body: { email: owner.email.trim(), fullName: owner.fullName.trim() || null } }),
  remove: async (id) => { await fetchAPI(`/admin/registrations/${id}`, { method: 'DELETE', token: await staffToken() }) },
}

export const registrationsApi: RegistrationsApi = isSupabaseConfigured ? supabaseRegistrations : demoRegistrations
export const registrationsQuery = () => queryOptions({ queryKey: ['hotel-registrations'], queryFn: () => registrationsApi.list() })
