/**
 * Demo calls. After signing up, an owner asks for a demo (phone, when suits them, what they want to see); the super
 * admin is notified, confirms a time (optionally with a meeting link and a message), later marks it done, or cancels.
 * One open request per organization.
 *
 * With Supabase: GET/POST /admin/demo-requests, POST /admin/demo-requests/:id/cancel and /:id/status (request_demo,
 * cancel_demo_request, admin_set_demo_request; Postgres enforces every rule). Demo mode mirrors them in localStorage.
 */
import { latency, staffToken } from './api'
import { staffAuth } from './auth'
import { demoNotifyMainAdmins, demoNotifyStaffEmail } from './demo-notifications'
import { logDemoEmail } from './hold'
import { ApiRequestError, fetchAPI } from './http'
import { demoOrganizationInfo } from './platform-api'
import { isSupabaseConfigured } from './supabase'
import type { DemoRequest, DemoRequestStatus } from './types'
import { uid } from './utils'

export interface DemoRequestInput { organizationId: string; name: string; phone: string; preferredTimes: string; notes?: string }
export type DemoRequestChange =
  | { action: 'confirm'; scheduledAt: string; meetingLink?: string | null; message?: string | null }
  | { action: 'complete' }
  | { action: 'cancel'; message?: string | null }

export interface DemoRequestsApi {
  /** Owners: their organizations' requests. The super admin: everyone's. */
  list(status?: 'open' | 'all'): Promise<DemoRequest[]>
  /** 409 while the organization already has an open request; 400 for a missing field or a bad phone number. */
  request(input: DemoRequestInput): Promise<DemoRequest>
  /** The owner cancels their open request. */
  cancel(id: string): Promise<DemoRequest>
  /** Super admin only. */
  setStatus(id: string, change: DemoRequestChange): Promise<DemoRequest>
}

export const OPEN_STATUSES: DemoRequestStatus[] = ['requested', 'confirmed']
export const isOpen = (r: Pick<DemoRequest, 'status'>) => OPEN_STATUSES.includes(r.status)
const digits = (s: string) => s.replace(/\D/g, '').length

/** The same checks the server makes, so the form can say what is wrong before sending. */
export function demoRequestProblem(i: DemoRequestInput): string | null {
  if (i.name.trim().length < 2) return 'Tell us your name'
  if (digits(i.phone) < 7 || digits(i.phone) > 15 || i.phone.trim().length > 30) return 'Give a phone number we can call (7 to 15 digits)'
  if (i.preferredTimes.trim().length < 3) return 'Say when suits you for the call'
  if (i.preferredTimes.trim().length > 300) return 'Keep "when suits you" under 300 characters'
  if ((i.notes ?? '').trim().length > 1000) return 'Keep your note under 1000 characters'
  return null
}

/* ---------------------------------------------------------------- demo mode */

const KEY = 'roomsville:demo-call-requests'
const read = (): DemoRequest[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as DemoRequest[] } catch { return [] } }
const write = (rows: DemoRequest[]) => { try { localStorage.setItem(KEY, JSON.stringify(rows)) } catch { /* ignore */ } }
export const resetDemoCallRequests = () => { try { localStorage.removeItem(KEY) } catch { /* ignore */ } }

const me = () => staffAuth.user
const isSuper = () => me()?.role === 'main_admin'
const ownsOrg = (orgId: string) => isSuper() || (me()?.organizations ?? []).some((o) => o.id === orgId && o.role === 'owner')
const canRead = (orgId: string) => isSuper() || (me()?.organizations ?? []).some((o) => o.id === orgId)
const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' })

function save(next: DemoRequest) {
  write(read().map((r) => (r.id === next.id ? next : r)))
  return next
}
function find(id: string) {
  const r = read().find((x) => x.id === id)
  if (!r) throw new ApiRequestError(404, 'Demo request not found')
  return r
}

const demoRequests: DemoRequestsApi = {
  async list(status = 'all') {
    await latency(null)
    return read()
      .filter((r) => canRead(r.organizationId) && (status === 'all' || isOpen(r)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  },

  async request(input) {
    await latency(null)
    if (!ownsOrg(input.organizationId)) throw new ApiRequestError(403, 'Only an owner of the organization can ask for a demo')
    const org = demoOrganizationInfo(input.organizationId)
    if (!org) throw new ApiRequestError(403, 'Only an owner of the organization can ask for a demo')
    if (org.isDefault) throw new ApiRequestError(400, "The platform's own organization doesn't need a demo")
    const problem = demoRequestProblem(input)
    if (problem) throw new ApiRequestError(400, problem)
    if (read().some((r) => r.organizationId === input.organizationId && isOpen(r))) {
      throw new ApiRequestError(409, "You already have a demo request open: we'll be in touch, or cancel it to ask again")
    }
    const now = new Date().toISOString()
    const row: DemoRequest = {
      id: uid(), organizationId: input.organizationId, organizationName: org.name, requestedBy: me()?.id ?? null,
      contactName: input.name.trim(), contactEmail: (me()?.email ?? '').toLowerCase(), phone: input.phone.trim(),
      preferredTimes: input.preferredTimes.trim(), notes: (input.notes ?? '').trim(), status: 'requested',
      scheduledAt: null, meetingLink: null, message: '', cancelledBy: null, createdAt: now, updatedAt: now,
    }
    write([row, ...read()])
    demoNotifyMainAdmins({
      kind: 'demo_requested', hotelId: null, bookingReference: null, title: `${org.name.slice(0, 80)} asked for a demo`,
      body: `${row.contactName} · ${row.phone} · ${row.preferredTimes}`, link: '/dashboard/platform',
      source: 'db:demo_requests.requested', dedupeKey: `demo_requested:${row.id}`,
    })
    return row
  },

  async cancel(id) {
    await latency(null)
    const r = find(id)
    if (!ownsOrg(r.organizationId)) throw new ApiRequestError(404, 'Demo request not found')
    if (!isOpen(r)) throw new ApiRequestError(409, `This demo request is already ${r.status}`)
    const next = save({ ...r, status: 'cancelled', cancelledBy: 'owner', updatedAt: new Date().toISOString() })
    demoNotifyMainAdmins({
      kind: 'demo_cancelled', hotelId: null, bookingReference: null, title: `${(r.organizationName ?? 'An organization').slice(0, 80)} cancelled their demo`,
      body: `${r.contactName} no longer needs the call.`, link: '/dashboard/platform',
      source: 'db:demo_requests.cancelled', dedupeKey: `demo_cancelled:${r.id}`,
    })
    return next
  },

  async setStatus(id, change) {
    await latency(null)
    if (!isSuper()) throw new ApiRequestError(403, 'Only the super admin schedules demo calls')
    const r = find(id)
    const now = new Date().toISOString()
    if (change.action === 'confirm') {
      if (!isOpen(r)) throw new ApiRequestError(409, `This demo request is already ${r.status}`)
      const at = Date.parse(change.scheduledAt)
      if (Number.isNaN(at) || at <= Date.now()) throw new ApiRequestError(400, 'Pick a time in the future for the call')
      const link = change.meetingLink?.trim() || null
      if (link && (!/^https:\/\/\S+$/.test(link) || link.length > 500)) throw new ApiRequestError(400, 'The meeting link must be an https:// address')
      const message = (change.message ?? '').trim()
      if (message.length > 500) throw new ApiRequestError(400, 'Keep the message under 500 characters')
      const next = save({ ...r, status: 'confirmed', scheduledAt: new Date(at).toISOString(), meetingLink: link, message, updatedAt: now })
      const when = fmtWhen(next.scheduledAt!)
      logDemoEmail(r.contactEmail, `Your Roomsville demo is booked for ${when}`, [
        `Hello ${r.contactName},`, `Your demo call for ${r.organizationName ?? 'your property'} is booked for ${when}.`,
        link ? `Join here at that time: ${link}` : `We'll call you on ${r.phone}.`, ...(message ? [message] : []),
      ])
      demoNotifyStaffEmail(r.contactEmail, {
        kind: 'demo_confirmed', hotelId: null, bookingReference: null, title: 'Your demo call is booked',
        body: `${when}${link ? ' · link in your email' : ` · we'll call ${r.phone}`}`, link: '/dashboard/demo',
        source: 'db:demo_requests.confirmed', dedupeKey: `demo_confirmed:${r.id}:${at}`,
      })
      return next
    }
    if (change.action === 'complete') {
      if (r.status !== 'confirmed') throw new ApiRequestError(409, `Only a confirmed call can be marked done (this one is ${r.status})`)
      return save({ ...r, status: 'completed', updatedAt: now })
    }
    if (!isOpen(r)) throw new ApiRequestError(409, `This demo request is already ${r.status}`)
    const message = (change.message ?? '').trim() || r.message
    const next = save({ ...r, status: 'cancelled', cancelledBy: 'admin', message, updatedAt: now })
    logDemoEmail(r.contactEmail, 'Your Roomsville demo call was cancelled', [
      `Hello ${r.contactName},`, `We've had to cancel the demo call for ${r.organizationName ?? 'your property'}.`, ...(message ? [message] : []),
      'You can ask for another one from your dashboard whenever suits you.',
    ])
    demoNotifyStaffEmail(r.contactEmail, {
      kind: 'demo_cancelled', hotelId: null, bookingReference: null, title: 'Your demo call was cancelled',
      body: message || 'You can ask for another one whenever suits you.', link: '/dashboard/demo',
      source: 'db:demo_requests.cancelled', dedupeKey: `demo_cancelled:${r.id}`,
    })
    return next
  },
}

/* ---------------------------------------------------------------- Supabase */

const supabaseDemoRequests: DemoRequestsApi = {
  list: async (status = 'all') =>
    (await fetchAPI<{ items: DemoRequest[] }>(`/admin/demo-requests?status=${status}`, { token: await staffToken() })).items,
  request: async (input) => fetchAPI<DemoRequest>('/admin/demo-requests', { method: 'POST', token: await staffToken(), body: input }),
  cancel: async (id) => fetchAPI<DemoRequest>(`/admin/demo-requests/${id}/cancel`, { method: 'POST', token: await staffToken(), body: {} }),
  setStatus: async (id, change) => fetchAPI<DemoRequest>(`/admin/demo-requests/${id}/status`, { method: 'POST', token: await staffToken(), body: change }),
}

export const demoRequestsApi: DemoRequestsApi = isSupabaseConfigured ? supabaseDemoRequests : demoRequests
